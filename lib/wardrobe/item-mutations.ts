/**
 * Item mutations — the one way a wardrobe item is created or edited.
 *
 * The item routes (all four tiers), the `wardrobe_create` / `wardrobe_update`
 * tools and the transfer route build and patch items through here, so the
 * defaults, the composite `types` rule and the archive flag can't drift
 * between them:
 *
 *   - a fresh item's fields come from `wardrobeItemFromCreateBody`;
 *   - a composite's `types` are `buildCompositeTypes(components, designated)`
 *     — the components' slots plus any designated extras. Widen, never narrow
 *     (bug 195): an edit that doesn't restate `types` keeps every slot the
 *     composite already claimed;
 *   - `archived: boolean` becomes `archivedAt` through `archivedPatch`, which
 *     is idempotent (re-archiving keeps the original date, bug 188);
 *   - a requested `folder` is resolved against the wardrobe's own folders
 *     (`location.resolveFolder`: an existing folder as stored, else the new
 *     part normalised) on create, on an update that changes it, and in
 *     `moveItemsToFolder` — the one way a batch is filed. An update naming
 *     the folder the item is already in moves nothing;
 *   - pronoun guidance is changed for several items at once only by
 *     `changePronounGuidance` (the row menu's tick, with an outfit's pieces).
 *
 * Cycles are refused by the folder writer (`WardrobeComponentCycleError`).
 *
 * Server-only.
 *
 * @module lib/wardrobe/item-mutations
 */

import { randomUUID } from 'crypto';
import { logger } from '@/lib/logger';
import { isComposite } from '@/lib/schemas/wardrobe.types';
import type {
  PronounGuidanceChange,
  PronounGuidanceComponentMode,
  WardrobeItem,
  WardrobeItemType,
} from '@/lib/schemas/wardrobe.types';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import { archivedPatch } from '@/lib/mount-index/item-rules';
import { buildCompositeTypes } from '@/lib/wardrobe/composite-types';
import { wardrobeItemFromCreateBody, type WardrobeCreateBody } from '@/lib/wardrobe/create-body';
import { clampWardrobeImagePrompt } from '@/lib/wardrobe/image-prompt-limit';
import {
  isSameFolder,
  WARDROBE_FOLDER_RULES,
  WardrobeFolderPathError,
  WardrobeItemNotInLocationError,
} from '@/lib/wardrobe/folders';
import type { WardrobeLocation } from '@/lib/wardrobe/location';
import { moveItemsToFolderIn, type ItemFolderKind } from '@/lib/mount-index/item-folder-location';
import { loadWearablePool, type WearablePool } from '@/lib/wardrobe/pool';
import { noMounts, requireWholeReach, type TierMounts } from '@/lib/mount-index/unread-tier';
import {
  applyPronounGuidanceChange,
  pronounGuidancePieces,
  pronounGuidanceWouldChange,
} from '@/lib/wardrobe/pronoun-guidance';

/** Every item a composite in this location could name as a component. */
export type ComponentLookup = ReadonlyMap<string, WardrobeItem>;

/**
 * The components a composite at `location` may gather: a character's whole
 * wearable pool (project tier included when the caller knows it), or for a
 * shared tier its own folder plus Quilltap General. Pass the ids the composite
 * will name: see {@link requireComponentsRead}.
 */
export async function componentLookupFor(
  repos: RepositoryContainer,
  location: WardrobeLocation,
  componentItemIds: readonly string[],
  projectTier: TierMounts = noMounts(),
): Promise<ComponentLookup> {
  if (location.characterId) {
    return requireComponentsRead(await loadWearablePool(repos, location.characterId, projectTier), componentItemIds);
  }
  const map = new Map<string, WardrobeItem>();
  if (location.scope !== 'general') {
    const { readGeneralWardrobe } = await import('@/lib/mount-index/general-wardrobe');
    for (const item of await readGeneralWardrobe(true)) map.set(item.id, item);
  }
  for (const item of await location.readItems(true)) map.set(item.id, item);
  return map;
}

/**
 * The pool's items, or an error when a named component is not among them and
 * part of the reach could not be read. A composite's stored `types` are made
 * from its components, so one that is unread would cost the outfit its slots.
 *
 * @throws ReachUnreadableError
 */
export function requireComponentsRead(
  pool: Pick<WearablePool, 'byId' | 'unread'>,
  componentItemIds: readonly string[],
): ComponentLookup {
  if (componentItemIds.some((id) => !pool.byId.has(id))) {
    requireWholeReach(pool, 'save the outfit with its pieces');
  }
  return pool.byId;
}

/** Split component ids into the items found and the ids that weren't. */
export function validateComponentRefs(
  lookup: ComponentLookup,
  ids: readonly string[],
): { components: WardrobeItem[]; missing: string[] } {
  const components: WardrobeItem[] = [];
  const missing: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const item = lookup.get(id);
    if (item) components.push(item);
    else missing.push(id);
  }
  return { components, missing };
}

/** The `types` a composite stores, given its components and what it designates. */
function compositeTypes(
  lookup: ComponentLookup | undefined,
  componentItemIds: readonly string[],
  designated: readonly WardrobeItemType[],
): WardrobeItemType[] {
  if (!lookup) return [...designated];
  const { components } = validateComponentRefs(lookup, componentItemIds);
  const types = buildCompositeTypes(components, designated);
  return types.length > 0 ? types : [...designated];
}

export interface CreateItemOptions {
  /** Component lookup; without it a composite keeps the body's `types` as given. */
  lookup?: ComponentLookup;
  /** Keep an existing item's identity and history (transfers). */
  preserve?: Pick<WardrobeItem, 'id' | 'createdAt' | 'updatedAt'> &
    Partial<Pick<WardrobeItem, 'archivedAt' | 'imageFileId' | 'migratedFromClothingRecordId'>>;
}

/** Create an item at a location from a create body. */
export async function createItem(
  location: WardrobeLocation,
  body: WardrobeCreateBody,
  opts: CreateItemOptions = {},
): Promise<WardrobeItem> {
  const fields = wardrobeItemFromCreateBody(body, location.characterId);
  // The root needs no lookup (the tools always create there).
  fields.folder = fields.folder ? await location.resolveFolder(fields.folder) : '';
  if (isComposite(fields)) {
    fields.types = compositeTypes(opts.lookup, fields.componentItemIds, fields.types);
  }
  const now = new Date().toISOString();
  const item: WardrobeItem = {
    ...fields,
    id: opts.preserve?.id ?? randomUUID(),
    archivedAt: opts.preserve?.archivedAt ?? null,
    imageFileId: opts.preserve?.imageFileId ?? null,
    migratedFromClothingRecordId: opts.preserve?.migratedFromClothingRecordId ?? null,
    createdAt: opts.preserve?.createdAt ?? now,
    updatedAt: opts.preserve?.updatedAt ?? now,
  };
  const stored = await location.create(item);
  logger.debug('[ItemMutations] Created wardrobe item', {
    scope: location.scope,
    mountPointId: location.mountPointId,
    itemId: stored.id,
    composite: isComposite(stored),
    types: stored.types,
    context: 'wardrobe',
  });
  return stored;
}

/** An edit: any item field, plus the request-shaped archive flag. */
export type ItemPatch = Partial<Omit<WardrobeItem, 'id' | 'createdAt' | 'updatedAt' | 'archivedAt'>> & {
  archived?: boolean;
};

/**
 * Patch `current` at its location. A composite's `types` are recomputed
 * whenever its components or designated slots change, widening over the
 * slots it already claimed unless the patch restates them.
 */
export async function updateItem(
  location: WardrobeLocation,
  current: WardrobeItem,
  patch: ItemPatch,
  opts: { lookup?: ComponentLookup } = {},
): Promise<WardrobeItem | null> {
  const { archived, ...fields } = patch;
  const next: Partial<WardrobeItem> = { ...fields };
  if (fields.folder !== undefined) {
    if (isSameFolder(fields.folder, current.folder)) delete next.folder;
    else next.folder = await location.resolveFolder(fields.folder);
  }

  if (archived !== undefined) {
    const stamp = archivedPatch(current.archivedAt, archived, new Date().toISOString());
    if (stamp) next.archivedAt = stamp.archivedAt;
  }

  const componentItemIds = fields.componentItemIds ?? current.componentItemIds;
  if (componentItemIds.length > 0 && (fields.componentItemIds !== undefined || fields.types !== undefined)) {
    next.types = compositeTypes(opts.lookup, componentItemIds, fields.types ?? current.types);
  }

  const updated = await location.update(current.id, next);
  logger.debug('[ItemMutations] Updated wardrobe item', {
    scope: location.scope,
    mountPointId: location.mountPointId,
    itemId: current.id,
    fields: Object.keys(next),
    found: updated !== null,
    context: 'wardrobe',
  });
  return updated;
}

/**
 * Set several items' `imagePrompt` in one read and one projection (the
 * image-prompt optimizer's apply step). Each prompt is clamped to the cap;
 * an empty one clears the field. Composites and items not in the folder are
 * skipped — an outfit's cue is its leaves — judged against the folder as it
 * is inside its write chain. Returns the items written.
 */
export async function updateItemImagePrompts(
  location: WardrobeLocation,
  changes: ReadonlyArray<{ itemId: string; imagePrompt: string }>,
): Promise<WardrobeItem[]> {
  if (changes.length === 0) return [];
  const updated = await location.updateMany((items) => {
    const current = new Map(items.map((item) => [item.id, item]));
    return changes
      .filter((change) => {
        const item = current.get(change.itemId);
        return item !== undefined && !isComposite(item);
      })
      .map((change) => {
        const imagePrompt = clampWardrobeImagePrompt(change.imagePrompt);
        return { id: change.itemId, patch: { imagePrompt: imagePrompt || null } };
      });
  });
  logger.debug('[ItemMutations] Updated wardrobe image prompts', {
    scope: location.scope,
    mountPointId: location.mountPointId,
    requested: changes.length,
    written: updated.length,
    context: 'wardrobe',
  });
  return updated;
}

export type { PronounGuidanceChange };

/**
 * Apply one pronoun-guidance change to several items in one read and one
 * projection, planned against the folder inside its write chain — the only batch writer of guidance (the row menu's door; the
 * editor's single-item `PUT` goes through `updateItem`). With `components:
 * 'apply'` the same change reaches every same-wardrobe piece of the named
 * outfits, transitively and archived ones included; each piece keeps its
 * other sets (a delta, never "match the outfit"). Every named id must be an
 * item of this location (`WardrobeItemNotInLocationError`, before anything is
 * written). Only items whose stored list would differ are patched. Returns
 * the items written and how many of them were pieces rather than named items.
 */
export async function changePronounGuidance(
  location: WardrobeLocation,
  input: {
    itemIds: readonly string[];
    change: PronounGuidanceChange;
    components: PronounGuidanceComponentMode;
  },
): Promise<{ items: WardrobeItem[]; componentsChanged: number }> {
  const ids = Array.from(new Set(input.itemIds));
  // Planned inside the folder's write chain (#450): each item's new list is
  // computed from the list as it is now, so two quick ticks on one item both
  // land instead of the later erasing the earlier.
  const pieceIds = new Set<string>();
  const items = await location.updateMany(
    (all) => {
      const byId = new Map(all.map((item) => [item.id, item]));
      const missing = ids.filter((id) => !byId.has(id));
      if (missing.length > 0) throw new WardrobeItemNotInLocationError(missing);

      const named = ids.map((id) => byId.get(id) as WardrobeItem);
      const pieces =
        input.components === 'apply' ? pronounGuidancePieces(named, all, input.change).changing : [];
      for (const piece of pieces) pieceIds.add(piece.id);
      return [...named.filter((item) => pronounGuidanceWouldChange(item, input.change)), ...pieces].map(
        (item) => ({
          id: item.id,
          // An emptied list is stored as the editor's PUT stores one: the
          // frontmatter writer omits the key.
          patch: { pronounGuidance: applyPronounGuidanceChange(item.pronounGuidance, input.change) },
        }),
      );
    },
    { requireAll: true },
  );
  const componentsChanged = items.filter((item) => pieceIds.has(item.id)).length;
  logger.debug('[ItemMutations] Changed wardrobe pronoun guidance', {
    scope: location.scope,
    mountPointId: location.mountPointId,
    requested: ids.length,
    written: items.length,
    componentsChanged,
    op: input.change.op,
    subject: input.change.op === 'clear' ? null : input.change.subject,
    components: input.components,
    context: 'wardrobe',
  });
  return { items, componentsChanged };
}

/**
 * Archive (or restore) an item. Idempotent: an item already in the requested
 * state is returned untouched with `changed: false`.
 */
export async function setItemArchived(
  location: WardrobeLocation,
  current: WardrobeItem,
  archived: boolean,
): Promise<{ item: WardrobeItem | null; changed: boolean }> {
  const stamp = archivedPatch(current.archivedAt, archived, new Date().toISOString());
  if (!stamp) return { item: current, changed: false };
  const item = await location.update(current.id, stamp);
  logger.debug('[ItemMutations] Wardrobe item archive state changed', {
    scope: location.scope,
    itemId: current.id,
    archivedAt: stamp.archivedAt,
    context: 'wardrobe',
  });
  return { item, changed: item !== null };
}

/** Thrown when a move names an item that isn't filed in this location (a 400). */
export { WardrobeItemNotInLocationError };

/**
 * File several items into one folder at a location, with one read and one
 * projection. Every id must be an item of this location — a borrowed item
 * (one shown in a character's view from a shared tier) refuses the batch,
 * naming it, before anything moves. Returns the moved items as written.
 */
export function moveItemsToFolder(
  location: WardrobeLocation,
  itemIds: readonly string[],
  folder: string,
): Promise<WardrobeItem[]> {
  return moveItemsToFolderIn(WARDROBE_FOLDER_KIND, location, itemIds, folder);
}

/**
 * The wardrobe's folder kind — its rules and its path error — as the shared
 * item-folder mutations (`lib/mount-index/item-folder-location.ts`) take it.
 * Folder create / rename / delete run through those mutations from the route
 * factory's `itemFolderActionHandlers`.
 */
export const WARDROBE_FOLDER_KIND: ItemFolderKind = {
  rules: WARDROBE_FOLDER_RULES,
  pathError: (message) => new WardrobeFolderPathError(message),
};
