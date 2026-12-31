/**
 * Wardrobe writes — the one place a wardrobe item reaches disk.
 *
 * Every wardrobe tier is a `Wardrobe/` folder in some mount: a character's
 * vault, Quilltap General, a project store or a group store. Each mutation
 * reads the folder's current items, applies the change in memory, and
 * re-projects the whole folder via `projectVaultWardrobe` (which dedupes
 * filenames, renames on title change, and sweeps removed files). A file that
 * loses its id to another file (a Scriptorium copy) is not an item and is
 * carried through to the projection to be left alone. The
 * `wardrobe_items` DB table is gone; nothing here writes a row.
 *
 * Writes to a given mount are serialized through a per-mount promise chain so
 * two concurrent mutations can't each read a stale snapshot and clobber one
 * another.
 *
 * Callers address a folder through a {@link WardrobeMount}. New code gets one
 * from `resolveWardrobeLocation` (`lib/wardrobe/location.ts`), which also owns
 * the archived-character tombstone; {@link resolveWardrobeMount} is the
 * character-id-or-General resolver the repository's legacy adapters and the
 * location module share.
 *
 * @module database/repositories/vault-overlay/wardrobe-writes
 */

import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/locator';
import type { WardrobeItem } from '@/lib/schemas/wardrobe.types';
import { isComposite } from '@/lib/schemas/wardrobe.types';
import { detectComponentCycles } from '@/lib/wardrobe/expand-composites';
import {
  isSafeWardrobeFolderPath,
  normalizeWardrobeFolderPathOrRoot,
  WardrobeFolderConflictError,
  WardrobeFolderNotFoundError,
  WardrobeFolderPathError,
  WardrobeItemNotInLocationError,
  WARDROBE_FOLDER_RULES,
  type WardrobeFolder,
} from '@/lib/wardrobe/folders';
import { hasStableWardrobeItemId, isWardrobeItemDocument } from '@/lib/wardrobe/vault-parsers';
import { readCharacterVaultWardrobe } from '@/lib/wardrobe/vault-readers';
import { projectVaultWardrobe } from '@/lib/wardrobe/vault-sync';
import {
  chainKey,
  createFolderIn,
  deleteFolderIn,
  listFolderPathsIn,
  listFoldersIn,
  renameFolderIn,
  resolveVaultFolderMount,
  runSerialized as runSerializedOnKey,
  type ItemFolderTree,
  type VaultFolderMount,
  type VaultFolderMountScope,
} from '@/lib/mount-index/item-folder-ops';
import { readGeneralWardrobe } from '@/lib/mount-index/general-wardrobe';
import { filesOfItems, itemFilesOf, type ItemDeleteOptions, type ItemWriteGuard } from '@/lib/mount-index/item-store';
import { assertFilesRemoved, type ProjectionResult } from '@/lib/mount-index/vault-projection';
import { CHARACTER_WARDROBE_JSON_PATH } from '@/lib/characters/vault/layout';
import { guardDocumentWrites } from '@/lib/mount-index/database-store';
import { getErrorMessage } from '@/lib/error-utils';
import { processSingleton } from '@/lib/utils/process-singleton';

/** The four wardrobe tiers. */
export type WardrobeMountScope = VaultFolderMountScope;

/** A wardrobe tier's folder on disk. */
export type WardrobeMount = VaultFolderMount;

function runSerialized<T>(mountPointId: string, fn: () => Promise<T>): Promise<T> {
  return runSerializedOnKey(chainKey(WARDROBE_FOLDER_RULES, mountPointId), fn);
}

/**
 * Resolve the folder for a character id, or Quilltap General for `null`.
 * Returns null when no mount is available (no linked vault, General not
 * there). Throws `CharacterArchivedError` for an archived character: a
 * pruned vault is still live, so refusing here is what keeps the tombstone.
 * A delegate over the shared `resolveVaultFolderMount`.
 */
export function resolveWardrobeMount(
  characterId: string | null | undefined,
): Promise<WardrobeMount | null> {
  return resolveVaultFolderMount(characterId);
}

/** A shared-tier folder (project or group store) addressed by its mount. */
export function mountWardrobeLocation(
  mountPointId: string,
  scope: Exclude<WardrobeMountScope, 'character'> = 'project',
): WardrobeMount {
  return { mountPointId, scope, characterId: null };
}

/**
 * Every item (archived included) currently in the folder, `characterId`
 * coerced to the folder's owner. Component refs that live in another tier
 * stay as UUIDs (see `resolveAndCheckComponentItems`).
 */
export async function readMountItems(mount: WardrobeMount): Promise<WardrobeItem[]> {
  return (await scanMountItems(mount)).items;
}

/** One read of the folder: its items plus the duplicate-id files a projection must keep. */
interface WardrobeMountScan {
  items: WardrobeItem[];
  duplicatePaths: Set<string>;
  /** The id each of those carries. */
  copyIds: Map<string, string>;
  /** Each item's current file, by id. */
  pathById: Map<string, string>;
}

async function scanMountItems(mount: WardrobeMount): Promise<WardrobeMountScan> {
  const vault = await readCharacterVaultWardrobe(
    mount.mountPointId,
    mount.characterId ?? undefined,
  );
  if (!vault) return { items: [], duplicatePaths: new Set(), copyIds: new Map(), pathById: new Map() };
  return {
    items: vault.items.map((item) => ({ ...item, characterId: mount.characterId })),
    duplicatePaths: vault.duplicatePaths ?? new Set(),
    copyIds: new Map((vault.duplicates ?? []).map(({ path, itemId }) => [path, itemId])),
    pathById: vault.pathById ?? new Map(),
  };
}

/** Re-project the folder with the duplicate-id files from the scan it was read in. */
function projectScanned(
  mount: WardrobeMount,
  scan: WardrobeMountScan,
  items: readonly WardrobeItem[],
  opts: { checkOnly?: boolean; removing?: ReadonlySet<string> } = {},
): Promise<ProjectionResult> {
  return projectVaultWardrobe(mount.mountPointId, mount.characterId ?? mount.mountPointId, items, {
    duplicatePaths: scan.duplicatePaths,
    pathById: scan.pathById,
    asRead: new Set(scan.items),
    ...opts,
  });
}

/** Refuse now what an update of these items would be refused for; write nothing. */
export async function guardRewritesInMount(mount: WardrobeMount, ids: readonly string[]): Promise<void> {
  const scan = await scanMountItems(mount);
  await guardDocumentWrites(mount.mountPointId, itemFilesOf(scan.pathById, ids), 'wardrobe.rewrite');
  await projectScanned(mount, scan, scan.items, { checkOnly: true });
}

/**
 * The id→item map a save-time cycle check walks: the folder's own items, then
 * every other item the folder's composites could reach. A character's composite
 * can gather parts from any tier the character wears from, so its peers are the
 * character's whole wearable pool; a shared composite's are General's items.
 */
async function buildCyclePeers(
  mount: WardrobeMount,
  current: readonly WardrobeItem[],
): Promise<Map<string, WardrobeItem>> {
  const map = new Map<string, WardrobeItem>();
  for (const item of current) map.set(item.id, item);
  try {
    if (mount.characterId) {
      const { loadWearablePool } = await import('@/lib/wardrobe/pool');
      const pool = await loadWearablePool(getRepositories(), mount.characterId, undefined, {
        ownItems: current,
      });
      for (const item of pool.byId.values()) {
        if (!map.has(item.id)) map.set(item.id, item);
      }
    } else if (mount.scope !== 'general') {
      for (const item of await readGeneralWardrobe(true)) {
        if (!map.has(item.id)) map.set(item.id, item);
      }
    }
  } catch (error) {
    logger.warn('Wardrobe cycle check could not load peer tiers; checking the folder alone', {
      mountPointId: mount.mountPointId,
      scope: mount.scope,
      context: 'wardrobe',
      error: getErrorMessage(error),
    });
  }
  return map;
}

/** The message every cycle refusal carries; the routes map it to a 400. */
export const COMPONENT_CYCLE_MESSAGE = 'component cycle';

/** Thrown when a save would make a composite contain itself. */
export class WardrobeComponentCycleError extends Error {
  constructor(itemId: string, cycles: string[][]) {
    super(
      `Wardrobe item ${itemId} would create a ${COMPONENT_CYCLE_MESSAGE}: ${cycles
        .map((c) => c.join(' → '))
        .join('; ')}`,
    );
    this.name = 'WardrobeComponentCycleError';
  }
}

function assertNoCycles(item: WardrobeItem, peers: Map<string, WardrobeItem>): void {
  if (!isComposite(item)) return;
  peers.set(item.id, item);
  const cycles = detectComponentCycles(item.id, item.componentItemIds, peers);
  if (cycles.length > 0) {
    throw new WardrobeComponentCycleError(item.id, cycles);
  }
}

/**
 * The folder an item is written to: a structurally safe folder as given
 * (normal form, or a hand-made folder the store already holds), anything else
 * (an imported bundle's `../x`) normalised, or the root when it can't be. The
 * operator-facing paths resolve folders first (`resolveWardrobeFolder`); this
 * is the last line of defence for the ones that don't.
 */
function safeFolder(folder: string | null | undefined): string {
  if (!folder) return '';
  if (isSafeWardrobeFolderPath(folder)) return folder;
  const normalised = normalizeWardrobeFolderPathOrRoot(folder);
  logger.debug('Wardrobe write normalised an incoming folder', { folder, normalised, context: 'wardrobe' });
  return normalised;
}

/**
 * Create an item in the folder. A `guard` sees the folder's items as they are
 * inside its write chain and throws to refuse the write (a transfer's
 * destination rules, `ItemWriteGuard`).
 */
export async function createInMount(
  mount: WardrobeMount,
  item: WardrobeItem,
  opts: { guard?: ItemWriteGuard<WardrobeItem> } = {},
): Promise<WardrobeItem> {
  return runSerialized(mount.mountPointId, async () => {
    const scan = await scanMountItems(mount);
    const current = scan.items;
    opts.guard?.(current);
    assertNoCycles(item, await buildCyclePeers(mount, current));
    const stored: WardrobeItem = { ...item, folder: safeFolder(item.folder), characterId: mount.characterId };
    await projectScanned(mount, scan, [...current, stored]);
    logger.debug('Wardrobe item created in folder', {
      mountPointId: mount.mountPointId,
      scope: mount.scope,
      wardrobeItemId: stored.id,
      folder: stored.folder,
      context: 'wardrobe',
    });
    return stored;
  });
}

/** Patch an item in the folder; null when the id isn't there. */
export async function updateInMount(
  mount: WardrobeMount,
  id: string,
  patch: Partial<WardrobeItem>,
): Promise<WardrobeItem | null> {
  const [updated] = await updateManyInMount(mount, [{ id, patch }]);
  return updated ?? null;
}

/** One item's patch in an {@link updateManyInMount} batch. */
export interface WardrobeItemPatch {
  id: string;
  patch: Partial<WardrobeItem>;
}

/**
 * A batch computed from the folder's items as they are *inside* its write
 * chain — the read-modify-write form of {@link updateManyInMount}. A change
 * derived from an item's current value (a pronoun-guidance delta) must be
 * planned here, never from a read taken before the chain: two overlapping
 * requests would each start from the same old value and the later write
 * would erase the earlier (#450). The plan may throw to refuse the batch
 * before anything is written; returning no patches writes nothing.
 */
export type WardrobePatchPlan = (current: readonly WardrobeItem[]) => readonly WardrobeItemPatch[];

/** Fixed patches, or a plan run against the folder inside its write chain. */
export type WardrobePatchSource = readonly WardrobeItemPatch[] | WardrobePatchPlan;

/** Options for {@link updateManyInMount}. */
export interface UpdateManyOptions {
  /**
   * Refuse the whole batch — before anything is written — when any id isn't
   * in the folder (`WardrobeItemNotInLocationError`). Without it a missing id
   * is skipped.
   */
  requireAll?: boolean;
}

/**
 * Patch several items in the folder with one read and **one** projection.
 * Returns the updated items in patch order; an id that isn't in the folder is
 * skipped (or, with `requireAll`, refuses the batch). `patches` may be a
 * {@link WardrobePatchPlan}, run against the items read inside the chain.
 */
export async function updateManyInMount(
  mount: WardrobeMount,
  patches: WardrobePatchSource,
  opts: UpdateManyOptions = {},
): Promise<WardrobeItem[]> {
  if (typeof patches !== 'function' && patches.length === 0) return [];
  return runSerialized(mount.mountPointId, () => updateManyUnserialized(mount, patches, opts));
}

/** The body of {@link updateManyInMount}, for callers already on the mount's chain. */
async function updateManyUnserialized(
  mount: WardrobeMount,
  source: WardrobePatchSource,
  opts: UpdateManyOptions = {},
  scanned?: WardrobeMountScan,
): Promise<WardrobeItem[]> {
  const scan = scanned ?? await scanMountItems(mount);
  const current = scan.items;
  let patches: readonly WardrobeItemPatch[];
  if (typeof source === 'function') {
    patches = source(current);
    logger.debug('Wardrobe batch planned inside the write chain', {
      mountPointId: mount.mountPointId,
      scope: mount.scope,
      itemsRead: current.length,
      planned: patches.length,
      context: 'wardrobe',
    });
    if (patches.length === 0) return [];
  } else {
    patches = source;
  }
  const indexById = new Map(current.map((item, idx) => [item.id, idx]));
  if (opts.requireAll) {
    const missing = patches.map((p) => p.id).filter((id) => !indexById.has(id));
    if (missing.length > 0) throw new WardrobeItemNotInLocationError(Array.from(new Set(missing)));
  }
  const next = current.slice();
  const now = new Date().toISOString();
  const updatedIds: string[] = [];
  let peers: Map<string, WardrobeItem> | null = null;
  let movesFolder = false;

  for (const { id, patch } of patches) {
    const idx = indexById.get(id);
    if (idx === undefined) continue;
    const before = next[idx];
    const merged: WardrobeItem = {
      ...before,
      ...patch,
      ...(patch.folder !== undefined && { folder: safeFolder(patch.folder) }),
      id: before.id,
      characterId: mount.characterId,
      createdAt: before.createdAt,
      updatedAt: now,
    };
    if (isComposite(merged)) {
      peers ??= await buildCyclePeers(mount, current);
      assertNoCycles(merged, peers);
    }
    if ((merged.folder ?? '') !== (before.folder ?? '')) movesFolder = true;
    next[idx] = merged;
    updatedIds.push(id);
  }
  if (updatedIds.length === 0) return [];

  await projectScanned(mount, scan, next);
  logger.debug('Wardrobe items updated in folder', {
    mountPointId: mount.mountPointId,
    scope: mount.scope,
    wardrobeItemIds: updatedIds,
    count: updatedIds.length,
    movesFolder,
    context: 'wardrobe',
  });

  return updatedIds.map((id) => next[indexById.get(id) as number]);
}

// ============================================================================
// Folders — the operator's filing under `Wardrobe/` (shared implementation
// in `item-folder-ops.ts`)
// ============================================================================

/**
 * The scan behind each item list the folder operations read, by that very
 * array, as the item-store kernel keeps it: a folder operation reads, then
 * writes what it read back on the same chain, and the write may sweep only what
 * that read saw.
 */
const treeScans = processSingleton('wardrobe.treeScans', () => new WeakMap<readonly WardrobeItem[], WardrobeMountScan>());

/** The wardrobe's folder tree, as the shared folder operations see it. */
const WARDROBE_TREE: ItemFolderTree<WardrobeItem> = {
  rules: WARDROBE_FOLDER_RULES,
  ext: '.md',
  context: 'wardrobe',
  isItemDocument: isWardrobeItemDocument,
  hasStableId: hasStableWardrobeItemId,
  read: async (mount) => {
    const scan = await scanMountItems(mount);
    treeScans.set(scan.items, scan);
    return scan.items;
  },
  reproject: async (mount, items) => {
    await projectScanned(mount, treeScans.get(items) ?? await scanMountItems(mount), items);
  },
  refile: (mount, patches, current) =>
    updateManyUnserialized(
      mount,
      patches.map(({ id, folder }) => ({ id, patch: { folder } })),
      {},
      treeScans.get(current),
    ),
  errors: {
    path: (message) => new WardrobeFolderPathError(message),
    notFound: (folder) => new WardrobeFolderNotFoundError(folder),
    conflict: (folder, message) => new WardrobeFolderConflictError(folder, message),
  },
};

/**
 * Every folder under the tier's `Wardrobe/`: the union of the store's folder
 * rows (empty folders persist as rows) and the folders implied by item paths,
 * minus `images/`. `itemCount` counts non-archived items directly inside.
 */
export function listFoldersInMount(mount: WardrobeMount): Promise<WardrobeFolder[]> {
  return listFoldersIn(WARDROBE_TREE, mount);
}

/**
 * The paths of every folder under the tier's `Wardrobe/`, from the store's
 * folder rows alone, minus `images/`: what `resolveWardrobeFolder` resolves
 * an operator's request against.
 */
export function listFolderPathsInMount(mount: WardrobeMount): Promise<string[]> {
  return listFolderPathsIn(WARDROBE_TREE, mount);
}

/** Create a folder (and its missing ancestors); idempotent and case-insensitive. */
export function createFolderInMount(mount: WardrobeMount, folder: string): Promise<WardrobeFolder> {
  return createFolderIn(WARDROBE_TREE, mount, folder);
}

/** Rename a folder in place; its items follow because the path is the truth. */
export function renameFolderInMount(
  mount: WardrobeMount,
  folder: string,
  newName: string,
): Promise<WardrobeFolder> {
  return renameFolderIn(WARDROBE_TREE, mount, folder, newName);
}

/**
 * Delete a folder, sending everything in it up one level. A folder holding
 * files that are not wardrobe items (a picture, a nested `instructions.md`, a
 * `.txt`) is refused before anything moves.
 */
export function deleteFolderInMount(
  mount: WardrobeMount,
  folder: string,
): Promise<{ movedItems: number; movedFolders: number; parent: string }> {
  return deleteFolderIn(WARDROBE_TREE, mount, folder);
}

/** Refuse now what a delete of these items would be refused for; write nothing. An outfit that names one is written again. */
export async function guardDeleteInMount(mount: WardrobeMount, ids: readonly string[]): Promise<void> {
  const scan = await scanMountItems(mount);
  filesOfItems(scan.pathById, scan.copyIds, ids);
  const doomed = new Set(ids);
  await projectScanned(mount, scan, scan.items.filter((item) => !doomed.has(item.id)), { checkOnly: true });
}

/**
 * Delete items from the folder in one write; the ids that were there and are gone.
 * Throws when a file could not be removed: nothing that names the item may change then.
 * Refused while another file carries the id of one (`filesOfItems`).
 *
 * An outfit that names a deleted item is written before the file goes, unlike a kit
 * in the item-store kernel, because that write takes nothing from it: the piece it
 * had by its title it then has by its id, which is right whether the file goes, stays
 * or moves to another tier. A title whose file has gone would name nothing.
 */
export async function deleteInMount(
  mount: WardrobeMount,
  ids: readonly string[],
  { guard }: ItemDeleteOptions<WardrobeItem> = {},
): Promise<string[]> {
  return runSerialized(mount.mountPointId, async () => {
    const scan = await scanMountItems(mount);
    const current = scan.items;
    guard?.(current);
    const wanted = new Set(ids);
    const removed = current.filter((i) => wanted.has(i.id)).map((i) => i.id);
    if (removed.length === 0) return [];
    const files = filesOfItems(scan.pathById, scan.copyIds, removed);
    const { notRemoved } = await projectScanned(mount, scan, current.filter((i) => !wanted.has(i.id)), { removing: files });
    // An item with no file of its own was read from the legacy file.
    const legacy = removed.some((id) => !scan.pathById.has(id)) ? [CHARACTER_WARDROBE_JSON_PATH] : [];
    assertFilesRemoved(notRemoved, [...files, ...legacy]);
    logger.debug('Wardrobe items deleted from folder', {
      mountPointId: mount.mountPointId,
      scope: mount.scope,
      wardrobeItemIds: removed,
      context: 'wardrobe',
    });
    return removed;
  });
}
