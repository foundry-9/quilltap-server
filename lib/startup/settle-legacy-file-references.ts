/**
 * Boot step: finish re-addressing stored-file references to link ids
 * (refactor 4.17 file identity spec §5.4, Phase 4).
 *
 * The migration `retarget-file-references-to-links-v1` aliased every
 * `mount-blob:` `files` row and rewrote the main database's references. What
 * it could not reach safely is settled here, where the write doors exist,
 * following `rekey-project-roleplay-template-pointers.ts`. It waits for the
 * migration: until the migrations ledger records it, the step does nothing
 * (the migration is `resumable`, so a boot can pass with it deferred).
 *
 *   1. **Disk-keyed rows** (a `files/` storage key; not `ARCHIVE` bundles, not
 *      `BACKUP` archives; a stray only when a stored reference names it).
 *      Each one's bytes are filed into its project's store when the row names
 *      a project whose store takes uploads and its folder is a valid store
 *      path, else into Quilltap Uploads under `recovered/`. When the target
 *      store already holds the same bytes (by SHA-256, as given or as the
 *      store would transcode them), the row is aliased to that link and
 *      nothing is written. The link is recorded as the row's alias
 *      (`recorded`), and the row is pointed at the store's copy, as the
 *      stray-file tool does when it files a stray. The loose original is not
 *      deleted: a bitmap is stored transcoded, so the original may be the
 *      only lossless copy; the next boot's reconciliation lists it as a stray.
 *      A row whose bytes are gone is left; it names nothing.
 *   2. **Main-database references**, rewritten again through every live alias
 *      (`rewriteMainDbReferences`): this picks up the rows step 1 filed, and
 *      any reference a concurrent writer put back.
 *   3. **Store-held references**: a project's `storyBackgroundImageId` and
 *      `staticBackgroundImageId` (its store's `properties.json`) through
 *      `repos.projects.update`, and `imageFileId` on Wardrobe, Inventory, Atlas
 *      and Disguises items through each family's `vault-writes.ts` door — the
 *      Wardrobe's plan form, the others' `updateMany` with a guard — so every
 *      change is decided inside the folder's write chain against the item as
 *      it is then. An archived character's vault is a tombstone and is never
 *      written; a folder-backed store is not read. Both are counted.
 *
 * **What holds the step open.** Only a failure a retry could cure: a write
 * that throws (a store being converted, Uploads not provisioned), a read that
 * failed, an item that changed after it was read, a project whose store could
 * not be read. A row whose bytes are gone, a malformed alias, a refused
 * project store or folder are settled as they are. When a full pass ends with
 * no such failure it records `fileReferenceRetarget: "done"` in
 * `instance_settings`, and later boots return at once. Everything it does is
 * idempotent: a filed row is no longer disk-keyed, one cut off between its
 * alias and its repoint is repointed from the alias, bytes already in the
 * target store are aliased rather than written again, and a value that is
 * already a link id is left. Parent only.
 *
 * @module startup/settle-legacy-file-references
 */

import { createHash } from 'crypto';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories, type RepositoryContainer } from '@/lib/repositories/factory';
import { getErrorMessage } from '@/lib/error-utils';
import { isFileReferenceRetargetDone, markFileReferenceRetargetDone } from '@/lib/instance-settings';
import { requireMainDb } from '@/lib/database/repositories/main-db';
import { buildMountBlobStorageKey, isMountBlobStorageKey } from '@/lib/file-storage/mount-blob-key';
import { FileContentMissingError } from '@/lib/file-storage/errors';
import { likelyLinkOf } from '@/lib/file-storage/legacy-row-link';
import { addLinkMetaForFileRow } from '@/lib/files/row-link-meta';
import { isPhotosRelativePath } from '@/lib/photos/photos-paths';
import {
  buildReferenceRetargeter,
  collectReferencedIds,
  rewriteMainDbReferences,
  type HolderRewriteResult,
  type ReferenceRetargeter,
} from '@/lib/files/retarget-references';
import { classifyMount } from '@/lib/mount-index/reach';
import { getRawMountIndexDatabase, isMountIndexDegraded } from '@/lib/database/backends/sqlite/mount-index-client';
import {
  contentOfBlob,
  planLegacyRowAliases,
  readAliases,
  readLinkIndex,
  readMountBlobFileRows,
} from '@/lib/files/legacy-row-aliases';
import { normaliseRelativePath } from '@/lib/mount-index/path-utils';
import type { VaultFolderMount } from '@/lib/mount-index/item-folder-ops';
import type { FileEntry } from '@/lib/schemas/file.types';
import type { DocMountFileLinkWithContent } from '@/lib/schemas/mount-index.types';
import { isMigrationRecordedIn } from '@/migrations/lib/ledger-read';

const logger = createServiceLogger('Startup:SettleLegacyFileReferences');

/** The migration this step finishes; it waits for its ledger row. */
export const RETARGET_MIGRATION_ID = 'retarget-file-references-to-links-v1';

/** What a pass did. `done` is true when it recorded the step as finished. */
export interface SettleLegacyFileReferencesResult {
  /** The step had already finished on an earlier boot; nothing was read. */
  alreadyDone: boolean;
  /** The migration is not in the ledger yet; nothing was read. */
  waitingForMigration: boolean;
  /** Disk-keyed rows whose bytes were written into a store, aliased and repointed. */
  filed: number;
  /** Disk-keyed rows aliased to bytes the target store already held (nothing written). */
  foundInStore: number;
  /** Disk-keyed rows a pass was cut off from repointing after their alias; repointed now. */
  repointed: number;
  /** Disk-keyed rows whose bytes are gone: left, no alias. Not a failure. */
  noBytes: number;
  /** Rows filed into Uploads because their project's store or folder refused them. */
  projectFallbacks: number;
  /** Strays nothing references: left for the Files page's stray tool. */
  straysLeft: number;
  holders: HolderRewriteResult[];
  projectsUpdated: number;
  itemsUpdated: number;
  /** Archived characters' vaults left alone (tombstones). */
  archivedVaultsSkipped: number;
  /** Folder-backed stores whose item folders were not read. */
  folderStoresSkipped: number;
  /** Failures a retry could cure; any leaves the step to run again. */
  errors: number;
  done: boolean;
}

function emptyResult(): SettleLegacyFileReferencesResult {
  return {
    alreadyDone: false, waitingForMigration: false, filed: 0, foundInStore: 0, repointed: 0, noBytes: 0,
    projectFallbacks: 0, straysLeft: 0, holders: [], projectsUpdated: 0, itemsUpdated: 0,
    archivedVaultsSkipped: 0, folderStoresSkipped: 0, errors: 0, done: false,
  };
}

/** A row whose bytes are on disk under `files/`, not in a store, and not a bundle or a backup. */
function isDiskKeyedRow(row: FileEntry): boolean {
  return !!row.storageKey
    && !isMountBlobStorageKey(row.storageKey)
    && row.category !== 'ARCHIVE'
    && row.category !== 'BACKUP';
}

// ============================================================================
// Item folders (read in step 1 for strays, written in step 3b)
// ============================================================================

/** The slice of an item a picture rewrite reads. */
interface PicturedItem {
  id: string;
  imageFileId?: string | null;
}

/** One item's picture change. */
interface PictureChange {
  id: string;
  from: string;
  to: string;
}

/** The changes a folder's items need. */
function pictureChanges(items: readonly PicturedItem[], retargeter: ReferenceRetargeter): PictureChange[] {
  const changes: PictureChange[] = [];
  for (const item of items) {
    const to = item.imageFileId ? retargeter.retarget(item.imageFileId) : null;
    if (item.imageFileId && to) changes.push({ id: item.id, from: item.imageFileId, to });
  }
  return changes;
}

/** Thrown inside a write chain when an item changed after it was read; the boot after retries it. */
class PictureChangedSinceReadError extends Error {
  constructor(ids: string[]) {
    super(`Item picture changed since it was read: ${ids.join(', ')}`);
    this.name = 'PictureChangedSinceReadError';
  }
}

/**
 * A write guard for the kernel families' `updateMany`: refuse the batch when
 * an item no longer holds the id it was read with.
 */
function unchangedSinceRead(changes: readonly PictureChange[]): (records: readonly PicturedItem[]) => void {
  return (records) => {
    const byId = new Map(records.map(record => [record.id, record]));
    const moved = changes.filter(change => byId.get(change.id)?.imageFileId !== change.from).map(c => c.id);
    if (moved.length > 0) throw new PictureChangedSinceReadError(moved);
  };
}

/** One item family's read and its picture write, through its own door. */
interface ItemFamilyPictures {
  family: 'wardrobe' | 'inventory' | 'atlas' | 'disguises';
  read(mount: VaultFolderMount): Promise<PicturedItem[]>;
  /** Rewrite the folder's pictures; returns how many items changed. */
  rewrite(mount: VaultFolderMount, retargeter: ReferenceRetargeter): Promise<number>;
}

/** The Wardrobe: a plan run against the folder's items inside its write chain. */
async function wardrobePictures(): Promise<ItemFamilyPictures> {
  const { readMountItems, updateManyInMount } = await import('@/lib/wardrobe/vault-writes');
  return {
    family: 'wardrobe',
    read: readMountItems,
    rewrite: async (mount, retargeter) =>
      (await updateManyInMount(mount, current =>
        pictureChanges(current, retargeter).map(change => ({ id: change.id, patch: { imageFileId: change.to } })),
      )).length,
  };
}

/** A kernel family (Inventory, Atlas, Disguises): read, then `updateMany` guarded by what was read. */
function kernelPictures<T extends PicturedItem>(
  family: ItemFamilyPictures['family'],
  read: (mount: VaultFolderMount) => Promise<T[]>,
  updateMany: (
    mount: VaultFolderMount,
    patches: ReadonlyArray<{ id: string; patch: Partial<T> }>,
    opts: { guard: (records: readonly T[]) => void },
  ) => Promise<T[]>,
): ItemFamilyPictures {
  return {
    family,
    read,
    rewrite: async (mount, retargeter) => {
      const changes = pictureChanges(await read(mount), retargeter);
      if (changes.length === 0) return 0;
      const patches = changes.map(change => ({ id: change.id, patch: { imageFileId: change.to } as Partial<T> }));
      return (await updateMany(mount, patches, { guard: unchangedSinceRead(changes) })).length;
    },
  };
}

async function itemFamilies(): Promise<ItemFamilyPictures[]> {
  const inventory = await import('@/lib/inventory/vault-writes');
  const atlas = await import('@/lib/atlas/vault-writes');
  const disguises = await import('@/lib/disguises/vault-writes');
  return [
    await wardrobePictures(),
    kernelPictures('inventory', inventory.readMountInventory, inventory.updateInventoryManyInMount),
    kernelPictures('atlas', atlas.readMountAtlas, atlas.updateAtlasManyInMount),
    kernelPictures('disguises', disguises.readMountDisguises, disguises.updateDisguisesManyInMount),
  ];
}

/**
 * Every database-backed store as an item-folder mount: a live character's
 * vault as `character`, an official project, group or General store as its
 * owner's scope, any other store as a shared (`project`) tier. An archived
 * character's vault (a tombstone) and a folder-backed store are left out and
 * counted. A store list that comes back empty while Quilltap General is
 * provisioned is a failed read, not "no stores".
 */
async function itemFolderMounts(
  repos: RepositoryContainer,
  result: SettleLegacyFileReferencesResult,
  only?: ReadonlySet<string>,
): Promise<VaultFolderMount[]> {
  const all = await repos.docMountPoints.findAll();
  const stores = only ? all.filter(store => only.has(store.id)) : all;
  if (all.length === 0) {
    const { getGeneralMountPointId } = await import('@/lib/instance-settings');
    if (await getGeneralMountPointId()) throw new Error('the document stores could not be listed');
  }
  const mounts: VaultFolderMount[] = [];
  for (const store of stores) {
    if (store.mountType !== 'database') {
      result.folderStoresSkipped++;
      continue;
    }
    const owner = await classifyMount(store.id, repos);
    if (owner?.scope === 'character') {
      if (owner.archived) {
        result.archivedVaultsSkipped++;
        logger.info('Left an archived character\'s vault alone; its item pictures keep their ids', {
          mountPointId: store.id,
          characterId: owner.ownerId,
        });
        continue;
      }
      mounts.push({ mountPointId: store.id, scope: 'character', characterId: owner.ownerId });
    } else {
      mounts.push({ mountPointId: store.id, scope: owner?.scope ?? 'project', characterId: null });
    }
  }
  logger.debug('Item folder stores', {
    stores: mounts.length,
    archivedVaultsSkipped: result.archivedVaultsSkipped,
    folderStoresSkipped: result.folderStoresSkipped,
  });
  return mounts;
}

// ============================================================================
// 1. Disk-keyed rows
// ============================================================================

/** Where a filed row's bytes now are: what its row records. */
interface StoredAt {
  storageKey: string;
  linkId: string;
  mimeType: string;
  size: number;
  sha256: string;
}

/** Where a row is filed. */
interface FilingTarget {
  mountPointId: string;
  /** The row's project when its store takes the file; null for Quilltap Uploads. */
  projectId: string | null;
  /** The folder in the project's store; null for Uploads (`recovered/`). */
  folderPath: string | null;
}

/**
 * Point a filed row at the store's copy of its bytes. A fact, not a guess:
 * Quilltap wrote (or found by hash) that link for this row. The type, size
 * and hash describe the bytes as stored, which a transcode may have changed.
 */
async function repointRow(repos: RepositoryContainer, row: FileEntry, at: StoredAt, projectId: string | null): Promise<void> {
  await repos.files.update(row.id, {
    storageKey: at.storageKey,
    mountLinkId: at.linkId,
    mimeType: at.mimeType,
    size: at.size,
    sha256: at.sha256,
    projectId,
  });
  logger.debug('Pointed a filed row at the store\'s copy of its bytes', { fileId: row.id, linkId: at.linkId, storageKey: at.storageKey });
}

/** Where a link keeps its bytes, read back from the store; null when they are not a blob. */
async function storedAtLink(repos: RepositoryContainer, link: Pick<DocMountFileLinkWithContent, 'id' | 'fileId' | 'mountPointId'>): Promise<StoredAt | null> {
  const blob = await repos.docMountBlobs.findByFileId(link.fileId);
  if (!blob) return null;
  return {
    storageKey: buildMountBlobStorageKey(link.mountPointId, blob.id),
    linkId: link.id,
    mimeType: blob.storedMimeType,
    size: blob.sizeBytes,
    sha256: blob.sha256,
  };
}

/** A folder path the project bridge would take, or null when it would be refused. */
function acceptedFolderPath(folderPath: string | null | undefined): string | null {
  try {
    normaliseRelativePath(folderPath ?? '', { allowRoot: true });
    return folderPath ?? '/';
  } catch {
    return null;
  }
}

/**
 * Where to file a row: its project's store when the row names a project that
 * exists, whose store takes uploads, and its folder is a valid store path;
 * otherwise Quilltap Uploads (`recovered/`). A refused project store or
 * folder is settled by the fallback, never retried; a lookup that throws, or
 * Uploads not provisioned, is a failure the next boot retries.
 */
async function filingTargetFor(
  row: FileEntry,
  projectIds: ReadonlySet<string>,
  result: SettleLegacyFileReferencesResult,
): Promise<FilingTarget> {
  if (row.projectId && projectIds.has(row.projectId)) {
    const { resolveProjectUploadTarget } = await import('@/lib/file-storage/project-store-bridge');
    const resolved = await resolveProjectUploadTarget(row.projectId);
    const folderPath = acceptedFolderPath(row.folderPath);
    if (resolved.ok && folderPath !== null) {
      return { mountPointId: resolved.target.mountPointId, projectId: row.projectId, folderPath };
    }
    result.projectFallbacks++;
    logger.info('A disk-keyed row\'s project store or folder refuses it; filing it into Quilltap Uploads', {
      fileId: row.id,
      projectId: row.projectId,
      reason: resolved.ok ? `folder path refused: ${row.folderPath}` : resolved.reason,
    });
  }
  const { getUserUploadsStore } = await import('@/lib/file-storage/user-uploads-bridge');
  const uploads = await getUserUploadsStore();
  if (!uploads) throw new Error('Quilltap Uploads has not been provisioned');
  return { mountPointId: uploads.mountPointId, projectId: null, folderPath: null };
}

/**
 * A link in the target store that already holds these bytes, by SHA-256: the
 * bytes as read, or as the store would transcode them (a bitmap becomes WebP,
 * so its hash changes). Never by name alone. Of several, one nobody's alias
 * names first, then one outside `photos/`, then the row's own file name and
 * the nearest creation time (`likelyLinkOf`).
 */
async function linkHoldingBytes(
  repos: RepositoryContainer,
  row: FileEntry,
  target: FilingTarget,
  content: Buffer,
  claimed: ReadonlySet<string>,
): Promise<DocMountFileLinkWithContent | null> {
  const hashes = new Set([createHash('sha256').update(content).digest('hex')]);
  try {
    const { transcodeBlobForStore } = await import('@/lib/mount-index/normalize-blob-image');
    const stored = await transcodeBlobForStore({
      mountPointId: target.mountPointId,
      relativePath: `recovered/${row.originalFilename}`,
      data: content,
      mimeType: row.mimeType,
    });
    hashes.add(stored.sha256);
  } catch (error) {
    logger.debug('Could not work out the stored form of a row\'s bytes; matching the bytes as read only', {
      fileId: row.id,
      error: getErrorMessage(error),
    });
  }
  const links = await repos.docMountFileLinks.findInStoreBySha256(target.mountPointId, [...hashes]);
  if (links.length === 0) return null;
  const unclaimed = links.filter(link => !claimed.has(link.id));
  const pool = unclaimed.length > 0 ? unclaimed : links;
  const outsidePhotos = pool.filter(link => !isPhotosRelativePath(link.relativePath));
  return likelyLinkOf(row, outsidePhotos.length > 0 ? outsidePhotos : pool);
}

/** How one row was settled. */
type FilingOutcome = 'filed' | 'found-in-store' | 'no-bytes';

/**
 * File one disk-keyed row: alias it to bytes its target store already holds,
 * else write them; then record the alias and point the row at the copy.
 */
async function fileDiskKeyedRow(
  repos: RepositoryContainer,
  row: FileEntry,
  projectIds: ReadonlySet<string>,
  claimed: Set<string>,
  result: SettleLegacyFileReferencesResult,
): Promise<FilingOutcome> {
  // Loaded on use: the storage manager and the bridges pull in the store
  // write pipeline, which a boot that has already finished never needs.
  const { fileStorageManager } = await import('@/lib/file-storage/manager');
  const { writeLibraryFileBytes } = await import('@/lib/file-storage/library-file-writer');

  let content: Buffer;
  try {
    content = await fileStorageManager.downloadFile(row);
  } catch (error) {
    if (error instanceof FileContentMissingError) {
      logger.info('Disk-keyed file row has no bytes; it names nothing and is left as it is', { fileId: row.id, storageKey: row.storageKey });
      return 'no-bytes';
    }
    throw error;
  }

  const target = await filingTargetFor(row, projectIds, result);
  const existing = await linkHoldingBytes(repos, row, target, content, claimed);
  let at: StoredAt | null;
  if (existing) {
    at = await storedAtLink(repos, existing);
    logger.debug('The target store already holds a disk-keyed row\'s bytes; aliasing to that link', {
      fileId: row.id,
      linkId: existing.id,
      relativePath: existing.relativePath,
    });
  } else {
    const written = await writeLibraryFileBytes({
      filename: row.originalFilename,
      content,
      contentType: row.mimeType,
      projectId: target.projectId,
      folderPath: target.folderPath,
      subfolder: 'recovered',
    });
    at = {
      storageKey: written.storageKey,
      linkId: written.linkId,
      mimeType: written.storedMimeType,
      size: written.sizeBytes,
      sha256: written.sha256,
    };
  }
  const linkId = existing?.id ?? at!.linkId;
  // The alias first: it is the memo. A pass cut off before the repoint finds
  // the alias next time and repoints from it.
  await repos.docMountLinkAliases.addAliases([{ legacyFileId: row.id, linkId, matchedBy: 'recorded' }]);
  claimed.add(linkId);
  // The row's meta and subjects beside its link (refactor 4.17 Phase 7): the
  // backfill migration ran before this step, when the row had no link. Meta a
  // link found by hash already has stands.
  await addLinkMetaForFileRow(row, linkId, repos);
  if (at) await repointRow(repos, row, at, target.projectId);
  else logger.warn('A disk-keyed row was aliased to a link that holds no blob; the row is left as it is', { fileId: row.id, linkId });
  logger.debug('Filed a disk-keyed file row into a store', { fileId: row.id, linkId, mountPointId: target.mountPointId, written: !existing });
  return existing ? 'found-in-store' : 'filed';
}

/**
 * The project a row filed by an earlier, cut-off pass belongs to: its own
 * while that project exists and the copy is not in Quilltap Uploads.
 */
async function projectOfFiledLink(row: FileEntry, projectIds: ReadonlySet<string>, mountPointId: string): Promise<string | null> {
  if (!row.projectId || !projectIds.has(row.projectId)) return null;
  const { getUserUploadsStore } = await import('@/lib/file-storage/user-uploads-bridge');
  return (await getUserUploadsStore())?.mountPointId === mountPointId ? null : row.projectId;
}

/**
 * The ids a stored reference names, among `ids`: the main database's holders,
 * the projects' background pointers, and the item pictures in `mounts`.
 */
async function storedReferencesAmong(
  repos: RepositoryContainer,
  ids: ReadonlySet<string>,
  mounts: readonly VaultFolderMount[],
): Promise<Set<string>> {
  const named = collectReferencedIds(requireMainDb('Settling legacy file references'), ids);
  for (const project of await repos.projects.findAll()) {
    for (const id of [project.storyBackgroundImageId, project.staticBackgroundImageId]) {
      if (id && ids.has(id)) named.add(id);
    }
  }
  for (const family of await itemFamilies()) {
    for (const mount of mounts) {
      for (const item of await family.read(mount)) {
        if (item.imageFileId && ids.has(item.imageFileId)) named.add(item.imageFileId);
      }
    }
  }
  return named;
}

/**
 * Step 1: every disk-keyed row — repointed from its alias when it has one,
 * else filed. A stray (`isLoose`, `lib/files/stray-files.ts`) is filed only
 * when a stored reference names it, so the reference can be rewritten; a
 * stray nothing references is the Files page's stray tool's to decide.
 */
async function fileDiskKeyedRows(
  repos: RepositoryContainer,
  mounts: readonly VaultFolderMount[],
  result: SettleLegacyFileReferencesResult,
): Promise<void> {
  // Loaded on use, like the writers: the stray module brings the store write pipeline with it.
  const { isLoose } = await import('@/lib/files/stray-files');
  const diskKeyed = (await repos.files.findAllOrThrow()).filter(isDiskKeyedRow);
  if (diskKeyed.length === 0) return;

  const aliases = await repos.docMountLinkAliases.findAllWithLiveLink();
  const aliasOf = new Map(aliases.map(a => [a.legacyFileId, a.linkId]));
  const claimed = new Set(aliases.map(a => a.linkId));
  const projectIds = new Set((await repos.projects.findAllRawOrThrow()).map(p => p.id));
  const strays = diskKeyed.filter(row => isLoose(row) && !aliasOf.has(row.id));
  const referencedStrays = strays.length > 0
    ? await storedReferencesAmong(repos, new Set(strays.map(row => row.id)), mounts)
    : new Set<string>();
  const rows = diskKeyed.filter(row => !isLoose(row) || aliasOf.has(row.id) || referencedStrays.has(row.id));
  result.straysLeft = diskKeyed.length - rows.length;
  logger.debug('Disk-keyed file rows to file', {
    diskKeyed: diskKeyed.length,
    alreadyAliased: rows.filter(r => aliasOf.has(r.id)).length,
    straysReferenced: referencedStrays.size,
    straysLeft: result.straysLeft,
  });

  for (const row of rows) {
    try {
      const aliasedTo = aliasOf.get(row.id);
      if (aliasedTo) {
        const link = await repos.docMountFileLinks.findByIdWithContent(aliasedTo);
        const at = link ? await storedAtLink(repos, link) : null;
        if (link && at) {
          // A pass cut off after the alias may not have given the link the
          // row's meta yet (refactor 4.17 Phase 7); meta already there stands.
          await addLinkMetaForFileRow(row, link.id, repos);
          await repointRow(repos, row, at, await projectOfFiledLink(row, projectIds, link.mountPointId));
          result.repointed++;
        } else {
          // Its link no longer holds a blob: the alias still answers, so the
          // references are settled; the row stays as it is.
          logger.warn('A filed row\'s link holds no blob any more; left the row as it is', { fileId: row.id, linkId: aliasedTo });
        }
        continue;
      }
      const outcome = await fileDiskKeyedRow(repos, row, projectIds, claimed, result);
      if (outcome === 'filed') result.filed++;
      else if (outcome === 'found-in-store') result.foundInStore++;
      else result.noBytes++;
    } catch (error) {
      result.errors++;
      logger.warn('Could not file a disk-keyed file row into a store; trying again next boot', {
        fileId: row.id,
        error: getErrorMessage(error),
      });
    }
  }
}

// ============================================================================
// 3a. Project backgrounds (properties.json)
// ============================================================================

/** Step 3a: each project's two background pointers, through the project repository. */
async function rewriteProjectBackgrounds(
  repos: RepositoryContainer,
  retargeter: ReferenceRetargeter,
  result: SettleLegacyFileReferencesResult,
): Promise<void> {
  const rows = await repos.projects.findAllRawOrThrow();
  const projects = await repos.projects.findAll();
  if (projects.length < rows.length) {
    // A project whose store cannot be read is dropped from the hydrated list;
    // its pointers cannot be checked, so the step is not finished.
    result.errors++;
    logger.warn('Some projects\' stores could not be read; their backgrounds wait for the next boot', {
      projects: rows.length,
      readable: projects.length,
    });
  }
  for (const project of projects) {
    const patch: { storyBackgroundImageId?: string; staticBackgroundImageId?: string } = {};
    const story = project.storyBackgroundImageId ? retargeter.retarget(project.storyBackgroundImageId) : null;
    const fixed = project.staticBackgroundImageId ? retargeter.retarget(project.staticBackgroundImageId) : null;
    if (story) patch.storyBackgroundImageId = story;
    if (fixed) patch.staticBackgroundImageId = fixed;
    if (Object.keys(patch).length === 0) continue;
    try {
      await repos.projects.update(project.id, patch);
      result.projectsUpdated++;
      logger.debug('Re-addressed a project\'s background pointers', { projectId: project.id, ...patch });
    } catch (error) {
      result.errors++;
      logger.warn('Could not re-address a project\'s background pointers; trying again next boot', {
        projectId: project.id,
        error: getErrorMessage(error),
      });
    }
  }
}

// ============================================================================
// 3b. Item pictures
// ============================================================================

/** Step 3b: every item family's pictures in every store. */
async function rewriteItemPictures(
  mounts: readonly VaultFolderMount[],
  retargeter: ReferenceRetargeter,
  result: SettleLegacyFileReferencesResult,
): Promise<void> {
  const families = await itemFamilies();
  logger.debug('Re-addressing item pictures', { stores: mounts.length, families: families.length });
  for (const mount of mounts) {
    for (const family of families) {
      try {
        const updated = await family.rewrite(mount, retargeter);
        result.itemsUpdated += updated;
        if (updated > 0) {
          logger.debug('Re-addressed item pictures', { family: family.family, mountPointId: mount.mountPointId, updated });
        }
      } catch (error) {
        result.errors++;
        logger.warn('Could not re-address item pictures in a store; trying again next boot', {
          family: family.family,
          mountPointId: mount.mountPointId,
          error: getErrorMessage(error),
        });
      }
    }
  }
}

/** What {@link rewriteStoreHeldReferences} did. */
export interface StoreHeldRewriteResult {
  projectsUpdated: number;
  itemsUpdated: number;
  archivedVaultsSkipped: number;
  folderStoresSkipped: number;
  /** Failures (a store that could not be listed, a write that threw); each is logged. */
  errors: number;
}

/** Narrow {@link rewriteStoreHeldReferences} to one character's vault, or to some stores. */
export type StoreHeldRewriteScope =
  | {
    /**
     * Only this character's vault's item pictures; project backgrounds are
     * not touched. For a rehydrate: the boot step left the tombstone's vault
     * alone.
     */
    characterVault: { characterId: string; mountPointId: string };
  }
  | {
    /**
     * Only the item pictures in these stores (each classified as the boot
     * step classifies it); project backgrounds are not touched. For an
     * import: the stores it wrote, whose items name the bundle's ids.
     */
    stores: readonly string[];
  };

/**
 * Step 3 on its own: rewrite the store-held references (project backgrounds,
 * item pictures in every family) through `retargeter`, by the same doors and
 * under the same rules as the boot step. Restore calls it with the map it
 * built for a backup's `files.id`s (`lib/backup/restore/stored-file-map.ts`);
 * a rehydrate calls it scoped to the character's vault, through every live
 * alias ({@link liveAliasRetargeter}). Never throws; failures are counted.
 */
export async function rewriteStoreHeldReferences(
  retargeter: ReferenceRetargeter,
  repos: RepositoryContainer = getRepositories(),
  scope?: StoreHeldRewriteScope,
): Promise<StoreHeldRewriteResult> {
  const result = emptyResult();
  if (scope && 'stores' in scope) {
    logger.debug('Re-addressing the item pictures of some stores', { stores: scope.stores.length });
    if (scope.stores.length > 0) {
      const itemMounts = await itemFolderMounts(repos, result, new Set(scope.stores)).catch((error: unknown) => {
        result.errors++;
        logger.warn('Could not list the item folder stores; item pictures were not re-addressed', { error: getErrorMessage(error) });
        return [] as VaultFolderMount[];
      });
      await stage('item pictures', result, () => rewriteItemPictures(itemMounts, retargeter, result));
    }
  } else if (scope) {
    const { characterId, mountPointId } = scope.characterVault;
    logger.debug('Re-addressing one character vault\'s item pictures', { characterId, mountPointId });
    await stage('item pictures', result, () =>
      rewriteItemPictures([{ mountPointId, scope: 'character', characterId }], retargeter, result));
  } else {
    const itemMounts = await itemFolderMounts(repos, result).catch((error: unknown) => {
      result.errors++;
      logger.warn('Could not list the item folder stores; item pictures were not re-addressed', { error: getErrorMessage(error) });
      return [] as VaultFolderMount[];
    });
    await stage('project backgrounds', result, () => rewriteProjectBackgrounds(repos, retargeter, result));
    await stage('item pictures', result, () => rewriteItemPictures(itemMounts, retargeter, result));
  }
  const out: StoreHeldRewriteResult = {
    projectsUpdated: result.projectsUpdated,
    itemsUpdated: result.itemsUpdated,
    archivedVaultsSkipped: result.archivedVaultsSkipped,
    folderStoresSkipped: result.folderStoresSkipped,
    errors: result.errors,
  };
  logger.debug('Store-held stored-file references re-addressed', { ...out });
  return out;
}

/**
 * Give an alias to each `files` row keyed to a rehydrated vault that has
 * none, by the migration's rule (`planLegacyRowAliases`), and rewrite the
 * main database's references through those new aliases.
 *
 * Why: the archive prune keeps only `Wardrobe/`, `Inventory/` and the avatar
 * links, so the `Atlas/` and `Disguises/` picture links of a character
 * archived before refactor 4.17 Phase 4 were gone when the migration ran,
 * and their rows got no alias (or lost it with the link). The `files` rows
 * are main-database rows the prune never touches, and the bundle import
 * puts the links, contents and blobs back at their preserved ids, so the
 * rows can be matched now. `files.mountLinkId` is not written: an inferred
 * match is a guess, and only the alias records it.
 */
async function aliasRehydratedVaultRows(
  mountPointId: string,
  repos: RepositoryContainer,
): Promise<{ aliasesWritten: number; rowsRewritten: number }> {
  if (isMountIndexDegraded()) {
    logger.warn('Rehydrated vault rows not aliased: the mount index is degraded', { mountPointId });
    return { aliasesWritten: 0, rowsRewritten: 0 };
  }
  const mountDb = getRawMountIndexDatabase();
  const db = requireMainDb('Aliasing a rehydrated vault\'s file rows');
  const rows = readMountBlobFileRows(db, undefined, { mountPointId });
  if (rows.length === 0) return { aliasesWritten: 0, rowsRewritten: 0 };
  const index = readLinkIndex(mountDb);
  const plan = planLegacyRowAliases(rows, readAliases(mountDb), index, contentOfBlob(mountDb));
  if (plan.aliases.length === 0) {
    logger.debug('Every file row of the rehydrated vault already has an alias, or no link', { mountPointId, ...plan.result });
    return { aliasesWritten: 0, rowsRewritten: 0 };
  }
  const aliasesWritten = await repos.docMountLinkAliases.addAliases(plan.aliases);
  const retargeter = buildReferenceRetargeter({
    isLink: (id) => index.linkIds.has(id),
    aliases: new Map(plan.aliases.map(alias => [alias.legacyFileId, alias.linkId])),
  });
  const rowsRewritten = rewriteMainDbReferences(db, retargeter).reduce((sum, h) => sum + h.rewritten, 0);
  logger.debug('Aliased the rehydrated vault\'s file rows', { mountPointId, ...plan.result, aliasesWritten, rowsRewritten });
  return { aliasesWritten, rowsRewritten };
}

/** What {@link readdressRehydratedVault} did. */
export interface RehydratedVaultReaddressResult {
  itemsUpdated: number;
  /** Set when anything failed (logged); the rehydrate itself has succeeded. */
  warning: string | null;
}

/**
 * Re-address a just-rehydrated character's item pictures (Wardrobe,
 * Inventory, Atlas, Disguises) through every live alias. The boot step left
 * an archived character's vault alone (a tombstone takes no write), so an
 * item there may still hold a retired `files.id` in `imageFileId`; from
 * refactor 4.17 Phase 5 such an id names nothing. An id with no alias is left
 * as it is. Call once the character is live again, in the main process (it
 * writes through the families' vault doors). Never throws: a failure is
 * logged and answered as a warning, because the rehydrate has already
 * succeeded and the picture can still be chosen again by hand.
 */
export async function readdressRehydratedVault(
  characterId: string,
  repos: RepositoryContainer = getRepositories(),
): Promise<RehydratedVaultReaddressResult> {
  try {
    const character = await repos.characters.findById(characterId);
    const mountPointId = character?.characterDocumentMountPointId ?? null;
    if (!character || !mountPointId) {
      logger.debug('Rehydrated character has no vault; no item pictures to re-address', { characterId });
      return { itemsUpdated: 0, warning: null };
    }
    const planned = await aliasRehydratedVaultRows(mountPointId, repos);
    const retargeter = await liveAliasRetargeter(repos);
    const result = await rewriteStoreHeldReferences(retargeter, repos, {
      characterVault: { characterId, mountPointId },
    });
    logger.info('Re-addressed a rehydrated character\'s item pictures', {
      characterId,
      mountPointId,
      aliasesPlanned: planned.aliasesWritten,
      mainDbRowsRewritten: planned.rowsRewritten,
      itemsUpdated: result.itemsUpdated,
      errors: result.errors,
    });
    return {
      itemsUpdated: result.itemsUpdated,
      warning: result.errors > 0
        ? 'Some of this character\'s item pictures could not be re-addressed to their stored files; choose those pictures again if they do not show.'
        : null,
    };
  } catch (error) {
    logger.warn('Could not re-address a rehydrated character\'s item pictures', {
      characterId,
      error: getErrorMessage(error),
    });
    return {
      itemsUpdated: 0,
      warning: 'This character\'s item pictures could not be re-addressed to their stored files; choose those pictures again if they do not show.',
    };
  }
}

// ============================================================================
// The step
// ============================================================================

/** The retargeter over every alias whose link exists now. Throws when the aliases cannot be read. */
export async function liveAliasRetargeter(repos: RepositoryContainer): Promise<ReferenceRetargeter> {
  const aliases = await repos.docMountLinkAliases.findAllWithLiveLink();
  const live = new Set(aliases.map(a => a.linkId));
  return buildReferenceRetargeter({
    // Only alias targets need to be known to exist: a value that is any other
    // link id has no alias, so it is left as it is either way.
    isLink: (id) => live.has(id),
    aliases: new Map(aliases.map(a => [a.legacyFileId, a.linkId])),
  });
}

/** Run one stage, counting a throw as a failure that leaves the step unfinished. */
async function stage(
  name: string,
  result: SettleLegacyFileReferencesResult,
  work: () => Promise<void>,
): Promise<void> {
  try {
    await work();
  } catch (error) {
    result.errors++;
    logger.warn('A stage of the stored-file reference settle failed; trying again next boot', {
      stage: name,
      error: getErrorMessage(error),
    });
  }
}

export async function settleLegacyFileReferences(): Promise<SettleLegacyFileReferencesResult> {
  const result = emptyResult();
  if (await isFileReferenceRetargetDone()) {
    logger.debug('Stored-file references already settled; nothing to do');
    return { ...result, alreadyDone: true };
  }
  if (!isMigrationRecordedIn(requireMainDb('Settling legacy file references'), RETARGET_MIGRATION_ID)) {
    logger.info('Waiting for the reference migration to finish before settling legacy file references', {
      migration: RETARGET_MIGRATION_ID,
    });
    return { ...result, waitingForMigration: true };
  }

  const repos = getRepositories();
  // A store list that cannot be read leaves no folder to look in: the stray
  // check and the item pictures then wait for the next boot.
  const itemMounts = await itemFolderMounts(repos, result).catch((error: unknown) => {
    result.errors++;
    logger.warn('Could not list the item folder stores; item pictures wait for the next boot', { error: getErrorMessage(error) });
    return [] as VaultFolderMount[];
  });
  await stage('file disk-keyed rows', result, () => fileDiskKeyedRows(repos, itemMounts, result));

  const r = await liveAliasRetargeter(repos).catch((error: unknown) => {
    result.errors++;
    logger.warn('Could not read the link aliases; the references wait for the next boot', { error: getErrorMessage(error) });
    return null;
  });
  if (r) {
    await stage('main-database references', result, async () => {
      result.holders = rewriteMainDbReferences(requireMainDb('Settling legacy file references'), r);
    });
    await stage('project backgrounds', result, () => rewriteProjectBackgrounds(repos, r, result));
    await stage('item pictures', result, () => rewriteItemPictures(itemMounts, r, result));
  }

  if (result.errors === 0) {
    await markFileReferenceRetargetDone();
    result.done = true;
  }
  logger.info('Stored-file references settled', {
    filed: result.filed,
    foundInStore: result.foundInStore,
    repointed: result.repointed,
    noBytes: result.noBytes,
    projectFallbacks: result.projectFallbacks,
    straysLeft: result.straysLeft,
    referencesRewritten: result.holders.reduce((sum, h) => sum + h.rewritten, 0),
    projectsUpdated: result.projectsUpdated,
    itemsUpdated: result.itemsUpdated,
    archivedVaultsSkipped: result.archivedVaultsSkipped,
    folderStoresSkipped: result.folderStoresSkipped,
    errors: result.errors,
    done: result.done,
  });
  return result;
}
