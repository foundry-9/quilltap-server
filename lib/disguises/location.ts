/**
 * Disguise Location — the one answer to "where does this disguise live, and
 * how do I read and write there".
 *
 * A location is one shelf's `Disguises/` folder: a character's vault, Quilltap
 * General, a project's official store or a group's official store. The
 * Atlas's surface: records, the record operations, the folder operations and
 * the tombstone-checked writable mount.
 *
 * Every write that lands publishes the `disguises` realtime topic; a read
 * never does. `ensure: true` provisions a missing project/group store and its
 * `Disguises/` folder, for callers about to write. An archived character's
 * location still reads, but every write through it throws
 * `CharacterArchivedError`.
 *
 * {@link lookupDisguiseRef} answers the other question — "which disguise is
 * the file at `{ mountPointId, path }`" — for a wearing that records the file
 * it took, as a chat records its scenario.
 *
 * Server-only.
 *
 * @module lib/disguises/location
 */

import { createHash } from 'crypto';
import { logger } from '@/lib/logger';
import {
  createDisguiseFolderInMount,
  createDisguiseInMount,
  deleteDisguiseFolderInMount,
  deleteDisguisesInMount,
  listDisguiseFolderPathsInMount,
  listDisguiseFoldersInMount,
  readMountDisguises,
  renameDisguiseFolderInMount,
  resolveDisguiseMount,
  guardDisguiseDeleteInMount,
  guardDisguiseRewritesInMount,
  updateDisguisesManyInMount,
  type DisguiseMount,
  type DisguiseRecordPatch,
  type DisguiseWriteGuard,
} from '@/lib/disguises/vault-writes';
import { parseDisguiseFile } from '@/lib/disguises/vault-readers';
import { classifyMountOrThrow, resolveOwnerStore } from '@/lib/mount-index/reach';
import { cleanPatch, locationWriter, type ItemDeleteOptions } from '@/lib/mount-index/item-store';
import { getRepositories, type RepositoryContainer } from '@/lib/repositories/factory';
import {
  DISGUISES_FOLDER,
  type DisguiseOrigin,
  type DisguiseRecord,
  type DisguiseRef,
  type DisguiseScope,
} from '@/lib/schemas/disguise.types';
import { isDisguiseDocumentPath, resolveDisguiseFolder, type DisguiseFolder } from '@/lib/disguises/folders';
import type { ItemFolderLocation } from '@/lib/mount-index/item-folder-location';
import { guardStoreWriteById } from '@/lib/mount-index/store-write-guard';

export { DisguiseScopeSchema, type DisguiseScope } from '@/lib/schemas/disguise.types';
export { locationKey } from '@/lib/mount-index/item-folder-location';
export type { DisguiseWriteGuard } from '@/lib/disguises/vault-writes';

/** What Quilltap General's disguises are tagged with. */
export const GENERAL_DISGUISE_ORIGIN: DisguiseOrigin = { scope: 'general', id: null, name: 'Quilltap General' };

/** One shelf's `Disguises/` folder. */
export interface DisguiseLocation extends ItemFolderLocation {
  scope: DisguiseScope;
  /** What a collection read tags this shelf's disguises with. */
  origin: DisguiseOrigin;
  /** Every record in the folder; archived ones only when asked. */
  readDisguises(includeArchived?: boolean): Promise<DisguiseRecord[]>;
  /** One record from the folder (archived included), or null. */
  findDisguise(id: string): Promise<DisguiseRecord | null>;
  /** `guard` runs inside the folder's write chain against the current records; it throws to refuse. */
  create(record: DisguiseRecord, opts?: { guard?: DisguiseWriteGuard }): Promise<DisguiseRecord>;
  update(id: string, patch: Partial<DisguiseRecord>, opts?: { guard?: DisguiseWriteGuard }): Promise<DisguiseRecord | null>;
  updateMany(
    patches: DisguiseRecordPatch[],
    opts?: { requireAll?: boolean; guard?: DisguiseWriteGuard },
  ): Promise<DisguiseRecord[]>;
  delete(ids: readonly string[], opts?: ItemDeleteOptions<DisguiseRecord>): Promise<string[]>;
  listFolders(): Promise<DisguiseFolder[]>;
}

/** Build a location over a folder. A character's mount is re-resolved at write time for the tombstone check. */
function disguiseLocationForMount(mount: DisguiseMount, id: string | null, origin: DisguiseOrigin): DisguiseLocation {
  const { writableMount, write, nonEmpty } = locationWriter('disguises', mount, resolveDisguiseMount);

  const updateMany: DisguiseLocation['updateMany'] = (patches, opts) =>
    write(
      (target) => updateDisguisesManyInMount(target, patches.map((p) => ({ ...p, patch: cleanPatch(p.patch) })), opts),
      nonEmpty,
    );

  return {
    scope: mount.scope,
    id,
    mountPointId: mount.mountPointId,
    characterId: mount.characterId,
    origin,
    async readDisguises(includeArchived = false) {
      const records = await readMountDisguises(mount);
      return includeArchived ? records : records.filter((record) => !record.archivedAt);
    },
    async findDisguise(disguiseId) {
      return (await readMountDisguises(mount)).find((record) => record.id === disguiseId) ?? null;
    },
    create: (record, opts) => write((target) => createDisguiseInMount(target, record, opts)),
    async update(disguiseId, patch, opts) {
      const [updated] = await updateMany([{ id: disguiseId, patch }], opts);
      return updated ?? null;
    },
    updateMany,
    delete: (ids, opts) => write((target) => deleteDisguisesInMount(target, ids, opts), nonEmpty),
    listFolders: () => listDisguiseFoldersInMount(mount),
    async resolveFolder(requested) {
      if (!requested || !requested.trim()) return '';
      return resolveDisguiseFolder(await listDisguiseFolderPathsInMount(mount), requested);
    },
    createFolder: (path) => write((target) => createDisguiseFolderInMount(target, path)),
    renameFolder: (path, newName) => write((target) => renameDisguiseFolderInMount(target, path, newName)),
    deleteFolder: (path) => write((target) => deleteDisguiseFolderInMount(target, path)),
    async writableMountPointId(rewriting = []) {
      const target = await writableMount();
      const { mountPointId } = target;
      await guardStoreWriteById(mountPointId, 'write', { door: 'disguises location' });
      if (rewriting.length > 0) await guardDisguiseRewritesInMount(target, rewriting);
      return mountPointId;
    },
    async assertDeletable(ids) {
      const target = await writableMount();
      await guardStoreWriteById(target.mountPointId, 'write', { door: 'disguises location' });
      await guardDisguiseDeleteInMount(target, ids);
    },
  };
}

export interface ResolveDisguiseLocationOptions {
  /** Provision a missing project/group store and its folder. For writers. */
  ensure?: boolean;
}

/**
 * Resolve `{ scope, id }` to a location, or null when the owner is missing
 * (or, for a character, not `userId`'s), when a non-General scope arrives
 * without an id, or when the store does not exist and `ensure` is off.
 */
export async function resolveDisguiseLocation(
  scope: DisguiseScope,
  id: string | null | undefined,
  repos: RepositoryContainer,
  opts: ResolveDisguiseLocationOptions = {},
): Promise<DisguiseLocation | null> {
  const ensure = opts.ensure === true;
  const store = await resolveOwnerStore(scope, id ?? null, repos, {
    ensure: ensure ? { folder: DISGUISES_FOLDER, onFolderFailure: 'swallow' } : undefined,
    archived: 'allow',
    context: 'disguises',
  });
  let location: DisguiseLocation | null = null;
  if (store?.scope === 'general') {
    location = disguiseLocationForMount(
      { mountPointId: store.mountPointId, scope: 'general', characterId: null },
      null,
      GENERAL_DISGUISE_ORIGIN,
    );
  } else if (store) {
    const ownerId = store.owner.id as string;
    location = disguiseLocationForMount(
      { mountPointId: store.mountPointId, scope: store.scope, characterId: store.scope === 'character' ? ownerId : null },
      ownerId,
      { scope: store.scope, id: ownerId, name: store.owner.name },
    );
  }
  logger.debug('[DisguiseLocation] Resolved disguise location', {
    scope,
    id: id ?? null,
    ensure,
    found: location !== null,
    mountPointId: location?.mountPointId ?? null,
    op: 'resolve',
    context: 'disguises',
  });
  return location;
}

// ============================================================================
// A reference to a file
// ============================================================================

/** Hex SHA-256 of a disguise file's text, as read: the `bodySha256` of a wearing's source. */
function hashDisguiseFile(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

/** The outcome of looking a ref up, for callers that must tell a refusal from a miss. */
export type DisguiseRefLookup =
  | {
      status: 'ok';
      record: DisguiseRecord;
      /** The shelf, when the mount is an owner's official store (General, a vault, a project's or a group's); null for a linked store. */
      origin: DisguiseOrigin | null;
      /** The shelf's location, for writes; null for a linked store. */
      location: DisguiseLocation | null;
      mountPointId: string;
      /** The file's path as the store holds it. */
      path: string;
      /** Hex SHA-256 of the file's text as read. */
      bodySha256: string;
    }
  | { status: 'missing'; mountPointId: string; path: string }
  | { status: 'refused'; reason: string };

/**
 * Look a disguise file up by `{ mountPointId, path }`. `refused` when the
 * path is not a disguise path (checked before any store read); `missing` when
 * there is no such file or it no longer parses as a disguise. The file is read
 * directly from its store, so a disguise on a linked store (reached through a
 * project or a group) resolves too, with no shelf to write through. Whether the
 * file is inside a particular wearer's reach is the caller's question
 * (`loadDisguisePool`). A read: nothing is provisioned, nothing published.
 */
export async function lookupDisguiseRef(
  ref: DisguiseRef,
  repos: RepositoryContainer = getRepositories(),
  userId?: string,
): Promise<DisguiseRefLookup> {
  const path = ref.path.replace(/\\/g, '/').replace(/^\/+/, '');
  if (path.split('/').some((segment) => segment === '..' || segment === '.') || !isDisguiseDocumentPath(path)) {
    logger.info('[DisguiseLocation] Refused disguise ref: not a disguise path', {
      mountPointId: ref.mountPointId,
      path: ref.path,
      context: 'disguises',
    });
    return { status: 'refused', reason: 'That path does not hold a disguise' };
  }

  const doc = await repos.docMountDocuments.findByMountPointAndPath(ref.mountPointId, path);
  const record = doc
    ? parseDisguiseFile({
        relativePath: doc.relativePath,
        content: doc.content,
        mountPointId: ref.mountPointId,
        createdAt: doc.createdAt,
        updatedAt: doc.updatedAt,
      })
    : null;
  if (!doc || !record) {
    logger.debug('[DisguiseLocation] Disguise ref points at no disguise', {
      mountPointId: ref.mountPointId,
      path,
      fileFound: !!doc,
      context: 'disguises',
    });
    return { status: 'missing', mountPointId: ref.mountPointId, path };
  }

  let origin: DisguiseOrigin | null = null;
  let location: DisguiseLocation | null = null;
  const owner = await classifyMountOrThrow(ref.mountPointId);
  if (owner) {
    origin = owner.scope === 'general' ? GENERAL_DISGUISE_ORIGIN : { scope: owner.scope, id: owner.ownerId, name: owner.ownerName };
    location = userId ? await resolveDisguiseLocation(owner.scope, owner.ownerId, repos) : null;
  }
  logger.debug('[DisguiseLocation] Looked up disguise ref', {
    mountPointId: ref.mountPointId,
    path: doc.relativePath,
    disguiseId: record.id,
    shelf: origin?.scope ?? 'linked',
    op: 'lookup',
    context: 'disguises',
  });
  return {
    status: 'ok',
    record,
    origin,
    location,
    mountPointId: ref.mountPointId,
    path: doc.relativePath,
    bodySha256: hashDisguiseFile(doc.content ?? ''),
  };
}
