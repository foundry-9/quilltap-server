/**
 * Wardrobe Location — the one answer to "where does this item live, and how
 * do I read and write there".
 *
 * A location is one wardrobe tier's `Wardrobe/` folder: a character's vault,
 * Quilltap General, a project's official store or a group's official store.
 * It always carries the backing mount, the origin a collection read tags its
 * items with, the item operations every caller needs, and the folder
 * operations the browser files with (an item's folder is its path under
 * `Wardrobe/` and nothing else). Routes, transfers,
 * item pictures and the tools all address a tier through this; nobody
 * switches on scope to pick a writer, and nobody passes an owner-id hint.
 *
 * Provisioning is opt-in: `ensure: true` creates a project/group store and
 * its `Wardrobe/` folder when missing, and is for callers about to write. A
 * read probe passes `false` and gets null for a store that doesn't exist yet.
 *
 * Every write through a location that changes something publishes the
 * `wardrobe` realtime topic once it lands, so an open wardrobe browser
 * re-reads whoever made the change (the operator in another window, a
 * character's `wardrobe_*` tool, Pascal). In the job child the publish is a
 * no-op and the commit hook names the topic instead
 * (`lib/realtime/job-topics.ts`).
 *
 * The archived-character tombstone stays where it lives
 * (`resolveWardrobeMount` throws `CharacterArchivedError`): an archived
 * character's location still reads, but every write through it — and
 * `writableMountPointId()`, for writers that touch the folder some other way —
 * throws.
 *
 * Server-only.
 *
 * @module lib/wardrobe/location
 */

import { z } from 'zod';
import { logger } from '@/lib/logger';
import { publishRealtime } from '@/lib/realtime/bus';
import {
  createFolderInMount,
  createInMount,
  deleteFolderInMount,
  deleteInMount,
  listFolderPathsInMount,
  listFoldersInMount,
  readMountItems,
  renameFolderInMount,
  resolveWardrobeMount,
  guardDeleteInMount,
  guardRewritesInMount,
  updateManyInMount,
  type WardrobeItemPatch,
  type WardrobeMount,
  type WardrobePatchSource,
} from '@/lib/wardrobe/vault-writes';
import type { ItemFolderLocation } from '@/lib/mount-index/item-folder-location';
import type { ItemDeleteOptions, ItemWriteGuard } from '@/lib/mount-index/item-store';
import { groupMountsFor, groupOriginMap, resolveOwnerStore } from '@/lib/mount-index/reach';
import { requireWholeReach } from '@/lib/mount-index/unread-tier';
import { SHARED_WARDROBE_FOLDER } from '@/lib/mount-index/shared-wardrobe';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { WardrobeItem } from '@/lib/schemas/wardrobe.types';
import { resolveWardrobeFolder, type WardrobeFolder } from '@/lib/wardrobe/folders';
import {
  GENERAL_WARDROBE_ORIGIN,
  type WardrobeOrigin,
} from '@/lib/wardrobe/wardrobe-container';
import { guardStoreWriteById } from '@/lib/mount-index/store-write-guard';

/** The four wardrobe tiers, as a Zod enum for request bodies. */
export const WardrobeScopeSchema = z.enum(['character', 'group', 'project', 'general']);
export type WardrobeScope = z.infer<typeof WardrobeScopeSchema>;

/**
 * One wardrobe tier's `Wardrobe/` folder: the shared folder half
 * (`ItemFolderLocation`) plus the wardrobe's item reads and writes.
 */
export interface WardrobeLocation extends ItemFolderLocation {
  scope: WardrobeScope;
  /** What a collection read tags this tier's items with. */
  origin: WardrobeOrigin;
  /** Every item in the folder; archived ones only when asked. */
  readItems(includeArchived?: boolean): Promise<WardrobeItem[]>;
  /** One item from the folder (archived included), or null. */
  findItem(id: string): Promise<WardrobeItem | null>;
  /** Write a new item; a `guard` refuses it inside the folder's write chain (`ItemWriteGuard`). */
  create(item: WardrobeItem, opts?: { guard?: ItemWriteGuard<WardrobeItem> }): Promise<WardrobeItem>;
  update(id: string, patch: Partial<WardrobeItem>): Promise<WardrobeItem | null>;
  /**
   * Patch several items with one read and one projection; the updated items
   * in patch order (an id not in the folder is skipped). `update` is this
   * with one patch. Pass a plan (`WardrobePatchPlan`) instead of patches when
   * the change depends on an item's current value: it runs against the
   * folder as read inside its write chain, so overlapping writes can't lose
   * one another (#450).
   */
  updateMany(patches: WardrobePatchSource, opts?: { requireAll?: boolean }): Promise<WardrobeItem[]>;
  /** Delete items in one write; the ids that were there and are gone. */
  delete(ids: readonly string[], opts?: ItemDeleteOptions<WardrobeItem>): Promise<string[]>;
  listFolders(): Promise<WardrobeFolder[]>;
}

export interface ResolveWardrobeLocationOptions {
  /** Provision a missing project/group store and its folder. For writers. */
  ensure?: boolean;
}

export { locationKey } from '@/lib/mount-index/item-folder-location';

/**
 * Build a location over a folder. Writes re-resolve a character's mount at
 * write time so the tombstone check sees the character as it is now.
 */
export function locationForMount(
  mount: WardrobeMount,
  id: string | null,
  origin: WardrobeOrigin,
): WardrobeLocation {
  const writableMount = async (): Promise<WardrobeMount> => {
    if (mount.scope !== 'character') return mount;
    const current = await resolveWardrobeMount(mount.characterId);
    if (!current) throw new Error(`Character ${mount.characterId} has no linked vault`);
    return current;
  };

  /**
   * Run a write against the current writable mount, then tell the open
   * browsers — only when something landed (`landed`, default always; a batch
   * or delete that matched nothing changed nothing).
   */
  const write = async <T>(
    op: string,
    fn: (target: WardrobeMount) => Promise<T>,
    landed: (result: T) => boolean = () => true,
  ): Promise<T> => {
    const result = await fn(await writableMount());
    const changed = landed(result);
    if (changed) publishRealtime('wardrobe');
    logger.debug('[WardrobeLocation] Location write', {
      op,
      mountPointId: mount.mountPointId,
      scope: mount.scope,
      published: changed,
      context: 'wardrobe',
    });
    return result;
  };

  // Identity and timestamps are the writer's, never a patch's.
  const clean = (patches: readonly WardrobeItemPatch[]): WardrobeItemPatch[] =>
    patches.map(({ id: itemId, patch }) => {
      const rest = { ...patch };
      delete rest.id;
      delete rest.createdAt;
      delete rest.updatedAt;
      return { id: itemId, patch: rest };
    });
  const updateMany: WardrobeLocation['updateMany'] = (patches, opts) => {
    const cleaned: WardrobePatchSource =
      typeof patches === 'function' ? (current) => clean(patches(current)) : clean(patches);
    return write('updateMany', (target) => updateManyInMount(target, cleaned, opts), (updated) => updated.length > 0);
  };

  return {
    scope: mount.scope,
    id,
    mountPointId: mount.mountPointId,
    characterId: mount.characterId,
    origin,
    async readItems(includeArchived = false) {
      const items = await readMountItems(mount);
      return includeArchived ? items : items.filter((item) => !item.archivedAt);
    },
    async findItem(itemId) {
      return (await readMountItems(mount)).find((item) => item.id === itemId) ?? null;
    },
    create: (item, opts) => write('create', (target) => createInMount(target, item, opts)),
    async update(itemId, patch) {
      const [updated] = await updateMany([{ id: itemId, patch }]);
      return updated ?? null;
    },
    updateMany,
    delete: (ids, opts) => write('delete', (target) => deleteInMount(target, ids, opts), (removed) => removed.length > 0),
    async listFolders() {
      return listFoldersInMount(mount);
    },
    async resolveFolder(requested) {
      if (!requested || !requested.trim()) return '';
      return resolveWardrobeFolder(await listFolderPathsInMount(mount), requested);
    },
    createFolder: (path) => write('createFolder', (target) => createFolderInMount(target, path)),
    renameFolder: (path, newName) => write('renameFolder', (target) => renameFolderInMount(target, path, newName)),
    deleteFolder: (path) => write('deleteFolder', (target) => deleteFolderInMount(target, path)),
    async writableMountPointId(rewriting = []) {
      const target = await writableMount();
      const { mountPointId } = target;
      await guardStoreWriteById(mountPointId, 'write', { door: 'wardrobe location' });
      if (rewriting.length > 0) await guardRewritesInMount(target, rewriting);
      return mountPointId;
    },
    async assertDeletable(ids) {
      const target = await writableMount();
      await guardStoreWriteById(target.mountPointId, 'write', { door: 'wardrobe location' });
      await guardDeleteInMount(target, ids);
    },
  };
}

/**
 * Resolve `{ scope, id }` to a location, or null when the owner is missing
 * (or, for a character, not `userId`'s), when a non-General scope arrives
 * without an id, or when the backing store doesn't exist and `ensure` is off
 * (or can't be provisioned).
 */
export async function resolveWardrobeLocation(
  scope: WardrobeScope,
  id: string | null | undefined,
  repos: RepositoryContainer,
  opts: ResolveWardrobeLocationOptions = {},
): Promise<WardrobeLocation | null> {
  const location = await resolve(scope, id ?? null, repos, opts.ensure === true);
  logger.debug('[WardrobeLocation] Resolved wardrobe location', {
    scope,
    id: id ?? null,
    ensure: opts.ensure === true,
    found: location !== null,
    mountPointId: location?.mountPointId ?? null,
    context: 'wardrobe',
  });
  return location;
}

async function resolve(
  scope: WardrobeScope,
  id: string | null,
  repos: RepositoryContainer,
  ensure: boolean,
): Promise<WardrobeLocation | null> {
  const store = await resolveOwnerStore(scope, id, repos, {
    ensure: ensure ? { folder: SHARED_WARDROBE_FOLDER, onFolderFailure: 'swallow' } : undefined,
    archived: 'allow',
    context: 'wardrobe',
  });
  if (!store) return null;
  if (store.scope === 'general') {
    return locationForMount(
      { mountPointId: store.mountPointId, scope: 'general', characterId: null },
      null,
      GENERAL_WARDROBE_ORIGIN,
    );
  }
  const ownerId = store.owner.id as string;
  return locationForMount(
    { mountPointId: store.mountPointId, scope: store.scope, characterId: store.scope === 'character' ? ownerId : null },
    ownerId,
    { scope: store.scope, id: ownerId, name: store.owner.name },
  );
}

/**
 * Every group store a character can wear from, as locations — one per mount,
 * each tagged with its group's origin, strongest first (membership order; the
 * first group to claim a shared store keeps it). The read probe the transfer
 * route uses, which takes the item from the nearest shelf that has it: groups
 * that cannot be read whole are a `ReachUnreadableError`.
 */
export async function groupLocationsForCharacter(characterId: string): Promise<WardrobeLocation[]> {
  const { groups } = requireWholeReach(await groupMountsFor(characterId), "look through the shelves of the character's groups");
  const origins = groupOriginMap(groups);
  return Array.from(origins, ([mountPointId, origin]) =>
    locationForMount({ mountPointId, scope: 'group', characterId: null }, origin.id, origin),
  );
}
