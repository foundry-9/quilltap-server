/**
 * Wardrobe transfers — moving or copying one wardrobe item between tiers (a
 * character's vault, a group's or project's store, Quilltap General). The
 * one path the operator's transfer route (`POST /api/v1/wardrobe?action=move-to-tier|copy-to-tier`)
 * takes.
 *
 * A binding of the item transfer kernel (`createItemTransfer`,
 * `lib/mount-index/item-transfer.ts`), as the Atlas, the Disguises and the
 * Inventory are. What is the wardrobe's own: finding the source (a character
 * view probes the tiers the character wears from), and an outfit's
 * components, which ride the kernel as companions. `components` brings an
 * outfit's same-container components along — all or nothing — with the
 * outfit's `componentItemIds` rewritten to the components' destination ids
 * when copies mint fresh ones. The wardrobe has no name rule, so the
 * destination's check inside its write chain is the id alone.
 *
 * The wear ledger (`wardrobe_wear_stats`) is keyed by item id and is never
 * written here: a move keeps the id, so the tally follows the garment for
 * free (the source-side delete goes straight to the store, not through
 * `cleanupEquippedRefs`, so it does not drop the rows); a copy mints a fresh
 * id and is a new garment whose ledger starts empty.
 *
 * Every transferred item keeps its folder: it lands at the same path under the
 * destination's `Wardrobe/`, and the folder is created there as needed. A
 * copy is never archived, whatever its original was.
 *
 * Pictures (`Wardrobe/images/<itemId>/` in the source mount) travel with every
 * transferred item through the kernel's carry steps: a move re-links them
 * into the destination mount and re-points their `files` rows once the source
 * item is gone; a copy links them under the copy's new id with fresh `files`
 * rows, and the copy's `imageFileId` points at its own copy.
 *
 * Server-only.
 *
 * @module lib/wardrobe/transfers
 */

import { DomainError } from '@/lib/domain-error'
import { z } from 'zod'
import { logger } from '@/lib/logger'
import type { RepositoryContainer } from '@/lib/repositories/factory'
import type { WardrobeItem } from '@/lib/schemas/wardrobe.types'
import { normalizeWardrobeFolderPathOrRoot } from '@/lib/wardrobe/folders'
import { collectContainerComponents } from '@/lib/wardrobe/expand-composites'
import { createItemTransfer } from '@/lib/mount-index/item-transfer'
import { resolveProjectMountPointIds } from '@/lib/mount-index/tiered-mount-pool'
import { requireWholeReach } from '@/lib/mount-index/unread-tier'
import {
  WardrobeScopeSchema,
  groupLocationsForCharacter,
  locationForMount,
  resolveWardrobeLocation,
  type WardrobeLocation,
} from '@/lib/wardrobe/location'
import { carryItemImages, cleanupItemImages, commitMovedImages, discardMovedImages } from '@/lib/wardrobe/item-images'

/** What travels with a composite: its same-container components, or nothing. */
type ComponentMode = 'move' | 'copy' | 'none'

/** The item named is in none of the tiers probed (a 404). */
export class WardrobeTransferSourceNotFoundError extends Error {
  constructor() {
    super('Wardrobe item not found')
    this.name = 'WardrobeTransferSourceNotFoundError'
  }
}

/** The transfer is refused: before anything is written, or inside the destination's write chain (a 400). */
export class WardrobeTransferRefusedError extends DomainError {
  constructor(message: string) {
    super(message, { status: 400, code: null })
    this.name = 'WardrobeTransferRefusedError'
  }
}

interface ResolvedSource {
  location: WardrobeLocation
  item: WardrobeItem
  /**
   * Every item in the source folder (the same list the item was found in).
   * Used to gather a composite's same-folder components so they can travel
   * with it — components living in *other* tiers stay put.
   */
  containerItems: WardrobeItem[]
}

export const wardrobeTransferRequestSchema = z
  .object({
    action: z.enum(['move', 'copy']),
    itemId: z.string().min(1),
    /**
     * Character-view source hint: the item is probed across the character's
     * reachable tiers in precedence order (vault → groups → project → General). Kept for the
     * dialog's character view, where a merged item's home tier isn't known.
     */
    sourceCharacterId: z.string().min(1).optional(),
    sourceProjectId: z.string().nullable().optional(),
    /**
     * Explicit source container. Used when the dialog is browsing a shared
     * container directly (General / a project / a group), where there is no
     * selected character to probe from and the home tier is already known.
     */
    source: z
      .object({
        scope: WardrobeScopeSchema,
        id: z.string().optional(),
      })
      .optional(),
    destination: z.object({
      scope: WardrobeScopeSchema,
      id: z.string().optional(),
    }),
    /**
     * For a composite (outfit): what to do with the components that live in
     * the same source container. `move` relocates them (ids kept), `copy`
     * duplicates them at the destination (fresh ids; the transferred outfit's
     * `componentItemIds` are rewritten to match), `none`/omitted transfers the
     * outfit alone. All-or-nothing — no per-component picking. A `copy`
     * action refuses `components: 'move'` (it would strand the original).
     */
    components: z.enum(['move', 'copy', 'none']).optional(),
  })
  .refine((body) => Boolean(body.sourceCharacterId || body.source), {
    message: 'Either sourceCharacterId or source is required',
  })
  .refine((body) => !(body.action === 'copy' && body.components === 'move'), {
    message: 'Copying an outfit cannot move its components — the original outfit still needs them',
  })

export type WardrobeTransferRequest = z.infer<typeof wardrobeTransferRequestSchema>

export interface WardrobeTransferResult {
  wardrobeItem: WardrobeItem
  action: 'move' | 'copy'
  componentsTransferred: number
  /** Planned component references that did not read back at the destination. */
  unresolvedComponentIds: string[]
}

/**
 * Look `itemId` up in a location. The hit carries the folder's whole item list
 * so a composite's same-folder components can be gathered.
 */
async function findInLocation(
  location: WardrobeLocation,
  itemId: string,
): Promise<ResolvedSource | null> {
  const containerItems = await location.readItems(true)
  const item = containerItems.find((i) => i.id === itemId)
  if (!item) return null
  return { location, item, containerItems }
}

/**
 * Probe the tiers a character wears from, in precedence order — their vault,
 * then their groups' stores (membership order, the first group to claim a
 * store keeps it), then every store of the project (official first), then
 * General — for the item. The same walk and order as the wearable pool. A
 * probe only reads: a store that doesn't exist yet is skipped, never
 * provisioned (bug 192).
 */
async function resolveSourceItem(
  sourceCharacterId: string,
  sourceProjectId: string | null,
  itemId: string,
  repos: RepositoryContainer,
): Promise<ResolvedSource | null> {
  const personal = await resolveWardrobeLocation('character', sourceCharacterId, repos)
  if (!personal) return null
  const own = await findInLocation(personal, itemId)
  if (own) return own

  // The source character is the one wearing the item, so their memberships
  // are the right scope — matching how the wearable pool resolves the tier.
  for (const group of await groupLocationsForCharacter(sourceCharacterId)) {
    const hit = await findInLocation(group, itemId)
    if (hit) return hit
  }

  if (sourceProjectId) {
    for (const project of await projectLocations(sourceProjectId, repos)) {
      const hit = await findInLocation(project, itemId)
      if (hit) return hit
    }
  }

  const general = await resolveWardrobeLocation('general', null, repos)
  return general ? findInLocation(general, itemId) : null
}

/**
 * The project tier as locations: the official store (through the location, so
 * it carries the project's origin), then every other linked store, tagged
 * with the project too. Read-only — nothing is provisioned. The nearest store
 * that has the item is its source, so a project whose stores cannot be listed
 * whole is a `ReachUnreadableError`.
 */
async function projectLocations(
  projectId: string,
  repos: RepositoryContainer,
): Promise<WardrobeLocation[]> {
  const official = await resolveWardrobeLocation('project', projectId, repos)
  const { mountPointIds } = requireWholeReach(await resolveProjectMountPointIds(projectId), "look through the project's shelves")
  if (!official && mountPointIds.length === 0) return []
  const origin = official?.origin ?? {
    scope: 'project' as const,
    id: projectId,
    name: (await repos.projects.findByIdRaw(projectId))?.name || 'Project',
  }
  return mountPointIds.map((mountPointId) =>
    official && official.mountPointId === mountPointId
      ? official
      : locationForMount({ mountPointId, scope: 'project', characterId: null }, projectId, origin),
  )
}

/** The wardrobe's binding of the transfer kernel. */
const transfer = createItemTransfer<WardrobeItem, WardrobeLocation, WardrobeItem>({
  tag: '[WardrobeTransfers]',
  context: 'wardrobe',
  noun: { label: 'Wardrobe item', short: 'item', idKey: 'itemId' },
  readAll: (location) => location.readItems(true),
  normalizeFolder: normalizeWardrobeFolderPathOrRoot,
  errors: {
    // The source is found by probing, so when two moves of one item race the
    // loser finds it already at the destination: say so, not "same place".
    sameLocation: () => new WardrobeTransferRefusedError('That item is already at the destination'),
    idTaken: () => new WardrobeTransferRefusedError('An item with that id already exists at the destination'),
  },
  plannedOverrides: (destination) => ({ characterId: destination.characterId }),
  remapReferences: (planned, idMap) => ({
    ...planned,
    componentItemIds: planned.componentItemIds.map((id) => idMap.get(id) ?? id),
  }),
  images: {
    carry: (repos, args) => carryItemImages(repos, args),
    commitMoved: (itemId, pending) => commitMovedImages(itemId, pending),
    discardMoved: (itemId, pending) => discardMovedImages(itemId, pending),
    cleanup: (repos, itemId, logTag, meta) => cleanupItemImages(repos, itemId, logTag, meta),
  },
  landed: (_repos, _destination, stored) => stored,
});

/**
 * Move or copy one wardrobe item (and, for an outfit, its same-container
 * components as `components` says) to another tier. Every refusal is decided
 * before anything is written, and again inside the destination's write chain.
 */
export async function transferWardrobeItem(
  repos: RepositoryContainer,
  userId: string,
  body: WardrobeTransferRequest,
): Promise<WardrobeTransferResult> {
  const explicit = body.source
    ? await resolveWardrobeLocation(body.source.scope, body.source.id, repos)
    : null
  const source = body.source
    ? explicit && (await findInLocation(explicit, body.itemId))
    : await resolveSourceItem(
        body.sourceCharacterId as string,
        body.sourceProjectId ?? null,
        body.itemId,
        repos,
      )
  if (!source) throw new WardrobeTransferSourceNotFoundError()

  const destination = await resolveWardrobeLocation(
    body.destination.scope,
    body.destination.id,
    repos,
    { ensure: true },
  )
  if (!destination) throw new WardrobeTransferRefusedError('Invalid destination')

  // The components travelling along: the transitive closure of the outfit's
  // components that live in the same source container. All-or-nothing.
  const componentMode: ComponentMode = body.components ?? 'none'
  const travellingComponents =
    componentMode === 'none' ? [] : collectContainerComponents([source.item], source.containerItems)
  logger.debug('[WardrobeTransfers] Source found', {
    itemId: source.item.id,
    sourceScope: source.location.scope,
    componentMode,
    components: travellingComponents.length,
    context: 'wardrobe',
  })

  const { stored, companions } = await transfer(repos, {
    action: body.action,
    source: source.location,
    destination,
    record: source.item,
    userId,
    ...(componentMode !== 'none' && { companions: { records: travellingComponents, mode: componentMode } }),
  })

  // Post-write verification: read the outfit BACK from the destination and
  // check that its component references survived the storage round-trip
  // exactly as planned — the vault serializes references as title slugs, so
  // a subtle resolution bug shows up here, not in the value the write
  // returned. Anything planned-but-absent from the read-back list is reported.
  const afterOutfit = await destination.findItem(stored.id)
  const readBackIds = new Set(afterOutfit?.componentItemIds ?? [])
  const unresolvedComponentIds = stored.componentItemIds.filter((id) => !readBackIds.has(id))
  if (!afterOutfit || unresolvedComponentIds.length > 0) {
    logger.error('[WardrobeTransfers] Transferred outfit did not read back with its planned component references', {
      userId,
      outfitId: stored.id,
      outfitFoundAtDestination: Boolean(afterOutfit),
      plannedComponentIds: stored.componentItemIds,
      readBackComponentIds: afterOutfit?.componentItemIds ?? [],
      unresolvedComponentIds,
      destinationScope: destination.scope,
      destinationMountPointId: destination.mountPointId,
    })
  }

  return {
    wardrobeItem: stored,
    action: body.action,
    componentsTransferred: companions.length,
    unresolvedComponentIds,
  }
}
