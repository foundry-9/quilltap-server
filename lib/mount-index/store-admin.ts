/**
 * Store administration: what may be done to a document store as a whole.
 *
 * Creating a store, changing its settings, scanning it, and moving its bytes
 * between a folder on disk and the database each have rules about when they
 * are allowed and in what order their steps run. Those rules live here; the
 * routes under `/api/v1/mount-points` parse a request, call one of these
 * functions and map a {@link StoreAdminError} to a status
 * (`lib/api/store-admin-failure.ts`).
 *
 * Parent process only: conversions and scans write the mount index directly.
 *
 * @module mount-index/store-admin
 */

import { createServiceLogger } from '@/lib/logging/create-logger';
import { publicErrorMessage } from '@/lib/public-error-text';
import { getRepositories } from '@/lib/repositories/factory';
import { publishRealtime } from '@/lib/realtime/bus';
import { scaffoldCharacterMount } from '@/lib/characters/vault/scaffold';
import { MountPointNameTakenError } from '@/lib/database/repositories/doc-mount-points.repository';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import { checkBasePathAvailability } from './base-path-availability';
import { deriveMountCapabilities } from './capabilities';
import {
  adoptDiskAsSource,
  ConvertIncompleteError,
  convertMountPointToDatabase,
  DeconvertIncompleteError,
  validateDeconvertTarget,
  writeStoreToDirectory,
  type ConvertResult,
  type DeconvertResult,
} from './conversion';
import { deleteStoreCascade, StoreBusyError, type StoreCascadeDeleteCounts } from './delete-store-cascade';
import { enqueueEmbeddingJobsForMountPoint } from './embedding-scheduler';
import { scanMountPoint, type ScanResult } from './scanner';
import { attachMountPoint, detachMountPoint, refreshMountPoint } from './watcher';
import { getErrorMessage } from '@/lib/error-utils';
import { linkedAlbumFolder } from '@/lib/photos/album-places';
import { PHOTOS_FOLDER } from '@/lib/photos/photos-paths';
import { classifyMountOrThrow } from './reach';
import { fixedFolderOf } from './tier-item-folders';

const logger = createServiceLogger('MountIndex:StoreAdmin');

/**
 * Why a store operation was refused:
 *  - `NOT_FOUND`   no such store
 *  - `INVALID`     the request cannot apply to this store (wrong kind, bad target)
 *  - `CONFLICT`    the store's present state forbids it (a name taken, a vault's
 *                  type, another operation in flight)
 *  - `UNAVAILABLE` the store's folder cannot be reached
 *  - `INCOMPLETE`  a conversion stopped part-way; the store kept its kind
 */
export type StoreAdminErrorCode = 'NOT_FOUND' | 'INVALID' | 'CONFLICT' | 'UNAVAILABLE' | 'INCOMPLETE';

/** A store operation the operator can act on; anything else thrown here is a fault. */
export class StoreAdminError extends Error {
  constructor(
    message: string,
    public readonly code: StoreAdminErrorCode,
  ) {
    super(message);
    this.name = 'StoreAdminError';
  }
}

type MountType = DocMountPoint['mountType'];

function isDatabaseBacked(mountType: MountType): boolean {
  return mountType === 'database';
}

async function loadStore(id: string): Promise<DocMountPoint> {
  const mountPoint = await getRepositories().docMountPoints.findById(id);
  if (!mountPoint) throw new StoreAdminError('Mount point not found', 'NOT_FOUND');
  return mountPoint;
}

function nameTakenMessage(holderName: string): string {
  return `A document store named "${holderName}" already exists. Names are matched without regard to case — please choose a different name.`;
}

/** Start, restart or stop the store's watcher; a failure is logged, never thrown. */
function settleWatcher(mountPoint: DocMountPoint, why: string): void {
  refreshMountPoint(mountPoint).catch((err) => {
    logger.warn('Failed to refresh watcher', {
      mountPointId: mountPoint.id,
      why,
      error: getErrorMessage(err),
    });
  });
}

// ============================================================================
// Create
// ============================================================================

export interface CreateStoreInput {
  name: string;
  basePath: string;
  mountType: MountType;
  storeType: DocMountPoint['storeType'];
  includePatterns?: string[];
  excludePatterns?: string[];
  enabled: boolean;
}

/** Patterns a store gets when its creator names none. */
const DEFAULT_INCLUDE_PATTERNS = ['*.md', '*.txt', '*.pdf', '*.docx'];
const DEFAULT_EXCLUDE_PATTERNS = ['.git', 'node_modules', '.obsidian', '.trash'];

/**
 * Create a store. A folder that is not reachable does not stop it (the path
 * may belong to a drive that is not mounted yet); `warning` says so.
 */
export async function createStore(
  input: CreateStoreInput,
): Promise<{ mountPoint: DocMountPoint; warning?: string }> {
  const repos = getRepositories();

  // Document-store names form one case-insensitive namespace: no store may
  // share a name with a peer, even in a different casing.
  const clash = await repos.docMountPoints.findNameHolder(input.name, null);
  if (clash) {
    logger.warn('Rejected duplicate mount point name', { name: input.name, clashesWith: clash.id });
    throw new StoreAdminError(nameTakenMessage(clash.name), 'CONFLICT');
  }

  let mountPoint: DocMountPoint;
  try {
    mountPoint = await repos.docMountPoints.create({
      name: input.name,
      basePath: input.basePath,
      mountType: input.mountType,
      storeType: input.storeType,
      includePatterns: input.includePatterns ?? DEFAULT_INCLUDE_PATTERNS,
      excludePatterns: input.excludePatterns ?? DEFAULT_EXCLUDE_PATTERNS,
      enabled: input.enabled,
      lastScannedAt: null,
      scanStatus: 'idle',
      lastScanError: null,
      conversionStatus: 'idle',
      conversionError: null,
      fileCount: 0,
      chunkCount: 0,
      totalSizeBytes: 0,
    });
  } catch (err) {
    // Another store took the name between the check above and the write.
    if (err instanceof MountPointNameTakenError) throw new StoreAdminError(err.message, 'CONFLICT');
    throw err;
  }

  // Database-backed stores have no basePath to verify.
  let warning: string | undefined;
  if (!isDatabaseBacked(input.mountType)) {
    const availability = await checkBasePathAvailability(input.basePath);
    if (!availability.available) {
      warning = `${availability.message} The store was created, but scanning will fail until the path is reachable.`;
      logger.warn('Base path not accessible for a new store', {
        basePath: input.basePath,
        mountPointId: mountPoint.id,
        reason: availability.reason,
        containerized: availability.containerized,
      });
    }
  }

  logger.info('Mount point created', {
    mountPointId: mountPoint.id,
    name: mountPoint.name,
    basePath: mountPoint.basePath,
  });

  // Scaffold after creation so the mount ID exists.
  if (mountPoint.storeType === 'character' && isDatabaseBacked(mountPoint.mountType)) {
    await scaffoldCharacterMount(mountPoint.id).catch((err) => {
      logger.warn('Character scaffold failed', {
        mountPointId: mountPoint.id,
        error: getErrorMessage(err),
      });
    });
  }

  attachMountPoint(mountPoint).catch((err) => {
    logger.warn('Failed to attach watcher for new mount point', {
      mountPointId: mountPoint.id,
      error: getErrorMessage(err),
    });
  });

  return warning ? { mountPoint, warning } : { mountPoint };
}

// ============================================================================
// Update
// ============================================================================

export interface StoreUpdate {
  name?: string;
  basePath?: string;
  mountType?: MountType;
  storeType?: DocMountPoint['storeType'];
  includePatterns?: string[];
  excludePatterns?: string[];
  enabled?: boolean;
}

/**
 * Change a store's settings.
 *
 * Refused: renaming or retyping a live character vault (it is named after its
 * character and must stay a database-backed character store, #169); taking a
 * name another store holds; and changing where the bytes live. The last is not
 * a setting: a store's documents are either in its folder or in the database,
 * and only {@link convertStoreToDatabase} and
 * {@link deconvertStoreToFilesystem} move them. Relabelling the store without
 * moving them leaves an index that describes files which are not there, and
 * the next scan deletes it.
 */
export async function updateStore(id: string, patch: StoreUpdate): Promise<DocMountPoint> {
  const repos = getRepositories();
  const existing = await loadStore(id);

  const renames = patch.name !== undefined && patch.name !== existing.name;
  const retypes =
    (patch.storeType !== undefined && patch.storeType !== existing.storeType) ||
    (patch.mountType !== undefined && patch.mountType !== existing.mountType);

  if (renames || retypes) {
    const owner = await repos.characters.findByStorePointerRaw(id);
    if (owner) {
      logger.warn('Rejected rename/retype of a live character vault', {
        mountPointId: id,
        characterId: owner.id,
        renames,
        retypes,
      });
      throw new StoreAdminError(
        renames
          ? `This vault belongs to ${owner.name} and is named after them. Rename the character to rename the vault.`
          : `This vault belongs to ${owner.name}; its store type and mount type cannot be changed.`,
        'CONFLICT',
      );
    }
  }

  if (
    patch.mountType !== undefined &&
    isDatabaseBacked(patch.mountType) !== isDatabaseBacked(existing.mountType)
  ) {
    logger.warn('Rejected a mount type change that would relabel a store without moving its documents', {
      mountPointId: id,
      from: existing.mountType,
      to: patch.mountType,
    });
    throw new StoreAdminError(
      isDatabaseBacked(existing.mountType)
        ? 'This store keeps its documents in the database. Use Deconvert to write them out to a folder; changing the type here would not move them.'
        : 'This store keeps its documents in a folder. Use Convert to move them into the database; changing the type here would not move them.',
      'CONFLICT',
    );
  }

  // Renames stay inside the case-insensitive name namespace.
  if (patch.name !== undefined) {
    const clash = await repos.docMountPoints.findNameHolder(patch.name, id);
    if (clash) {
      logger.warn('Rejected duplicate mount point rename', {
        mountPointId: id,
        name: patch.name,
        clashesWith: clash.id,
      });
      throw new StoreAdminError(nameTakenMessage(clash.name), 'CONFLICT');
    }
  }

  let updated: DocMountPoint | null;
  try {
    updated = await repos.docMountPoints.update(id, patch);
  } catch (err) {
    // Another store took the name between the check above and the write.
    if (err instanceof MountPointNameTakenError) throw new StoreAdminError(err.message, 'CONFLICT');
    throw err;
  }
  if (!updated) throw new Error(`Mount point ${id} could not be updated`);

  logger.info('Mount point updated', {
    mountPointId: id,
    name: updated.name,
    ...(renames ? { renamedFrom: existing.name } : {}),
  });

  // A rename changes what every open store list, picker and document pane
  // shows; tell them to re-read. Nothing that points AT the store needs
  // rewriting: open documents, links and settings hold its id, and an
  // address written under the old name still resolves (`matchStoreRef`).
  if (renames) publishRealtime('mountPoints');

  // Scaffold preset structure when storeType is flipped to 'character' on a
  // database-backed store. Missing-only — existing files are not touched.
  if (
    existing.storeType !== 'character' &&
    updated.storeType === 'character' &&
    isDatabaseBacked(updated.mountType)
  ) {
    await scaffoldCharacterMount(id).catch((err) => {
      logger.warn('Character scaffold failed after flip', {
        mountPointId: id,
        error: getErrorMessage(err),
      });
    });
  }

  // basePath / pattern / enabled changes take effect in the watcher.
  settleWatcher(updated, 'update');
  return updated;
}

// ============================================================================
// Delete
// ============================================================================

/**
 * Delete a store and everything in it: the watcher is stopped, then
 * {@link deleteStoreCascade} removes its index, content and links in one
 * transaction.
 *
 * Refused while a conversion or a scan holds the store (either would go on
 * writing links and content for a store that is no longer there), and for a
 * live character vault (its character reads through it; delete the character
 * to delete the vault).
 */
export async function deleteStore(id: string): Promise<{ name: string; deleted: StoreCascadeDeleteCounts }> {
  const repos = getRepositories();
  const existing = await loadStore(id);

  if (isMidConversion(existing)) {
    throw new StoreAdminError(new StoreBusyError(id, 'conversion').message, 'CONFLICT');
  }
  if (existing.scanStatus === 'scanning') {
    throw new StoreAdminError(new StoreBusyError(id, 'scan').message, 'CONFLICT');
  }
  const owner = await repos.characters.findByStorePointerRaw(id);
  if (owner) {
    logger.warn('Rejected deletion of a live character vault', { mountPointId: id, characterId: owner.id });
    throw new StoreAdminError(
      `This vault belongs to ${owner.name}. Delete the character to delete the vault.`,
      'CONFLICT',
    );
  }

  // Stop the watcher before tearing down the database records.
  await detachMountPoint(id).catch((err) => {
    logger.warn('Failed to detach watcher before delete', {
      mountPointId: id,
      error: getErrorMessage(err),
    });
  });

  // The checks above read a snapshot, and the detach awaited: a conversion
  // or a scan may have claimed the store since. The cascade checks again in
  // the transaction that deletes, where no claim can slip in.
  let deleted: StoreCascadeDeleteCounts;
  try {
    deleted = deleteStoreCascade(id, { refuseWhileBusy: true });
  } catch (err) {
    if (err instanceof StoreBusyError) {
      logger.debug('Delete refused: the store was claimed while its watcher stopped', {
        mountPointId: id,
        busyWith: err.busyWith,
      });
      // The store stays, and so does its watcher, unless a conversion now
      // holds it (a conversion settles the watcher itself).
      const now = await repos.docMountPoints.findById(id);
      if (now && !isMidConversion(now)) settleWatcher(now, 'delete refused');
      throw new StoreAdminError(err.message, 'CONFLICT');
    }
    throw err;
  }
  logger.info('Mount point deleted', { mountPointId: id, name: existing.name, ...deleted });
  return { name: existing.name, deleted };
}

// ============================================================================
// Scan
// ============================================================================

/**
 * Scan one store now and queue embeddings for what it found. Refused while a
 * conversion is moving the store's bytes or another scan of it is running
 * (the claim is one compare-and-set, `docMountPoints.beginScan`, so two
 * requests that arrive together cannot both run), and when its folder cannot
 * be reached (the index is left as it is).
 */
export async function scanStore(
  id: string,
): Promise<{ scanResult: ScanResult; embeddingJobsEnqueued: number }> {
  const mountPoint = await loadStore(id);
  if (isMidConversion(mountPoint)) {
    throw new StoreAdminError(SCAN_REFUSED_CONVERTING, 'CONFLICT');
  }
  if (mountPoint.scanStatus === 'scanning') {
    throw new StoreAdminError(SCAN_REFUSED_SCANNING, 'CONFLICT');
  }

  // The checks above read a snapshot; the claim is what decides. Of two
  // requests that both passed them, one takes the store and the other is
  // refused here.
  if (!(await getRepositories().docMountPoints.beginScan(id))) {
    const now = await loadStore(id);
    logger.debug('Scan refused: the store was claimed by another operation', {
      mountPointId: id,
      scanStatus: now.scanStatus,
      conversionStatus: now.conversionStatus,
    });
    throw new StoreAdminError(isMidConversion(now) ? SCAN_REFUSED_CONVERTING : SCAN_REFUSED_SCANNING, 'CONFLICT');
  }
  logger.debug('Scan claimed the store', { mountPointId: id });

  // The scanner settles the status on every path it handles (idle when it
  // finishes, error when it cannot); a throw it did not handle must not leave
  // the claim standing.
  let scanResult: ScanResult;
  try {
    scanResult = await scanMountPoint(mountPoint, { claimed: true });
  } catch (err) {
    const message = getErrorMessage(err);
    logger.warn('Scan threw after claiming the store; releasing the claim', { mountPointId: id, error: message });
    await getRepositories().docMountPoints.updateScanStatus(id, 'error', publicErrorMessage(err));
    throw err;
  }
  if (scanResult.unavailable) {
    throw new StoreAdminError(scanResult.unavailable, 'UNAVAILABLE');
  }

  logger.info('Scan completed', {
    mountPointId: id,
    name: mountPoint.name,
    filesScanned: scanResult.filesScanned,
    filesNew: scanResult.filesNew,
    filesModified: scanResult.filesModified,
    filesDeleted: scanResult.filesDeleted,
    filesInCloud: scanResult.filesInCloud,
    chunksCreated: scanResult.chunksCreated,
    errors: scanResult.errors.length,
  });

  const embeddingJobsEnqueued = await enqueueEmbeddingJobsForMountPoint(id);
  return { scanResult, embeddingJobsEnqueued };
}

// ============================================================================
// Convert / Deconvert
// ============================================================================

const SCAN_REFUSED_CONVERTING = 'A conversion is in progress for this mount point; scan it once that has finished';
const SCAN_REFUSED_SCANNING = 'This mount point is already being scanned';

function isMidConversion(mountPoint: DocMountPoint): boolean {
  return mountPoint.conversionStatus === 'converting' || mountPoint.conversionStatus === 'deconverting';
}

/** The one guard both conversions pass: {@link deriveMountCapabilities}'s `canConvert`. */
function assertMayConvert(mountPoint: DocMountPoint): void {
  if (isMidConversion(mountPoint)) {
    throw new StoreAdminError('A conversion is already in progress for this mount point', 'CONFLICT');
  }
  if (!deriveMountCapabilities(mountPoint).canConvert) {
    throw new StoreAdminError(
      mountPoint.enabled
        ? 'This mount point is being scanned; convert it once the scan has finished'
        : 'This mount point is disabled; enable it before converting',
      'CONFLICT',
    );
  }
}

/**
 * Take the store for a conversion, or refuse with `CONFLICT`.
 *
 * {@link assertMayConvert} reads a snapshot and gives the operator the reason;
 * the claim (`docMountPoints.beginConversion`, one compare-and-set) is what
 * decides. Of two requests that both passed the check, one takes the store
 * and the other is refused here. Nothing is left to undo on a refusal.
 */
async function claimForConversion(id: string, status: 'converting' | 'deconverting'): Promise<void> {
  if (await getRepositories().docMountPoints.beginConversion(id, status)) {
    logger.debug('Conversion claimed the store', { mountPointId: id, status });
    return;
  }
  const now = await loadStore(id);
  logger.debug('Conversion refused: the store was claimed by another operation', {
    mountPointId: id,
    wanted: status,
    conversionStatus: now.conversionStatus,
    scanStatus: now.scanStatus,
  });
  throw new StoreAdminError(
    now.scanStatus === 'scanning' && !isMidConversion(now)
      ? 'This mount point is being scanned; convert it once the scan has finished'
      : 'A conversion is already in progress for this mount point',
    'CONFLICT',
  );
}

/**
 * Move a folder-backed store's documents into the database. The files on
 * disk are left where they are.
 */
export async function convertStoreToDatabase(
  id: string,
): Promise<{ mountPoint: DocMountPoint | null; convertResult: ConvertResult; previousBasePath: string }> {
  const repos = getRepositories();
  const mountPoint = await loadStore(id);
  if (isDatabaseBacked(mountPoint.mountType)) {
    throw new StoreAdminError(
      `Mount point is already database-backed (mountType=${mountPoint.mountType})`,
      'INVALID',
    );
  }
  assertMayConvert(mountPoint);

  await claimForConversion(id, 'converting');

  // Everything after the claim is inside the try, so no failure leaves the
  // store marked as converting.
  try {
    // Stop the watcher so it doesn't react to the store changing kind;
    // database-backed stores have no filesystem to watch.
    await detachMountPoint(id).catch((err) => {
      logger.warn('Failed to detach watcher before convert', {
        mountPointId: id,
        error: getErrorMessage(err),
      });
    });

    // The database holds each file at its own path only, so a document open
    // through a symbolic link takes that path. Asked while the links can be read.
    const { openDocumentsBeforeMove, sweepChatDocumentsAfterConversion } = await import('@/lib/documents/core');
    const before = await openDocumentsBeforeMove({ scope: 'document_store', mountPoint: id, mountPointId: id, folderPath: '' });
    // Likewise where the album really is: `photos` may be a link, and the
    // database has no links (#1158).
    const linkedAlbum = await linkedAlbumFolder(mountPoint);
    const convertResult = await convertMountPointToDatabase(mountPoint);
    await repos.docMountPoints.update(id, { mountType: 'database', basePath: '' });
    await sweepChatDocumentsAfterConversion({ mountPointId: id, before });
    await repos.docMountPoints.updateConversionStatus(id, 'idle');
    if (linkedAlbum !== null) await refileLinkedAlbum(id, linkedAlbum);

    logger.info('Convert completed', {
      mountPointId: id,
      name: mountPoint.name,
      filesMigrated: convertResult.filesMigrated,
      documentsWritten: convertResult.documentsWritten,
      blobsWritten: convertResult.blobsWritten,
      filesSkipped: convertResult.filesSkipped,
      errors: convertResult.errors.length,
    });

    return {
      mountPoint: await repos.docMountPoints.findById(id),
      convertResult,
      previousBasePath: mountPoint.basePath,
    };
  } catch (err) {
    const message = publicErrorMessage(err);
    logger.warn('A store conversion failed', { mountPointId: id, error: getErrorMessage(err) });
    await repos.docMountPoints.updateConversionStatus(id, 'error', message);
    // Best-effort: re-attach the watcher so a partially-converted store still
    // picks up on-disk changes until the operator retries.
    settleWatcher(mountPoint, 'convert failed');
    if (err instanceof ConvertIncompleteError) {
      // The store stays folder-backed: a file not in the database would have
      // nowhere to be read from once it switched.
      throw new StoreAdminError(message, 'INCOMPLETE');
    }
    throw err;
  }
}

/**
 * Put the folder a store's `photos` link led to at `photos/`, once the store is
 * in the database, where an album is only ever the `photos/` folder. Runs after
 * the store is idle again: a store that is converting refuses writes.
 *
 * A folder that is, or lies under, a fixed folder of an owned store (`Atlas/`,
 * `Wardrobe/`, …, `Tools/`, `Themes/`: `fixedFolderOf`) stays where it is: what
 * is in it is read from there by name, and moved to `photos/` the store's Atlas
 * or its custom tools would be gone (#1164). Search & Replace knows such a
 * folder by the same list. The names mean nothing in a store that belongs to no
 * one, and there it moves; whose the store is is read strictly
 * (`classifyMountOrThrow`), so an owner that could not be read is not "no one",
 * and the folder stays.
 *
 * Best-effort. The conversion is already whole, and a store whose folder could
 * not be renamed has every file it had; the person can rename the folder.
 */
async function refileLinkedAlbum(mountPointId: string, linkedAlbum: string): Promise<void> {
  try {
    const fixed = fixedFolderOf(linkedAlbum);
    if (fixed !== null && (await classifyMountOrThrow(mountPointId)) !== null) {
      logger.info('The folder a photos link led to is one its owner reads by name; it stays where it is', {
        mountPointId, linkedAlbum, fixed,
      });
      return;
    }
    const { folderExists, moveFolder } = await import('./folder-ops');
    if (!(await folderExists({ mountPointId, relativePath: linkedAlbum }))) {
      logger.debug('The folder a photos link led to came over empty; no album to re-file', { mountPointId, linkedAlbum });
      return;
    }
    // The door for a folder move: it carries the folder's files, their index
    // and the documents open on them.
    await moveFolder({ mountPointId, fromPath: linkedAlbum, toPath: PHOTOS_FOLDER });
    logger.info('Re-filed the album a photos link led to under photos/', { mountPointId, from: linkedAlbum });
  } catch (err) {
    logger.warn('Could not re-file the album a photos link led to; its pictures stay where they were', {
      mountPointId, linkedAlbum, error: getErrorMessage(err),
    });
  }
}

/**
 * Write a database-backed store's documents out to `targetPath` and make that
 * folder the store.
 *
 * Order matters. Every file is written first, and a single failure stops
 * there with the database untouched ({@link DeconvertIncompleteError}). Only
 * then does the store become folder-backed; its links are re-pointed at the
 * files (keeping their chunks and embeddings); a scan settles the index
 * against the disk; and the database payloads nothing links any more are
 * collected. A stop between any two of those leaves a store whose folder is
 * whole and whose next scan finishes the job.
 */
export async function deconvertStoreToFilesystem(
  id: string,
  targetPath: string,
): Promise<{ mountPoint: DocMountPoint; deconvertResult: DeconvertResult; scanResult: ScanResult }> {
  const repos = getRepositories();
  const mountPoint = await loadStore(id);
  if (!isDatabaseBacked(mountPoint.mountType)) {
    throw new StoreAdminError(
      `Mount point is not database-backed (mountType=${mountPoint.mountType}); nothing to deconvert`,
      'INVALID',
    );
  }
  assertMayConvert(mountPoint);

  // The target is checked before the store is claimed, so a bad target has
  // no claim to release. The await costs nothing: the claim below is atomic,
  // whatever happened while the target was being looked at.
  try {
    await validateDeconvertTarget(targetPath);
  } catch (err) {
    throw new StoreAdminError(getErrorMessage(err), 'INVALID');
  }

  await claimForConversion(id, 'deconverting');

  try {
    const deconvertResult = await writeStoreToDirectory(mountPoint, targetPath);

    const updated = await repos.docMountPoints.update(id, { mountType: 'filesystem', basePath: targetPath });
    if (!updated) throw new Error(`Mount point ${id} could not be updated after its files were written`);

    const adopted = await adoptDiskAsSource(updated);
    const scanResult = await scanMountPoint(updated);
    const embeddingJobsEnqueued = await enqueueEmbeddingJobsForMountPoint(id);
    const payloadsCollected = await repos.docMountFileLinks.sweepOrphanedFiles();

    await repos.docMountPoints.updateConversionStatus(id, 'idle');
    // Live edits on disk now flow back into the index.
    settleWatcher(updated, 'deconvert');

    logger.info('Deconvert completed', {
      mountPointId: id,
      name: mountPoint.name,
      targetPath,
      filesWritten: deconvertResult.filesWritten,
      blobsWritten: deconvertResult.blobsWritten,
      bytesWritten: deconvertResult.bytesWritten,
      linksAdopted: adopted.linksAdopted,
      linksLeft: adopted.linksLeft,
      linksKeptInDatabase: adopted.linksKeptInDatabase,
      payloadsCollected,
      embeddingJobsEnqueued,
    });

    return {
      mountPoint: (await repos.docMountPoints.findById(id)) ?? updated,
      deconvertResult,
      scanResult,
    };
  } catch (err) {
    const message = publicErrorMessage(err);
    logger.warn('A store conversion failed', { mountPointId: id, error: getErrorMessage(err) });
    await repos.docMountPoints.updateConversionStatus(id, 'error', message);
    if (err instanceof DeconvertIncompleteError) {
      throw new StoreAdminError(message, 'INCOMPLETE');
    }
    throw err;
  }
}

// ============================================================================
// Start-up
// ============================================================================

/**
 * Clear the "in progress" marks a previous run left behind.
 *
 * A conversion and a scan each record that they are running and clear the
 * record when they finish. A process that stops in between never clears it,
 * and the record then refuses every later conversion and sync of that store.
 * Nothing is in progress when the server starts, so any such record is stale:
 * an interrupted conversion becomes an error the operator can read and retry,
 * and an interrupted scan goes back to idle (the boot scan runs next).
 *
 * @returns how many stores were changed
 */
export async function settleInterruptedStoreWork(): Promise<number> {
  const repos = getRepositories();
  const stores = await repos.docMountPoints.findAll();
  let settled = 0;

  for (const store of stores) {
    const wasConverting = isMidConversion(store);
    const wasScanning = store.scanStatus === 'scanning';
    if (!wasConverting && !wasScanning) continue;

    if (wasConverting) {
      await repos.docMountPoints.updateConversionStatus(
        store.id,
        'error',
        'Quilltap stopped while this store was being converted. Check the store, then run the conversion again if it is still wanted.',
      );
    }
    if (wasScanning) {
      await repos.docMountPoints.updateScanStatus(store.id, 'idle');
    }
    settled++;
    logger.warn('Cleared an in-progress mark left by a previous run', {
      mountPointId: store.id,
      name: store.name,
      conversionStatus: wasConverting ? store.conversionStatus : undefined,
      wasScanning,
    });
  }

  logger.debug('Checked stores for work interrupted by a previous run', { stores: stores.length, settled });
  return settled;
}
