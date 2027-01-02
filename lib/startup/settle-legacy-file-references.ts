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
 *      (`recorded`), which is the memo: a row with a live alias is not filed
 *      again. The link gets the row's meta and subjects, and the facts only
 *      the row held (refactor 4.17 Phase 11, `lib/files/file-row-facts.ts`):
 *      its caption, its project as a subject, and, for a file filed under
 *      `recovered/`, the folder it was filed under (`refiledFromFolder`).
 *      The row itself is never written: from Phase 11 the rows are read
 *      through `migrations/lib/legacy-file-rows.ts` until
 *      `drop-files-table-v1` drops the table, which waits while a referenced
 *      loose file is still unfiled. The loose original is not deleted: a
 *      bitmap is stored transcoded, so the original may be the only lossless
 *      copy; the Files page's stray-file tool lists it as a copy of stored
 *      bytes. A row whose bytes are gone is left; it names nothing.
 *      **Bytes a 4.4 sweep archived (#721).** The retired `_general/` sweeps
 *      moved every source file into a safety-net directory, including one
 *      whose import they had skipped, so its row kept a key with nothing at
 *      it. When a row's key is empty the bytes are looked for in those
 *      directories (`migrations/lib/sweep-archives.ts`) and filed from there
 *      as the row's own; a stray found that way is filed whether or not
 *      anything references it, because the stray-file tool never reads an
 *      archive directory.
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
 * not be read, a project or a store whose row is damaged (a file of such a
 * project waits, and is not filed into Uploads). A row whose bytes are gone, a malformed alias, a refused
 * project store or folder are settled as they are. When a full pass ends with
 * no such failure it records `fileReferenceRetarget: "done"` in
 * `instance_settings`, and with it `fileReferenceSweepArchive: "done"`, the
 * archive pass's own one-time marker; later boots return at once. An
 * instance that finished this step before the archives were read (4.17 to
 * 4.19) has the first and not the second: while a retired row with no link
 * still has bytes in a sweep archive it runs one more pass that files only
 * those rows (never a row whose file the user has deleted since), and the
 * `files` table's drop waits for the marker; with no such row the marker is
 * recorded at once. Once it is set the step is never reopened, so a
 * recovered file the user deletes stays deleted. Everything it does is
 * idempotent: a row with a live alias is not filed again (its link is given
 * any meta or fact a cut-off pass left out), bytes already in the target
 * store are aliased rather than written again, and a value that is already a
 * link id is left. Parent only.
 *
 * @module startup/settle-legacy-file-references
 */

import { isStoreShut } from '@/lib/mount-index/file-op-error';
import { guardStoreWriteById } from '@/lib/mount-index/store-write-guard';
import { createHash } from 'crypto';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories, type RepositoryContainer } from '@/lib/repositories/factory';
import { getErrorMessage } from '@/lib/error-utils';
import {
  isFileReferenceRetargetDone,
  isFileReferenceSweepArchiveDone,
  markFileReferenceRetargetDone,
  markFileReferenceSweepArchiveDone,
} from '@/lib/instance-settings';
import { dataChangeCheck } from '@/lib/instance-settings/data-changes';
import { skippedIds } from '@/lib/database/repositories/every-row';
import { requireMainDb } from '@/lib/database/repositories/main-db';
import { stepsInUnitsOn } from '@/lib/database/unit-of-work';
import { likelyLinkOf } from '@/lib/file-storage/legacy-row-link';
import { addLinkMetaForFileRow } from '@/lib/files/row-link-meta';
import { isLegacyMountBlobKey, type LegacyFileRow } from '@/lib/files/legacy-file-row';
import { normalizeFolderPath } from '@/lib/files/folder-utils';
import { planFileRowFacts, type FileRowFactsSource } from '@/lib/files/file-row-facts';
import { LegacyFileRowSchema } from '@/lib/files/legacy-file-row';
import { isPhotosRelativePath } from '@/lib/photos/photos-paths';
import {
  buildReferenceRetargeter,
  collectReferencedIds,
  rewriteMainDbReferences,
  type HolderRewriteResult,
  type ReferenceRetargeter,
} from '@/lib/files/retarget-references';
import { classifyMountOrThrow } from '@/lib/mount-index/reach';
import { getRawMountIndexDatabase, isMountIndexDegraded } from '@/lib/database/backends/sqlite/mount-index-client';
import {
  contentOfBlob,
  planLegacyRowAliases,
  readAliases,
  readLinkIndex,
} from '@/lib/files/legacy-row-aliases';
import { normaliseRelativePath } from '@/lib/mount-index/path-utils';
import type { VaultFolderMount } from '@/lib/mount-index/item-folder-ops';
import type { ItemFamilyKind } from '@/lib/mount-index/item-tiers';
import type { DocMountFileLinkWithContent } from '@/lib/schemas/mount-index.types';
import { isMigrationRecordedIn } from '@/migrations/lib/ledger-read';
import { findSweepArchivedKey } from '@/migrations/lib/sweep-archives';
import { getFilesDir } from '@/lib/paths';
import { startupState } from '@/lib/startup/startup-state';
import {
  markLiveLegacyFileRowsFactsMoved,
  readLiveLegacyFileRows,
  readLiveMountBlobFileRows,
} from '@/migrations/lib/legacy-file-rows';
import { readArchiveSidecar } from '@/lib/characters/archive-bundles';
import type { MountBlobFileRow } from '@/lib/files/legacy-row-aliases';

const logger = createServiceLogger('Startup:SettleLegacyFileReferences');

/** The migration this step finishes; it waits for its ledger row. */
export const RETARGET_MIGRATION_ID = 'retarget-file-references-to-links-v1';

/** What a pass did. `done` is true when it recorded the step as finished. */
export interface SettleLegacyFileReferencesResult {
  /** The step had already finished on an earlier boot; nothing was read. */
  alreadyDone: boolean;
  /** The migration is not in the ledger yet; nothing was read. */
  waitingForMigration: boolean;
  /** Disk-keyed rows whose bytes were written into a store and aliased. */
  filed: number;
  /** Disk-keyed rows aliased to bytes the target store already held (nothing written). */
  foundInStore: number;
  /** Disk-keyed rows an earlier pass filed (they have a live alias); their links' meta and facts checked. */
  alreadyFiled: number;
  /** Disk-keyed rows whose bytes are gone: left, no alias. Not a failure. */
  noBytes: number;
  /** Rows filed (or found in a store) from bytes a 4.4 sweep had archived (#721); also counted in `filed` / `foundInStore`. */
  recoveredFromArchive: number;
  /** Rows with bytes in a sweep archive that could not be filed this pass; they are tried again next boot. */
  archivedNotFiled: number;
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
    alreadyDone: false, waitingForMigration: false, filed: 0, foundInStore: 0, alreadyFiled: 0, noBytes: 0,
    recoveredFromArchive: 0, archivedNotFiled: 0, projectFallbacks: 0, straysLeft: 0, holders: [], projectsUpdated: 0, itemsUpdated: 0,
    archivedVaultsSkipped: 0, folderStoresSkipped: 0, errors: 0, done: false,
  };
}

/** A row whose bytes are on disk under `files/`, not in a store, and not a bundle or a backup. */
function isDiskKeyedRow(row: LegacyFileRow): boolean {
  return !!row.storageKey
    && !isLegacyMountBlobKey(row.storageKey)
    && row.category !== 'ARCHIVE'
    && row.category !== 'BACKUP';
}

/**
 * Where a 4.4 sweep archived each row's bytes, for the rows whose own key is
 * empty and whose file one of the sweep archives holds (#721). By row id.
 */
function sweepArchivedKeysOf(rows: readonly LegacyFileRow[]): Map<string, string> {
  const filesDir = getFilesDir();
  const out = new Map<string, string>();
  for (const row of rows) {
    const archived = findSweepArchivedKey(filesDir, row.storageKey);
    if (archived) out.set(row.id, archived);
  }
  return out;
}

/**
 * Whether a retired row with no live link still has bytes in a sweep
 * archive: work for one more pass on an instance that finished the step
 * before its archive pass was recorded. Reads the links only when some row
 * has archived bytes.
 */
async function hasUnfiledSweepArchivedRows(): Promise<boolean> {
  const archived = sweepArchivedKeysOf(readLiveLegacyFileRows().rows.filter(isDiskKeyedRow));
  if (archived.size === 0) return false;
  const aliased = new Set((await getRepositories().docMountLinkAliases.findAllWithLiveLink()).map(a => a.legacyFileId));
  return [...archived.keys()].some(id => !aliased.has(id));
}

/** Where the retired clean-up's "move" left a file: a virtual folder, the bytes still loose. */
const SET_ASIDE_FOLDER = '/orphans/';

/**
 * Whether a disk-keyed row was a stray: loose bytes under `files/` that
 * Quilltap did not file (the retired watcher marked them `orphaned`, or the
 * old clean-up set them aside in `/orphans/`). Filed here only when a stored
 * reference names it; otherwise its bytes are left for the Files page's
 * stray-file tool, which reads the `files/` directory itself.
 */
export function isLoose(file: LegacyFileRow): boolean {
  if (!file.storageKey || isLegacyMountBlobKey(file.storageKey)) return false;
  if (file.fileStatus === 'orphaned') return true;
  return !file.projectId && normalizeFolderPath(file.folderPath) === SET_ASIDE_FOLDER;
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
function pictureChanges(items: readonly PicturedItem[], retargeter: PictureRetargeter, only?: ReadonlySet<string>): PictureChange[] {
  const changes: PictureChange[] = [];
  for (const item of items) {
    if (only && !only.has(item.id)) continue;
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

/** The part of a retargeter that a picture asks. */
type PictureRetargeter = Pick<ReferenceRetargeter, 'retarget'>;

/** One item family's read and its picture write, through its own door. */
export interface ItemFamilyPictures {
  family: ItemFamilyKind;
  read(mount: VaultFolderMount): Promise<PicturedItem[]>;
  /** Rewrite the folder's pictures (of the items in `only`, when given); returns how many items changed. A refusal writes none of them, while a fault can stop it after some. */
  rewrite(mount: VaultFolderMount, retargeter: PictureRetargeter, only?: ReadonlySet<string>): Promise<number>;
}

/** The Wardrobe: a plan run against the folder's items inside its write chain. */
async function wardrobePictures(): Promise<ItemFamilyPictures> {
  const { readMountItems, updateManyInMount } = await import('@/lib/wardrobe/vault-writes');
  return {
    family: 'wardrobe',
    read: readMountItems,
    rewrite: async (mount, retargeter, only) =>
      (await updateManyInMount(mount, current =>
        pictureChanges(current, retargeter, only).map(change => ({ id: change.id, patch: { imageFileId: change.to } })),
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
    rewrite: async (mount, retargeter, only) => {
      const changes = pictureChanges(await read(mount), retargeter, only);
      if (changes.length === 0) return 0;
      const patches = changes.map(change => ({ id: change.id, patch: { imageFileId: change.to } as Partial<T> }));
      return (await updateMany(mount, patches, { guard: unchangedSinceRead(changes) })).length;
    },
  };
}

/** Every item family whose pictures are rewritten; `item-picture-kinds.test.ts` holds the restore's table equal to it. */
export async function itemFamilies(): Promise<ItemFamilyPictures[]> {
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
 * counted. A list that cannot be read throws, and a store whose row is damaged
 * counts as a failure: its items were not looked at.
 */
async function itemFolderMounts(
  repos: RepositoryContainer,
  result: SettleLegacyFileReferencesResult,
  only?: ReadonlySet<string>,
): Promise<VaultFolderMount[]> {
  const every = await repos.docMountPoints.readEvery();
  const wanted = (id: string | null) => !only || (id !== null && only.has(id));
  const stores = every.rows.filter(store => wanted(store.id));
  const damaged = every.skipped.filter(store => wanted(store.id));
  if (damaged.length > 0) {
    result.errors++;
    logger.warn('Some document stores could not be read; their item pictures wait for the next boot', { stores: skippedIds(damaged) });
  }
  const mounts: VaultFolderMount[] = [];
  for (const store of stores) {
    if (store.mountType !== 'database') {
      result.folderStoresSkipped++;
      continue;
    }
    const owner = await classifyMountOrThrow(store.id);
    // One archived character keeps the store as it is, whoever else has it.
    const archived = owner?.holders.find((holder) => holder.archived);
    if (archived) {
      result.archivedVaultsSkipped++;
      logger.info('Left an archived character\'s vault alone; its item pictures keep their ids', {
        mountPointId: store.id,
        characterId: archived.id,
      });
      continue;
    }
    if (owner?.scope === 'character') {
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

/** Where a row is filed. */
interface FilingTarget {
  mountPointId: string;
  /** The row's project when its store takes the file; null for Quilltap Uploads. */
  projectId: string | null;
  /** The folder in the project's store; null for Uploads (`recovered/`). */
  folderPath: string | null;
}

/**
 * Give a link the facts only a retired row held (refactor 4.17 Phase 11): its
 * caption when the link has none, its project as a subject, and the folder a
 * file re-filed under `recovered/` was filed under. Idempotent. `projectId`
 * is the project the row is filed for (null when it fell back to Uploads,
 * which drops the project as the row's repoint used to).
 */
async function moveRowFactsOntoLink(
  repos: RepositoryContainer,
  row: FileRowFactsSource,
  link: Pick<DocMountFileLinkWithContent, 'id' | 'relativePath' | 'description'>,
  projectId: string | null,
): Promise<void> {
  const meta = (await repos.docMountLinkMeta.findByLinkIds([link.id])).get(link.id) ?? null;
  const plan = planFileRowFacts([{ ...row, projectId }], () => ({
    linkId: link.id,
    relativePath: link.relativePath,
    description: link.description,
    hasMeta: !!meta,
    refiledFromFolder: meta?.refiledFromFolder ?? null,
  }));
  const caption = plan.captions.get(link.id);
  if (caption) await repos.docMountFileLinks.update(link.id, { description: caption, descriptionUpdatedAt: new Date().toISOString() });
  for (const subject of plan.projectSubjects) await repos.docMountLinkMeta.addSubject(subject.linkId, subject.subjectId);
  const folder = plan.refiledFolders.get(link.id);
  if (folder) await repos.docMountLinkMeta.setRefiledFromFolder(link.id, folder);
  // Marked, so the drop's last pass does not move them again (it would put
  // back a project the fallback to Uploads dropped, or a caption cleared since).
  markLiveLegacyFileRowsFactsMoved([row.id]);
  logger.debug('Moved a row\'s facts onto its link', { fileId: row.id, linkId: link.id, ...plan.result });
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
  row: LegacyFileRow,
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
  row: LegacyFileRow,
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

/** What a row knew goes onto its link, beneath the store's doors, so the guard is asked here. */
async function guardRowStore(mountPointId: string): Promise<void> {
  await guardStoreWriteById(mountPointId, 'write', { door: 'startup.settleLegacyFileReferences' });
}

/** A store that is switched off is no fault: what is for it waits, and is said quietly. */
const levelOf = (error: unknown): 'debug' | 'warn' => (isStoreShut(error) ? 'debug' : 'warn');

/** How one row was settled. */
type FilingOutcome = 'filed' | 'found-in-store' | 'no-bytes';

/**
 * File one disk-keyed row: alias it to bytes its target store already holds,
 * else write them; then record the alias and point the row at the copy.
 */
async function fileDiskKeyedRow(
  repos: RepositoryContainer,
  row: LegacyFileRow,
  projectIds: ReadonlySet<string>,
  claimed: Set<string>,
  result: SettleLegacyFileReferencesResult,
  archivedKey: string | null,
): Promise<FilingOutcome> {
  // Loaded on use: the storage manager and the bridges pull in the store
  // write pipeline, which a boot that has already finished never needs.
  const { fileStorageManager } = await import('@/lib/file-storage/manager');
  const { writeLibraryFileBytes } = await import('@/lib/file-storage/library-file-writer');

  // Only a file that is truly absent counts as "no bytes". A read that fails
  // (permissions, I/O) throws, so the row counts as an error and the
  // retarget stays undone — the files table is not dropped over it.
  let content = row.storageKey ? await fileStorageManager.readRawOrThrow(row.storageKey) : null;
  let fromArchive = false;
  if (!content && archivedKey) {
    // A 4.4 sweep moved the source aside without importing it (#721).
    content = await fileStorageManager.readRawOrThrow(archivedKey);
    fromArchive = !!content;
    if (fromArchive) {
      logger.info('A disk-keyed row\'s bytes were found in a sweep archive; filing them from there', {
        fileId: row.id,
        storageKey: row.storageKey,
        archivedKey,
      });
    }
  }
  if (!content) {
    logger.info('Disk-keyed file row has no bytes; it names nothing and is left as it is', { fileId: row.id, storageKey: row.storageKey });
    return 'no-bytes';
  }

  const target = await filingTargetFor(row, projectIds, result);
  await guardRowStore(target.mountPointId);
  const existing = await linkHoldingBytes(repos, row, target, content, claimed);
  let link: Pick<DocMountFileLinkWithContent, 'id' | 'relativePath' | 'description'>;
  if (existing) {
    link = existing;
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
    // The writer answers no path; what the facts need of it is whether the
    // file went under Uploads `recovered/` (a project's store keeps its folder).
    link = {
      id: written.linkId,
      relativePath: target.projectId ? `${(target.folderPath ?? '').replace(/^\/+/, '')}${row.originalFilename}` : `recovered/${row.originalFilename}`,
      description: '',
    };
  }
  const linkId = link.id;
  // The alias first: it is the memo. A pass cut off after it finds the
  // alias next time and only gives the link what it still lacks.
  await repos.docMountLinkAliases.addAliases([{ legacyFileId: row.id, linkId, matchedBy: 'recorded' }]);
  claimed.add(linkId);
  // The row's meta and subjects beside its link (refactor 4.17 Phase 7): the
  // backfill migration ran before this step, when the row had no link. Meta a
  // link found by hash already has stands. Then the facts only the row held.
  await addLinkMetaForFileRow(row, linkId, repos);
  await moveRowFactsOntoLink(repos, row, link, target.projectId);
  if (fromArchive) result.recoveredFromArchive++;
  logger.debug('Filed a disk-keyed file row into a store', { fileId: row.id, linkId, mountPointId: target.mountPointId, written: !existing, fromArchive });
  return existing ? 'found-in-store' : 'filed';
}

/**
 * The project a row filed by an earlier, cut-off pass belongs to: its own
 * while that project exists and the copy is not in Quilltap Uploads.
 */
async function projectOfFiledLink(row: LegacyFileRow, projectIds: ReadonlySet<string>, mountPointId: string): Promise<string | null> {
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
  // A project left out here is counted by the step that rewrites its backgrounds.
  for (const project of (await repos.projects.readEvery()).rows) {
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
 * Step 1: every disk-keyed row — given what its link lacks when it already
 * has a live alias, else filed. A stray ({@link isLoose}) is filed only
 * when a stored reference names it, so the reference can be rewritten; a
 * stray nothing references is the Files page's stray tool's to decide,
 * unless its bytes are in a sweep archive, which that tool never reads.
 * `archivesOnly` (a finished step reopened for its archive pass): only the
 * rows with no live link whose bytes are in a sweep archive; any other row
 * with no link was filed by the finished step and since deleted by the user,
 * or left by it, and is not filed again.
 */
async function fileDiskKeyedRows(
  repos: RepositoryContainer,
  mounts: readonly VaultFolderMount[],
  result: SettleLegacyFileReferencesResult,
  archivesOnly: boolean,
): Promise<void> {
  const diskKeyed = readLiveLegacyFileRows().rows.filter(isDiskKeyedRow);
  if (diskKeyed.length === 0) return;

  const aliases = await repos.docMountLinkAliases.findAllWithLiveLink();
  const aliasOf = new Map(aliases.map(a => [a.legacyFileId, a.linkId]));
  const claimed = new Set(aliases.map(a => a.linkId));
  const everyProject = await repos.projects.readEveryRaw();
  const projectIds = new Set(everyProject.rows.map(p => p.id));
  const damagedProjectIds = new Set(skippedIds(everyProject.skipped));
  const archivedKeys = sweepArchivedKeysOf(diskKeyed.filter(row => !aliasOf.has(row.id)));
  let rows: LegacyFileRow[];
  if (archivesOnly) {
    rows = diskKeyed.filter(row => archivedKeys.has(row.id));
  } else {
    const strays = diskKeyed.filter(row => isLoose(row) && !aliasOf.has(row.id) && !archivedKeys.has(row.id));
    const referencedStrays = strays.length > 0
      ? await storedReferencesAmong(repos, new Set(strays.map(row => row.id)), mounts)
      : new Set<string>();
    rows = diskKeyed.filter(row => !isLoose(row) || aliasOf.has(row.id) || referencedStrays.has(row.id) || archivedKeys.has(row.id));
    result.straysLeft = diskKeyed.length - rows.length;
  }
  logger.debug('Disk-keyed file rows to file', {
    archivesOnly,
    diskKeyed: diskKeyed.length,
    alreadyAliased: rows.filter(r => aliasOf.has(r.id)).length,
    straysLeft: result.straysLeft,
    inSweepArchives: archivedKeys.size,
  });

  for (const row of rows) {
    try {
      const aliasedTo = aliasOf.get(row.id);
      // Taken for a project that is gone, the file would go to Uploads and lose it.
      if (row.projectId && damagedProjectIds.has(row.projectId) && !(aliasedTo && row.factsMovedAt)) {
        throw new Error(`The row of its project ${row.projectId} is damaged`);
      }
      if (aliasedTo) {
        const link = await repos.docMountFileLinks.findByIdWithContent(aliasedTo);
        if (link) {
          await guardRowStore(link.mountPointId);
          // A pass cut off after the alias may not have given the link the
          // row's meta or facts yet; what is already there stands, and facts
          // already moved (the row is marked) are not moved again.
          await addLinkMetaForFileRow(row, link.id, repos);
          if (!row.factsMovedAt) {
            await moveRowFactsOntoLink(repos, row, link, await projectOfFiledLink(row, projectIds, link.mountPointId));
          }
        }
        result.alreadyFiled++;
        continue;
      }
      const outcome = await fileDiskKeyedRow(repos, row, projectIds, claimed, result, archivedKeys.get(row.id) ?? null);
      if (outcome === 'filed') result.filed++;
      else if (outcome === 'found-in-store') result.foundInStore++;
      else result.noBytes++;
    } catch (error) {
      result.errors++;
      if (archivedKeys.has(row.id)) result.archivedNotFiled++;
      logger[levelOf(error)]('Could not file a disk-keyed file row into a store; trying again next boot', {
        fileId: row.id,
        archivedKey: archivedKeys.get(row.id),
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
  const { rows: projects, skipped } = await repos.projects.readEvery();
  if (skipped.length > 0) {
    // The pointers of a project whose row or store cannot be used cannot be
    // checked, so the step is not finished.
    result.errors++;
    logger.warn('Some projects could not be read; their backgrounds wait for the next boot', {
      readable: projects.length,
      projects: skippedIds(skipped),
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
      logger[levelOf(error)]('Could not re-address a project\'s background pointers; trying again next boot', {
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
        logger[levelOf(error)]('Could not re-address item pictures in a store; trying again next boot', {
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
  archiveBundleFileId: string | null,
): Promise<{ aliasesWritten: number; rowsRewritten: number; carriedRowsMatched: number }> {
  const none = { aliasesWritten: 0, rowsRewritten: 0, carriedRowsMatched: 0 };
  if (isMountIndexDegraded()) {
    logger.warn('Rehydrated vault rows not aliased: the mount index is degraded', { mountPointId });
    return none;
  }
  const mountDb = getRawMountIndexDatabase();
  const db = requireMainDb('Aliasing a rehydrated vault\'s file rows');
  // The rows: from the retired table while it is there, and from the
  // bundle's sidecar, where `drop-files-table-v1` carried the rows of this
  // vault that no live link held when it dropped the table.
  const carried = await carriedVaultRows(archiveBundleFileId, mountPointId);
  const fromTable = readLiveMountBlobFileRows({ mountPointId });
  const seen = new Set(fromTable.map(row => row.id));
  const rows: MountBlobFileRow[] = [...fromTable, ...carried.rows.filter(row => !seen.has(row.id))];
  if (rows.length === 0) return none;
  const index = readLinkIndex(mountDb);
  const plan = planLegacyRowAliases(rows, readAliases(mountDb), index, contentOfBlob(mountDb));
  if (plan.aliases.length === 0) {
    logger.debug('Every file row of the rehydrated vault already has an alias, or no link', { mountPointId, ...plan.result });
    return none;
  }
  const aliasesWritten = await repos.docMountLinkAliases.addAliases(plan.aliases);
  const retargeter = buildReferenceRetargeter({
    isLink: (id) => index.linkIds.has(id),
    aliases: new Map(plan.aliases.map(alias => [alias.legacyFileId, alias.linkId])),
  });
  const rowsRewritten = rewriteMainDbReferences(db, retargeter, stepsInUnitsOn('main', 'Re-addressing a rehydrated vault')).reduce((sum, h) => sum + h.rewritten, 0);

  // A carried row's meta and facts, on the link it matched (the table's rows
  // got theirs from the migrations; these had no link then).
  let carriedRowsMatched = 0;
  for (const alias of plan.aliases) {
    const raw = carried.byId.get(alias.legacyFileId);
    if (!raw) continue;
    const link = await repos.docMountFileLinks.findByIdWithContent(alias.linkId);
    if (!link) continue;
    const parsed = LegacyFileRowSchema.safeParse(raw);
    if (parsed.success) await addLinkMetaForFileRow(parsed.data, link.id, repos);
    const projectId = typeof raw.projectId === 'string' && (await repos.projects.findByIdRaw(raw.projectId)) ? raw.projectId : null;
    await moveRowFactsOntoLink(repos, {
      id: alias.legacyFileId,
      category: typeof raw.category === 'string' ? raw.category : null,
      description: typeof raw.description === 'string' ? raw.description : null,
      folderPath: typeof raw.folderPath === 'string' ? raw.folderPath : null,
      createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : null,
    }, link, projectId);
    carriedRowsMatched++;
  }
  logger.debug('Aliased the rehydrated vault\'s file rows', {
    mountPointId,
    ...plan.result,
    aliasesWritten,
    rowsRewritten,
    carriedRows: carried.rows.length,
    carriedRowsMatched,
  });
  return { aliasesWritten, rowsRewritten, carriedRowsMatched };
}

/** The retired rows the bundle's sidecar carries for this vault, as the alias planner takes them and as held. */
async function carriedVaultRows(
  archiveBundleFileId: string | null,
  mountPointId: string,
): Promise<{ rows: MountBlobFileRow[]; byId: Map<string, Record<string, unknown>> }> {
  const out = { rows: [] as MountBlobFileRow[], byId: new Map<string, Record<string, unknown>>() };
  if (!archiveBundleFileId) return out;
  const sidecar = await readArchiveSidecar(archiveBundleFileId).catch((error: unknown) => {
    logger.warn('Could not read the archive sidecar for its carried file rows', { archiveBundleFileId, error: getErrorMessage(error) });
    return null;
  });
  const prefix = `mount-blob:${mountPointId}:`;
  for (const raw of sidecar?.legacyFileRows ?? []) {
    const id = typeof raw.id === 'string' ? raw.id : null;
    const storageKey = typeof raw.storageKey === 'string' ? raw.storageKey : null;
    if (!id || !storageKey?.startsWith(prefix)) continue;
    out.byId.set(id, raw);
    out.rows.push({
      id,
      storageKey,
      mountLinkId: typeof raw.mountLinkId === 'string' ? raw.mountLinkId : null,
      originalFilename: typeof raw.originalFilename === 'string' ? raw.originalFilename : '',
      createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    });
  }
  logger.debug('Read the file rows an archive sidecar carries', { archiveBundleFileId, mountPointId, rows: out.rows.length });
  return out;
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
  opts: { archiveBundleFileId?: string | null } = {},
): Promise<RehydratedVaultReaddressResult> {
  try {
    const character = await repos.characters.findById(characterId);
    const mountPointId = character?.characterDocumentMountPointId ?? null;
    if (!character || !mountPointId) {
      logger.debug('Rehydrated character has no vault; no item pictures to re-address', { characterId });
      return { itemsUpdated: 0, warning: null };
    }
    const planned = await aliasRehydratedVaultRows(mountPointId, repos, opts.archiveBundleFileId ?? null);
    const retargeter = await liveAliasRetargeter(repos);
    // The main database through every live alias too: the `recorded` aliases
    // `drop-files-table-v1` wrote for links the archive prune took are live
    // again now the bundle has put those links back (refactor 4.17 Phase 11).
    const mainDbRewritten = rewriteMainDbReferences(requireMainDb('Re-addressing a rehydrated character'), retargeter, stepsInUnitsOn('main', 'Re-addressing a rehydrated character'))
      .reduce((sum, h) => sum + h.rewritten, 0);
    const result = await rewriteStoreHeldReferences(retargeter, repos, {
      characterVault: { characterId, mountPointId },
    });
    logger.info('Re-addressed a rehydrated character\'s item pictures', {
      characterId,
      mountPointId,
      aliasesPlanned: planned.aliasesWritten,
      mainDbRowsRewritten: planned.rowsRewritten + mainDbRewritten,
      carriedRowsMatched: planned.carriedRowsMatched,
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
  const sameData = dataChangeCheck();
  // A finished step reopened for the rows a 4.4 sweep archived (#721) files
  // only those rows.
  let archivesOnly = false;
  if (await isFileReferenceRetargetDone()) {
    if (await isFileReferenceSweepArchiveDone()) {
      logger.debug('Stored-file references already settled; nothing to do');
      return { ...result, alreadyDone: true };
    }
    if (!(await hasUnfiledSweepArchivedRows())) {
      // Nothing in a sweep archive is waiting: record the archive pass, so a
      // file the user deletes from now on is never filed again.
      if (sameData()) await markFileReferenceSweepArchiveDone();
      logger.debug('Stored-file references already settled, and no retired row waits in a sweep archive; recorded the archive pass');
      return { ...result, alreadyDone: true };
    }
    archivesOnly = true;
    logger.info('Stored-file references were settled, but some retired rows\' bytes are in a sweep archive; settling again to file only those');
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
  await stage('file disk-keyed rows', result, () => fileDiskKeyedRows(repos, itemMounts, result, archivesOnly));

  const r = await liveAliasRetargeter(repos).catch((error: unknown) => {
    result.errors++;
    logger.warn('Could not read the link aliases; the references wait for the next boot', { error: getErrorMessage(error) });
    return null;
  });
  if (r) {
    await stage('main-database references', result, async () => {
      result.holders = rewriteMainDbReferences(requireMainDb('Settling legacy file references'), r, stepsInUnitsOn('main', 'Settling legacy file references'));
    });
    await stage('project backgrounds', result, () => rewriteProjectBackgrounds(repos, r, result));
    await stage('item pictures', result, () => rewriteItemPictures(itemMounts, r, result));
  }

  if (!sameData()) {
    logger.info('The data was replaced while stored-file references were settled; not recorded as done');
  } else if (result.errors === 0) {
    await markFileReferenceRetargetDone();
    await markFileReferenceSweepArchiveDone();
    result.done = true;
  }
  if (result.archivedNotFiled > 0) {
    startupState.addMigrationWarning(
      `${result.archivedNotFiled} older file(s), discovered in a safety-net folder beneath files/_general, declined to be ` +
      'carried into a document store on this occasion. The House will make the attempt again at the next start; ' +
      'the particulars are set down in the log.',
    );
  }
  logger.info('Stored-file references settled', {
    filed: result.filed,
    foundInStore: result.foundInStore,
    alreadyFiled: result.alreadyFiled,
    noBytes: result.noBytes,
    recoveredFromArchive: result.recoveredFromArchive,
    archivedNotFiled: result.archivedNotFiled,
    projectFallbacks: result.projectFallbacks,
    straysLeft: result.straysLeft,
    referencesRewritten: result.holders.reduce((sum, h) => sum + h.rewritten, 0),
    projectsUpdated: result.projectsUpdated,
    itemsUpdated: result.itemsUpdated,
    archivedVaultsSkipped: result.archivedVaultsSkipped,
    folderStoresSkipped: result.folderStoresSkipped,
    errors: result.errors,
    archivesOnly,
    done: result.done,
  });
  return result;
}
