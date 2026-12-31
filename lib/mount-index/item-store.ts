/**
 * The item-store kernel — what the Wardrobe, the Inventory and the Atlas share
 * beneath their own rules (Refactor 4.13, item-family kernel).
 *
 * Each family keeps its chokepoint files (`location.ts`, `vault-writes.ts`,
 * `item-mutations.ts`, `pool.ts`) as thin bindings over this module:
 *
 * - {@link readTiers} reads the tiers of a reach and says what it could not
 *   read; {@link shadowLayers} shadows them, strongest first, first wins.
 * - {@link foldItemName} is the one name fold used for identity.
 * - {@link createItemFolderStore} is the writer a family binds with its
 *   serialiser: create, batched update, delete, the folder operations and
 *   the location write wrapper, every write serialised per folder.
 * - {@link archivedPatch} and {@link nextCopyTitle} are the small rules all
 *   three families share.
 *
 * **A whole-set rewrite never treats "unread" as "gone"** (#186): a reader
 * that rewrites a stored set from a pool consults {@link TierReads.unread}
 * before pruning what the pool could not resolve.
 *
 * Server-only.
 *
 * @module lib/mount-index/item-store
 */

import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { publishRealtime } from '@/lib/realtime/bus';
import {
  isSafeItemFolderPath,
  normalizeItemFolderPathOrRoot,
  type ItemFolder,
  type ItemFolderRules,
} from '@/lib/mount-index/item-folders';
import {
  chainKey,
  createFolderIn,
  deleteFolderIn,
  listFolderPathsIn,
  listFoldersIn,
  renameFolderIn,
  resolveVaultFolderMount,
  runSerialized,
  type ItemFolderTree,
  type VaultFolderMount,
} from '@/lib/mount-index/item-folder-ops';
import { assertFilesRemoved, projectArrayIntoVaultFolder, type ProjectionResult } from '@/lib/mount-index/vault-projection';
import { guardDocumentWrites } from '@/lib/mount-index/database-store';
import { ItemIdSharedError } from '@/lib/mount-index/item-refusals';
import type { ItemFamilyKind } from '@/lib/mount-index/item-tiers';

// ============================================================================
// Tier reads (`item-tiers.ts`, so a pool does not load the writer)
// ============================================================================

export {
  readTiers,
  shadowLayers,
  type ItemFamilyKind,
  type TierReads,
  type TierSpec,
  type UnreadMount,
} from '@/lib/mount-index/item-tiers';

// ============================================================================
// Shared rules (client-safe; `item-rules.ts`)
// ============================================================================

export { archivedPatch, foldItemName, nextCopyTitle } from '@/lib/mount-index/item-rules';

// ============================================================================
// The folder store
// ============================================================================

/** What every stored item carries. */
export interface StoredItem {
  id: string;
  folder?: string | null;
  archivedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

/** One parse of a family's folder. */
export interface ItemFolderScan<T> {
  /** Every record, archived included; the first file to claim an id wins it. */
  records: T[];
  /** Files that parse as records but lose to another claiming the same id, each with that id. Never swept, and while there is one the item is neither deleted nor moved. */
  duplicatePaths: Map<string, string>;
  /** The files that became `records`: the only ones a projection may sweep. */
  ownedPaths: Set<string>;
  /** Each record's file, by id: a projection keeps a record at its current name. */
  pathById: Map<string, string>;
}

/** One record's change in a batch: fields to set, and stored keys to remove. */
export interface ItemPatch<T> {
  id: string;
  patch: Partial<T>;
  remove?: readonly string[];
}

/** Fixed patches, or a plan run on the folder's records inside its write chain, for a change that depends on what they say. */
export type ItemPatchSource<T> = readonly ItemPatch<T>[] | ((records: readonly T[]) => readonly ItemPatch<T>[]);

/**
 * A check run inside the folder's write chain against the records as they
 * are now, before anything is written; it throws to refuse. What makes a
 * read-then-write rule (a free name) hold under concurrent writers.
 */
export type ItemWriteGuard<T> = (records: readonly T[]) => void;

/** What a delete is given beside the ids. */
export interface ItemDeleteOptions<T> {
  /** Run inside the folder's write chain before anything goes; it throws to refuse. */
  guard?: ItemWriteGuard<T>;
}

/** The same, with the changes the items that stay need for it (a kit drops the member that went). */
export interface ItemDeleteWithFollowOn<T> extends ItemDeleteOptions<T> {
  followOn?: (remaining: T[]) => ItemPatch<T>[];
}

/** The four folder errors a family's routes map to statuses. */
export interface ItemFolderErrorFactory {
  path(message: string): Error;
  notFound(folder: string): Error;
  conflict(folder: string, message?: string): Error;
  notInLocation(ids: string[]): Error;
}

/** How a family binds the store. */
export interface ItemFolderStoreConfig<T extends StoredItem> {
  kind: ItemFamilyKind;
  rules: ItemFolderRules;
  /** The item files' extension. */
  ext: '.md' | '.json';
  /** The noun log lines use, singular and plural, and the id key on them. */
  noun: { one: string; many: string; idKey: string };
  /** The file a record lands in, and what it says. */
  fileNameFor(record: T): string;
  serialize(record: T): string;
  /** Parse the folder. */
  scan(mountPointId: string): Promise<ItemFolderScan<T>>;
  /** For the folder tree: which documents are this family's, and which carry their own id. */
  isItemDocument(doc: { relativePath: string; content?: string | null }): boolean;
  hasStableId(content: string | null | undefined): boolean;
  errors: ItemFolderErrorFactory;
  /** Wrap every write (the Inventory marks its writes as already title-linted). */
  wrapWrite?<R>(fn: () => Promise<R>): Promise<R>;
}

/** One record of a batch create, with the check that may refuse it. */
export interface ItemCreate<T extends StoredItem> {
  record: T;
  guard?: ItemWriteGuard<T>;
}

/** What a batch create landed, and what its guards refused. */
export interface ItemCreateManyResult<T extends StoredItem> {
  created: T[];
  refused: Array<{ index: number; error: unknown }>;
}

/** What a family's `vault-writes.ts` re-exports under its own names. */
export interface ItemFolderStore<T extends StoredItem> {
  /** The family's folder in a character's vault, or Quilltap General for null. Throws for an archived character. */
  resolveMount(characterId: string | null | undefined): Promise<VaultFolderMount | null>;
  /** Every record in the folder, archived included. */
  read(mount: VaultFolderMount): Promise<T[]>;
  /** Re-project the folder from an authoritative list (sweeping only the files the scan owns). */
  project(
    mount: VaultFolderMount,
    records: readonly T[],
    scan?: ItemFolderScan<T>,
    opts?: { checkOnly?: boolean; removeFirst?: ReadonlySet<string> },
  ): Promise<ProjectionResult>;
  /** Refuse now what an update of these records would be refused for; write nothing. */
  guardRewrites(mount: VaultFolderMount, ids: readonly string[]): Promise<void>;
  create(mount: VaultFolderMount, record: T, opts?: { guard?: ItemWriteGuard<T> }): Promise<T>;
  /**
   * Create several records with one read and one projection. Each record's
   * `guard` runs inside the write chain against the folder as it stands with
   * the records accepted before it; a guard that throws refuses that record
   * alone (its error is returned beside its index) and the rest still land.
   */
  createMany(mount: VaultFolderMount, items: readonly ItemCreate<T>[]): Promise<ItemCreateManyResult<T>>;
  /**
   * Patch several records with one read and one projection; the updated
   * records in patch order. A missing id is skipped, or with `requireAll`
   * refuses the batch before anything is written.
   */
  updateMany(
    mount: VaultFolderMount,
    patches: ItemPatchSource<T>,
    opts?: { requireAll?: boolean; guard?: ItemWriteGuard<T> },
  ): Promise<T[]>;
  /**
   * Delete records: their files first, then the survivors with any `followOn`
   * patches, in one projection. Returns the ids actually deleted. Throws, with the
   * survivors as they were, when a file could not be removed. Refused
   * while another file carries the id of one ({@link filesOfItems}). A survivor that could
   * not be saved once the files had gone is logged: the records are deleted.
   */
  delete(mount: VaultFolderMount, ids: readonly string[], opts?: ItemDeleteWithFollowOn<T>): Promise<string[]>;
  /** Refuse now what that delete would be refused for; write nothing. */
  guardDelete(mount: VaultFolderMount, ids: readonly string[], followOn?: (remaining: T[]) => ItemPatch<T>[]): Promise<void>;
  listFolders(mount: VaultFolderMount): Promise<ItemFolder[]>;
  listFolderPaths(mount: VaultFolderMount): Promise<string[]>;
  createFolder(mount: VaultFolderMount, folder: string): Promise<ItemFolder>;
  renameFolder(mount: VaultFolderMount, folder: string, newName: string): Promise<ItemFolder>;
  deleteFolder(
    mount: VaultFolderMount,
    folder: string,
  ): Promise<{ movedItems: number; movedFolders: number; parent: string }>;
}

/**
 * The files a delete of these items removes: each item's own. Refuses with an
 * {@link ItemIdSharedError} when another file in the store carries one of the ids:
 * a delete removes only what the person named, and with the item's own file gone
 * the other would be read as the item. Asked before the first change, by a delete
 * and by whoever asks what one would be refused for.
 */
export function filesOfItems(pathById: ReadonlyMap<string, string>, copies: ReadonlyMap<string, string>, ids: readonly string[]): Set<string> {
  const wanted = new Set(ids);
  const others = Array.from(copies).filter(([, id]) => wanted.has(id));
  if (others.length > 0) {
    const shared = Array.from(new Set(others.map(([, id]) => id)));
    const own = shared.flatMap((id) => pathById.get(id) ?? []);
    logger.info('[ItemStore] Refused to remove an item whose id another file carries', { ids: shared, own, others: others.map(([path]) => path) });
    throw new ItemIdSharedError(shared, own, others.map(([path]) => path));
  }
  return new Set(ids.flatMap((id) => pathById.get(id) ?? []));
}

/** The files the named items are in, each as one whose text is to change. */
export function itemFilesOf(pathById: ReadonlyMap<string, string>, ids: readonly string[]): Array<{ relativePath: string }> {
  return ids.flatMap((id) => pathById.get(id) ?? []).map((relativePath) => ({ relativePath }));
}

/**
 * Bind the folder store for a family. Each mutation reads the folder's
 * records, applies the change in memory and re-projects the whole folder
 * through `projectArrayIntoVaultFolder` (recursive, reserved segments
 * excluded, sweeping only the files the scan parsed into records),
 * serialised per folder; each write parses the folder once. The folder
 * operations are the shared `item-folder-ops.ts` ones over this family's tree.
 */
export function createItemFolderStore<T extends StoredItem>(config: ItemFolderStoreConfig<T>): ItemFolderStore<T> {
  const { kind, rules, noun } = config;
  const wrap = <R>(fn: () => Promise<R>): Promise<R> => (config.wrapWrite ? config.wrapWrite(fn) : fn());
  const serialized = <R>(mountPointId: string, fn: () => Promise<R>): Promise<R> =>
    runSerialized(chainKey(rules, mountPointId), () => wrap(fn));

  /** The folder a record is written to: already safe, or normalised (or the root). */
  const safeFolder = (folder: string | null | undefined): string => {
    if (!folder) return '';
    if (isSafeItemFolderPath(rules, folder)) return folder;
    const normalised = normalizeItemFolderPathOrRoot(rules, folder);
    logger.debug('[ItemStore] Write normalised an incoming folder', { kind, folder, normalised, context: kind });
    return normalised;
  };

  const project: ItemFolderStore<T>['project'] = async (mount, records, scanned, opts = {}) => {
    const { records: read, duplicatePaths, ownedPaths, pathById } = scanned ?? (await config.scan(mount.mountPointId));
    if (duplicatePaths.size > 0) {
      logger.debug('[ItemStore] Projection leaving duplicate-id files alone', {
        kind,
        mountPointId: mount.mountPointId,
        paths: Array.from(duplicatePaths.keys()),
        context: kind,
      });
    }
    return projectArrayIntoVaultFolder(
      mount.mountPointId,
      rules.root,
      records,
      (record) => ({ fileName: config.fileNameFor(record), content: config.serialize(record) }),
      mount.characterId ?? mount.mountPointId,
      {
        recursive: { excludeSubfolders: rules.reserved },
        ownsFile: (doc) => ownedPaths.has(doc.relativePath),
        // Two records whose names collide keep their own files.
        currentPathOf: (record) => pathById.get(record.id),
        ext: config.ext,
        // What a delete leaves is not what it was for, a kit that drops the item among it.
        asRead: new Set(opts.removeFirst ? records : read),
        checkOnly: opts.checkOnly,
        removing: opts.removeFirst,
        removeFirst: opts.removeFirst !== undefined,
      },
    );
  };

  /**
   * Apply patches in memory: identity and `createdAt` are the record's own,
   * `updatedAt` is now, `remove` drops stored keys.
   */
  const applyPatches = (records: readonly T[], patches: readonly ItemPatch<T>[]) => {
    const indexById = new Map(records.map((record, idx) => [record.id, idx]));
    const next = records.slice();
    const now = new Date().toISOString();
    const updatedIds: string[] = [];
    for (const { id, patch, remove } of patches) {
      const idx = indexById.get(id);
      if (idx === undefined) continue;
      const before = next[idx];
      const merged: Record<string, unknown> = {
        ...before,
        ...patch,
        ...(patch.folder !== undefined && { folder: safeFolder(patch.folder) }),
        id: before.id,
        createdAt: before.createdAt,
        updatedAt: now,
      };
      for (const key of remove ?? []) delete merged[key];
      next[idx] = merged as unknown as T;
      updatedIds.push(id);
    }
    return { next, updatedIds, indexById };
  };

  /** The records a delete leaves, as it writes them. */
  const afterDelete = (records: readonly T[], doomed: ReadonlySet<string>, followOn: (remaining: T[]) => ItemPatch<T>[]) => {
    const survivors = records.filter((record) => !doomed.has(record.id));
    const patches = followOn(survivors);
    return { remaining: patches.length > 0 ? applyPatches(survivors, patches).next : survivors, patches };
  };

  const updateManyUnserialized = async (
    mount: VaultFolderMount,
    source: ItemPatchSource<T>,
    opts: { requireAll?: boolean; guard?: ItemWriteGuard<T> } = {},
    scanned?: ItemFolderScan<T>,
  ): Promise<T[]> => {
    const scan = scanned ?? (await config.scan(mount.mountPointId));
    opts.guard?.(scan.records);
    const patches = typeof source === 'function' ? source(scan.records) : source;
    if (opts.requireAll) {
      const present = new Set(scan.records.map((record) => record.id));
      const missing = patches.map((p) => p.id).filter((id) => !present.has(id));
      if (missing.length > 0) throw config.errors.notInLocation(Array.from(new Set(missing)));
    }
    const { next, updatedIds, indexById } = applyPatches(scan.records, patches);
    if (updatedIds.length === 0) return [];
    await project(mount, next, scan);
    logger.debug(`[ItemStore] ${noun.many} updated in folder`, {
      kind,
      scope: mount.scope,
      mountPointId: mount.mountPointId,
      [`${noun.idKey}s`]: updatedIds,
      count: updatedIds.length,
      op: 'update',
      context: kind,
    });
    return updatedIds.map((id) => next[indexById.get(id) as number]);
  };

  // The scan behind each record list the folder operations read, keyed by
  // that exact array: a folder operation reads, then reprojects or refiles
  // from what it read on the same chain, so the write reuses the scan instead
  // of parsing the folder again. Anything else reads afresh.
  const treeScans = new WeakMap<readonly T[], ItemFolderScan<T>>();
  const tree: ItemFolderTree<T> = {
    rules,
    ext: config.ext,
    context: kind,
    isItemDocument: config.isItemDocument,
    hasStableId: config.hasStableId,
    read: async (mount) => {
      const scan = await config.scan(mount.mountPointId);
      treeScans.set(scan.records, scan);
      return scan.records;
    },
    reproject: async (mount, records) => {
      await project(mount, records, treeScans.get(records));
    },
    refile: (mount, patches, current) =>
      updateManyUnserialized(
        mount,
        patches.map(({ id, folder }) => ({ id, patch: { folder } as Partial<T> })),
        {},
        treeScans.get(current),
      ),
    errors: {
      path: (message) => config.errors.path(message),
      notFound: (folder) => config.errors.notFound(folder),
      conflict: (folder, message) => config.errors.conflict(folder, message),
    },
  };

  return {
    resolveMount: (characterId) => resolveVaultFolderMount(characterId),
    read: async (mount) => (await config.scan(mount.mountPointId)).records,
    project,
    guardRewrites: async (mount, ids) => {
      const scan = await config.scan(mount.mountPointId);
      await guardDocumentWrites(mount.mountPointId, itemFilesOf(scan.pathById, ids), 'itemStore.rewrite');
      // An update writes the whole folder again, and a file edited by hand is
      // then written in Quilltap's own form.
      await project(mount, scan.records, scan, { checkOnly: true });
    },
    create: (mount, record, opts = {}) =>
      serialized(mount.mountPointId, async () => {
        const scan = await config.scan(mount.mountPointId);
        opts.guard?.(scan.records);
        const stored = { ...record, folder: safeFolder(record.folder) } as T;
        await project(mount, [...scan.records, stored], scan);
        logger.debug(`[ItemStore] ${noun.one} created in folder`, {
          kind,
          scope: mount.scope,
          mountPointId: mount.mountPointId,
          [noun.idKey]: stored.id,
          folder: stored.folder,
          op: 'create',
          context: kind,
        });
        return stored;
      }),
    createMany: (mount, items) =>
      items.length === 0
        ? Promise.resolve({ created: [], refused: [] })
        : serialized(mount.mountPointId, async () => {
            const scan = await config.scan(mount.mountPointId);
            const next = scan.records.slice();
            const created: T[] = [];
            const refused: ItemCreateManyResult<T>['refused'] = [];
            items.forEach(({ record, guard }, index) => {
              try {
                guard?.(next);
              } catch (error) {
                refused.push({ index, error });
                return;
              }
              const stored = { ...record, folder: safeFolder(record.folder) } as T;
              next.push(stored);
              created.push(stored);
            });
            if (created.length > 0) await project(mount, next, scan);
            logger.debug(`[ItemStore] ${noun.many} created in folder`, {
              kind,
              scope: mount.scope,
              mountPointId: mount.mountPointId,
              count: created.length,
              refused: refused.length,
              op: 'create-many',
              context: kind,
            });
            return { created, refused };
          }),
    updateMany: (mount, patches, opts = {}) =>
      typeof patches !== 'function' && patches.length === 0
        ? Promise.resolve([])
        : serialized(mount.mountPointId, () => updateManyUnserialized(mount, patches, opts)),
    delete: (mount, ids, { followOn = () => [], guard } = {}) =>
      serialized(mount.mountPointId, async () => {
        const doomed = new Set(ids);
        const scan = await config.scan(mount.mountPointId);
        guard?.(scan.records);
        const deleted = scan.records.filter((record) => doomed.has(record.id)).map((record) => record.id);
        if (deleted.length === 0) return [];
        const { remaining, patches } = afterDelete(scan.records, doomed, followOn);
        const files = filesOfItems(scan.pathById, scan.duplicatePaths, deleted);
        const { notRemoved, notSaved } = await project(mount, remaining, scan, { removeFirst: files });
        assertFilesRemoved(notRemoved, files);
        if (notSaved) {
          logger.error(`[ItemStore] ${noun.many} deleted, but what is left in the folder could not be saved after it`, {
            kind,
            mountPointId: mount.mountPointId,
            [`${noun.idKey}s`]: deleted,
            followOn: patches.map(({ id }) => id),
            error: getErrorMessage(notSaved),
            context: kind,
          });
        }
        logger.debug(`[ItemStore] ${noun.many} deleted from folder`, {
          kind,
          scope: mount.scope,
          mountPointId: mount.mountPointId,
          [`${noun.idKey}s`]: deleted,
          followOnPatches: patches.length,
          op: 'delete',
          context: kind,
        });
        return deleted;
      }),
    guardDelete: async (mount, ids, followOn = () => []) => {
      const scan = await config.scan(mount.mountPointId);
      filesOfItems(scan.pathById, scan.duplicatePaths, ids);
      const { remaining } = afterDelete(scan.records, new Set(ids), followOn);
      await project(mount, remaining, scan, { checkOnly: true });
    },
    listFolders: (mount) => listFoldersIn(tree, mount),
    listFolderPaths: (mount) => listFolderPathsIn(tree, mount),
    createFolder: (mount, folder) => wrap(() => createFolderIn(tree, mount, folder)),
    renameFolder: (mount, folder, newName) => wrap(() => renameFolderIn(tree, mount, folder, newName)),
    deleteFolder: (mount, folder) => wrap(() => deleteFolderIn(tree, mount, folder)),
  };
}

// ============================================================================
// The location write wrapper
// ============================================================================

/** Identity and timestamps are the writer's, never a patch's. */
export function cleanPatch<T extends Partial<StoredItem>>(patch: T): T {
  const rest = { ...patch };
  delete rest.id;
  delete rest.createdAt;
  delete rest.updatedAt;
  return rest;
}

/** What a location builds its writes from. */
export interface LocationWriter<M extends VaultFolderMount> {
  /** The mount to write to now: a character's is re-resolved, so the tombstone check sees them as they are. */
  writableMount(): Promise<M>;
  /**
   * Run a write against the current writable mount, then publish the
   * family's realtime topic — only when something landed (`landed`, default
   * always; a batch or delete that matched nothing changed nothing).
   */
  write<R>(fn: (target: M) => Promise<R>, landed?: (result: R) => boolean): Promise<R>;
  /** The `landed` test for a write that returns what it changed. */
  nonEmpty(result: readonly unknown[]): boolean;
}

/** The write half every family's location shares. */
export function locationWriter<M extends VaultFolderMount>(
  kind: ItemFamilyKind,
  mount: M,
  resolveMount: (characterId: string | null) => Promise<M | null>,
): LocationWriter<M> {
  const writableMount = async (): Promise<M> => {
    if (mount.scope !== 'character') return mount;
    const current = await resolveMount(mount.characterId);
    if (!current) throw new Error(`Character ${mount.characterId} has no linked vault`);
    return current;
  };
  return {
    writableMount,
    async write(fn, landed = () => true) {
      const result = await fn(await writableMount());
      if (landed(result)) publishRealtime(kind);
      return result;
    },
    nonEmpty: (result) => result.length > 0,
  };
}
