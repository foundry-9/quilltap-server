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
import { runDetached } from '@/lib/process/stoppable-runs';
import { scaffoldCharacterMount } from '@/lib/characters/vault/scaffold';
import { MountPointNameTakenError } from '@/lib/database/repositories/doc-mount-points.repository';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { readOr } from '@/lib/database/repositories/read-or';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import { settleOwedRemovals } from '@/lib/file-storage/settle-removals';
import { backfillUploadBlobText } from './backfill-upload-blob-text';
import { checkBasePathAvailability } from './base-path-availability';
import { builtInStoreName, replaceDeletedBuiltInStore } from './built-in-stores';
import { isStoreBeingBuilt } from './store-builds';
import { deriveMountCapabilities, storeIsFrozen, storeWriteRefusal } from './capabilities';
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
import { settleConvertedEntries } from './converted-entries';
import { databaseOnlyReason } from './deconvert-rule';
import { deleteStoreCascade, StoreBusyError, type StoreCascadeDeleteCounts } from './delete-store-cascade';
import { enqueueEmbeddingJobsForMountPoint } from './embedding-scheduler';
import { scanMountPoint, type ScanResult } from './scanner';
import { attachMountPoint, detachMountPoint, refreshMountPoint, WatcherStillWorkingError } from './watcher';
import { DomainError, type RefusalStatus } from '@/lib/domain-error';
import { getErrorMessage } from '@/lib/error-utils';
import { linkedAlbumFolder } from '@/lib/photos/album-places';
import { PHOTOS_FOLDER } from '@/lib/photos/photos-paths';
import { classifyMountOrThrow } from './reach';
import { holdersOfStore, nameHolders, type StoreHolder } from './store-holders';
import { fixedFolderOf } from './tier-item-folders';
import { stillThere } from '@/lib/database/repository-errors';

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

const REFUSAL_STATUS: Record<StoreAdminErrorCode, RefusalStatus> = {
  NOT_FOUND: 404,
  INVALID: 400,
  CONFLICT: 409,
  UNAVAILABLE: 409,
  // The store is whole and the request was well-formed, but the server could
  // not carry it out (a disk that would not take every file).
  INCOMPLETE: 500,
};

/** A store operation the operator can act on; anything else thrown here is a fault. */
export class StoreAdminError extends DomainError {
  constructor(
    message: string,
    public readonly code: StoreAdminErrorCode,
  ) {
    super(message, { status: REFUSAL_STATUS[code], code });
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

/**
 * The refusal to change or delete the vault of these characters, all of them named.
 * `rest` is what follows the names, by whether there are several. A character whose
 * record is damaged is in no list, so the refusal says what can be done instead.
 */
async function vaultRefusal(owners: readonly StoreHolder[], rest: (several: boolean) => string): Promise<StoreAdminError> {
  const { label, damagedIds } = await nameHolders(owners);
  const requests = damagedIds.map((id) => `DELETE /api/v1/characters/${id}`).join(' and ');
  const remove = damagedIds.length > 1
    ? 'delete the characters, with their memories, by sending the requests'
    : 'delete the character, with its memories, by sending the request';
  return new StoreAdminError(
    damagedIds.length > 0
      ? `This vault belongs to ${label}. A character whose record is damaged is missing from the list of characters. Restore a backup from before the damage, or ${remove} ${requests}. Then try again.`
      : `This vault belongs to ${label}${rest(owners.length > 1)}`,
    'CONFLICT',
  );
}

function nameTakenMessage(holderName: string): string {
  return `A document store named "${holderName}" already exists. Names are matched without regard to case — please choose a different name.`;
}

/**
 * Start, restart or stop the store's watcher, as its row says by the time its
 * turn comes; a failure is logged, never thrown.
 */
function settleWatcher(mountPointId: string, why: string): void {
  refreshMountPoint(mountPointId).catch((err) => {
    logger.warn('Failed to refresh watcher', {
      mountPointId,
      why,
      error: getErrorMessage(err),
    });
  });
}

/**
 * Scan a folder store that has just been opened: made, or unfrozen. A scan that has
 * finished is what says that the folder was looked at (`storeOutOfSight`), and it
 * finds what changed there while the store was frozen. Behind the answer, through
 * {@link scanStore}, which refuses a store that something else holds by then.
 */
function scanWhenOpened(mountPoint: Pick<DocMountPoint, 'id' | 'mountType'>): void {
  if (isDatabaseBacked(mountPoint.mountType)) return;
  logger.debug('A folder store was opened; it is scanned', { mountPointId: mountPoint.id });
  runDetached('scan-of-opened-store', async () => {
    try {
      await scanStore(mountPoint.id);
    } finally {
      // It may be read from now on, or says why not.
      publishRealtime('mountPoints');
    }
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
 * may belong to a drive that is not mounted yet); `warning` says so. A folder that
 * is there is scanned at once, behind the answer.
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

  attachMountPoint(mountPoint.id).catch((err) => {
    logger.warn('Failed to attach watcher for new mount point', {
      mountPointId: mountPoint.id,
      error: getErrorMessage(err),
    });
  });
  if (!warning && !storeIsFrozen(mountPoint)) scanWhenOpened(mountPoint);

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
 * Refused: changing the folder, the type, the patterns or `enabled` while a
 * conversion holds the store (it goes by them to its end, and the watcher this
 * would start would outlive the folder); renaming or retyping a live character
 * vault (it is named after its character and must stay a database-backed
 * character store, #169); freezing one of the three built-in stores
 * (`built-in-stores.ts`; one that is frozen already may be changed, and
 * unfrozen); taking a name another store holds; and changing
 * where the bytes live. The last is not a setting: a store's documents are
 * either in its folder or in the database, and only
 * {@link convertStoreToDatabase} and {@link deconvertStoreToFilesystem} move
 * them. Relabelling the store without moving them leaves an index that
 * describes files which are not there, and the next scan deletes it.
 */
export async function updateStore(id: string, patch: StoreUpdate): Promise<DocMountPoint> {
  const repos = getRepositories();
  const existing = await loadStore(id);

  // What a conversion goes by, apart from the name and the store type, which it does not.
  const { name: _name, storeType: _storeType, ...settings } = patch;
  const changesSettings = Object.values(settings).some((value) => value !== undefined);
  if (changesSettings && isMidConversion(existing)) {
    logger.debug('Settings change refused: a conversion holds the store', { mountPointId: id, settings: Object.keys(settings) });
    throw new StoreAdminError(SETTINGS_REFUSED_CONVERTING, 'CONFLICT');
  }

  if (patch.enabled === false && !storeIsFrozen(existing)) {
    const builtIn = builtInStoreName(id);
    if (builtIn) {
      logger.warn('Refused to freeze a built-in store', { mountPointId: id, builtIn });
      throw new StoreAdminError(
        `"${existing.name}" cannot be frozen: it is one of the stores that Quilltap keeps its own records in (${builtIn}).`,
        'CONFLICT',
      );
    }
  }

  const renames = patch.name !== undefined && patch.name !== existing.name;
  const retypes =
    (patch.storeType !== undefined && patch.storeType !== existing.storeType) ||
    (patch.mountType !== undefined && patch.mountType !== existing.mountType);

  if (renames || retypes) {
    const owners = await holdersOfStore(id, ['character']);
    if (owners.length > 0) {
      logger.warn('Rejected rename/retype of a live character vault', {
        mountPointId: id,
        characterIds: owners.map((owner) => owner.id),
        renames,
        retypes,
      });
      throw await vaultRefusal(
        owners,
        (several) => !renames
          ? '; its store type and mount type cannot be changed.'
          : several
            ? ' and is named after one of them. Rename that character to rename the vault.'
            : ' and is named after them. Rename the character to rename the vault.',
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
    // Deconvert is no way out for a store it would refuse.
    if (isDatabaseBacked(existing.mountType)) await assertMayLeaveDatabase(id);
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

  // The checks above read a snapshot; this write is what decides. It is one
  // change: a name taken or a store claimed since then leaves all of it as it was.
  let written: boolean;
  try {
    written = await repos.docMountPoints.updateSettingsUnlessConverting(id, patch);
  } catch (err) {
    if (err instanceof MountPointNameTakenError) throw new StoreAdminError(err.message, 'CONFLICT');
    throw err;
  }
  if (!written) {
    await loadStore(id);
    logger.debug('Settings change refused: a conversion claimed the store', { mountPointId: id });
    throw new StoreAdminError(SETTINGS_REFUSED_CONVERTING, 'CONFLICT');
  }

  // From here the change stands, whatever the rest does. basePath / pattern /
  // enabled changes take effect in the watcher; a rename does not concern it,
  // and a restart would drop the events it is holding.
  if (changesSettings) settleWatcher(id, 'update');
  // While it was off, no scan reached a folder store, and the pass over uploads and
  // pictures left it out, which no scan reaches. Behind the answer.
  if (patch.enabled === true && storeIsFrozen(existing)) {
    logger.debug('The store was unfrozen; its uploads and pictures are looked at', { mountPointId: id });
    scanWhenOpened(existing);
    runDetached('store-uploads-when-switched-on', () => backfillUploadBlobText({ mountPointId: id }));
    // And what was to go from it while it was frozen: a deleted chat's summary, the id
    // of a deleted tag or project. It does not wait for the scan (`settle-removals.ts`).
    runDetached('removals-when-unfrozen', settleOwedRemovals);
  }

  // A rename changes what every open store list, picker and document pane
  // shows; tell them to re-read. Nothing that points AT the store needs
  // rewriting: open documents, links and settings hold its id, and an
  // address written under the old name still resolves (`matchStoreRef`).
  // A store that was frozen or unfrozen is another place to save to, or none.
  const switches = patch.enabled !== undefined && patch.enabled !== existing.enabled;
  if (renames || switches) publishRealtime('mountPoints');

  const updated = await withStrictRepositoryFailures(() => loadStore(id));

  logger.info('Mount point updated', {
    mountPointId: id,
    name: updated.name,
    ...(renames ? { renamedFrom: existing.name } : {}),
  });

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

  return updated;
}

// ============================================================================
// Delete
// ============================================================================

/**
 * Refuse to delete a store that is a character's vault.
 *
 * @throws RepositoryReadError when whose it is cannot be read
 */
async function assertNoCharactersVault(id: string): Promise<void> {
  const owners = await holdersOfStore(id, ['character']);
  if (owners.length === 0) return;
  logger.warn('Rejected deletion of a live character vault', { mountPointId: id, characterIds: owners.map((owner) => owner.id) });
  throw await vaultRefusal(owners, (several) => `. Delete the character${several ? 's' : ''} to delete the vault.`);
}

/**
 * Delete a store and everything in it: the watcher is stopped, then
 * {@link deleteStoreCascade} removes its index, content and links in one
 * transaction.
 *
 * Refused while a conversion or a scan holds the store (either would go on
 * writing links and content for a store that is no longer there), and for a
 * live character vault (its character reads through it; delete the character
 * to delete the vault). An owner that cannot be read refuses it too.
 *
 * Quilltap General, Quilltap Uploads and Lantern Backgrounds come back empty at
 * once. When one could not be made again, `warning` says so; the delete stands.
 */
export async function deleteStore(
  id: string,
): Promise<{ name: string; deleted: StoreCascadeDeleteCounts; warning?: string }> {
  const existing = await loadStore(id);

  if (isMidConversion(existing)) {
    throw new StoreAdminError(new StoreBusyError(id, 'conversion').message, 'CONFLICT');
  }
  if (existing.scanStatus === 'scanning') {
    throw new StoreAdminError(new StoreBusyError(id, 'scan').message, 'CONFLICT');
  }
  await assertNoCharactersVault(id);

  // Stop the watcher before tearing down the database records.
  await detachMountPoint(id).catch((err) => {
    logger.warn('Failed to detach watcher before delete', {
      mountPointId: id,
      error: getErrorMessage(err),
    });
  });

  // The checks above read a snapshot, and the detach awaited: a conversion
  // or a scan may have claimed the store since. The cascade checks again in
  // the transaction that deletes, where no claim can slip in. Whose the store
  // is, is in the other database, so it is asked again here, with no wait
  // between the answer and the delete.
  let deleted: StoreCascadeDeleteCounts;
  try {
    await assertNoCharactersVault(id);
    deleted = deleteStoreCascade(id, { refuseWhileBusy: true });
  } catch (err) {
    if (err instanceof StoreBusyError) {
      logger.debug('Delete refused: the store was claimed while its watcher stopped', {
        mountPointId: id,
        busyWith: err.busyWith,
      });
      // The store stays, and so does its watcher, unless a conversion now
      // holds it (it gets none then; the conversion asks for one at its end).
      settleWatcher(id, 'delete refused');
      throw new StoreAdminError(err.message, 'CONFLICT');
    }
    // Nothing was deleted: the store stays, and is watched again.
    settleWatcher(id, 'delete refused');
    throw err;
  }
  logger.info('Mount point deleted', { mountPointId: id, name: existing.name, ...deleted });
  publishRealtime('mountPoints');
  const warning = await replaceDeletedBuiltInStore(id);
  return { name: existing.name, deleted, ...(warning ? { warning } : {}) };
}

// ============================================================================
// Scan
// ============================================================================

/**
 * Scan one store now and queue embeddings for what it found. Refused while a
 * conversion is moving the store's bytes or another scan of it is running
 * (the claim is one compare-and-set, `docMountPoints.beginScan`, so two
 * requests that arrive together cannot both run), and when its folder cannot
 * be reached (the index is left as it is). When the files were indexed and the
 * embeddings could not be queued, the answer has a `warning`.
 */
export async function scanStore(
  id: string,
): Promise<{ scanResult: ScanResult; embeddingJobsEnqueued: number; warning?: string }> {
  const mountPoint = await loadStore(id);
  if (isMidConversion(mountPoint)) {
    throw new StoreAdminError(SCAN_REFUSED_CONVERTING, 'CONFLICT');
  }
  refuseWhenFrozen(mountPoint);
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
    // Read again under the claim: the store may have changed before it took.
    const claimed = await loadStore(id);
    refuseWhenFrozen(claimed);
    scanResult = await scanMountPoint(claimed, { claimed: true });
  } catch (err) {
    if (err instanceof StoreAdminError && err.code === 'CONFLICT') {
      await getRepositories().docMountPoints.updateScanStatus(id, 'idle');
      throw err;
    }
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

  // The files are indexed by now, so this does not make the scan a failure.
  const embeddingJobsEnqueued = await enqueueEmbeddingJobsForMountPoint(id).catch((err: unknown) => {
    logger.warn('A scan could not queue the embeddings of the store', { mountPointId: id, error: getErrorMessage(err) });
    return null;
  });
  return embeddingJobsEnqueued === null
    ? { scanResult, embeddingJobsEnqueued: 0, warning: VECTORS_NOT_QUEUED }
    : { scanResult, embeddingJobsEnqueued };
}

// ============================================================================
// Convert / Deconvert
// ============================================================================

const SCAN_REFUSED_CONVERTING = 'A conversion is in progress for this mount point; scan it once that has finished';
const SETTINGS_REFUSED_CONVERTING =
  'A conversion is in progress for this mount point; change its folder, type, patterns or Frozen setting once that has finished';
const VECTORS_NOT_QUEUED =
  'The files were indexed, but their embedding jobs could not be queued. Quilltap tries again at the next start and in the daily maintenance.';
const SCAN_REFUSED_SCANNING = 'This mount point is already being scanned';

const CONVERT_REFUSED_FROZEN = 'This mount point is frozen; unfreeze it before converting';

/** Nothing is indexed in a frozen store, as nothing is written to it (`storeWriteRefusal`). */
function refuseWhenFrozen(mountPoint: DocMountPoint): void {
  const refusal = storeIsFrozen(mountPoint) ? storeWriteRefusal(mountPoint, 'index') : null;
  if (!refusal) return;
  logger.debug('Scan refused: the store is frozen', { mountPointId: mountPoint.id });
  throw new StoreAdminError(refusal, 'CONFLICT');
}

function isMidConversion(mountPoint: DocMountPoint): boolean {
  return mountPoint.conversionStatus === 'converting' || mountPoint.conversionStatus === 'deconverting';
}

/** The one guard both conversions pass: {@link deriveMountCapabilities}'s `canConvert`. */
function assertMayConvert(mountPoint: DocMountPoint): void {
  if (isMidConversion(mountPoint)) {
    throw new StoreAdminError('A conversion is already in progress for this mount point', 'CONFLICT');
  }
  // Whose the store is has no part in it: a conversion adds nothing.
  if (!deriveMountCapabilities(mountPoint, { ownerArchived: false }).canConvert) {
    throw new StoreAdminError(
      storeIsFrozen(mountPoint)
        ? CONVERT_REFUSED_FROZEN
        : 'This mount point is being scanned; convert it once the scan has finished',
      'CONFLICT',
    );
  }
}

/**
 * Refuse, with `CONFLICT`, to take a store out of the database that has to
 * stay there (`deconvert-rule.ts`). An owner that could not be read is a
 * fault, and stops the caller too.
 */
async function assertMayLeaveDatabase(id: string): Promise<void> {
  const reason = await databaseOnlyReason(id);
  if (reason === null) return;
  logger.warn('Refused to take a store out of the database: it has to stay there', { mountPointId: id, reason });
  throw new StoreAdminError(`${reason}; it has to stay in the database and cannot be moved out to a folder.`, 'CONFLICT');
}

/**
 * What is added to the reason a deconversion stopped between the last file it
 * wrote and the switch. It names no folder: the card keeps this text, and no
 * disk path is kept there.
 */
const COPY_LEFT = 'Nothing in the store was changed. The folder you chose holds a copy of its files, which you can delete.';

/** {@link assertMayLeaveDatabase} once the files are on disk: whatever it throws says that a copy was left. */
async function assertStillMayLeaveDatabase(id: string): Promise<void> {
  try {
    await assertMayLeaveDatabase(id);
  } catch (err) {
    logger.debug('Deconversion stopped after its files were written; the copy stays in the target', { mountPointId: id });
    const message = `${getErrorMessage(err).replace(/\.?$/, '.')} ${COPY_LEFT}`;
    throw err instanceof StoreAdminError ? new StoreAdminError(message, err.code) : new Error(message, { cause: err });
  }
}

/**
 * Take the store for a conversion, or refuse with `CONFLICT`.
 *
 * {@link assertMayConvert} reads a snapshot and gives the operator the reason;
 * the claim (`docMountPoints.beginConversion`, one compare-and-set) is what
 * decides. Of two requests that both passed the check, one takes the store
 * and the other is refused here. Nothing is left to undo on a refusal.
 *
 * Answers the store as it is under the claim, which is the row to convert: from
 * here on its folder, patterns and `enabled` do not change. The one checked
 * before may be out of date (a deconversion looks at its target first, and
 * another may have run to its end meanwhile), so its kind and `enabled` are
 * asked again.
 */
async function claimForConversion(id: string, status: 'converting' | 'deconverting'): Promise<DocMountPoint> {
  const points = getRepositories().docMountPoints;
  if (await points.beginConversion(id, status)) {
    logger.debug('Conversion claimed the store', { mountPointId: id, status });
    try {
      const claimed = await loadStore(id);
      if (isDatabaseBacked(claimed.mountType) !== (status === 'deconverting')) {
        throw new StoreAdminError('This mount point was converted by another request in the meantime', 'CONFLICT');
      }
      if (storeIsFrozen(claimed)) throw new StoreAdminError(CONVERT_REFUSED_FROZEN, 'CONFLICT');
      return claimed;
    } catch (err) {
      logger.debug('Conversion gave its claim back', { mountPointId: id, status, error: getErrorMessage(err) });
      await points.updateConversionStatus(id, 'idle');
      throw err;
    }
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
 * {@link settleConvertedEntries} where a conversion has ended. A failure is logged
 * and changes nothing about how the conversion ended: the marks stay, and the next
 * scan, Convert or Deconvert of the store settles them.
 */
async function settleAfterConversion(id: string): Promise<void> {
  await settleConvertedEntries(id).catch((err) => {
    logger.warn('Could not settle the entries a conversion moved; the next scan or conversion does', {
      mountPointId: id, error: getErrorMessage(err),
    });
  });
}

/**
 * Queue the vectors a store lacks once its conversion is over: it gets none while
 * it is being converted. What this cannot queue, the next start or the daily
 * maintenance does. Null when it could not.
 */
async function queueVectorsOfOpenedStore(id: string): Promise<number | null> {
  return enqueueEmbeddingJobsForMountPoint(id).catch((err: unknown) => {
    logger.warn('Could not queue the embeddings of a store that is open for work again', { mountPointId: id, error: getErrorMessage(err) });
    return null;
  });
}

/**
 * Move a folder-backed store's documents into the database. The files on
 * disk are left where they are.
 */
export async function convertStoreToDatabase(
  id: string,
): Promise<{ mountPoint: DocMountPoint | null; convertResult: ConvertResult; previousBasePath: string }> {
  const repos = getRepositories();
  const seen = await loadStore(id);
  if (isDatabaseBacked(seen.mountType)) {
    throw new StoreAdminError(
      `Mount point is already database-backed (mountType=${seen.mountType})`,
      'INVALID',
    );
  }
  assertMayConvert(seen);

  const mountPoint = await claimForConversion(id, 'converting');

  // Everything after the claim is inside the try, so no failure leaves the
  // store marked as converting.
  try {
    // Stop the watcher so it doesn't react to the store changing kind;
    // database-backed stores have no filesystem to watch. A file it is still
    // indexing would be written to the index after this had passed it, so a
    // watcher that did not come to rest ends the conversion here.
    await detachMountPoint(id).catch((err) => {
      logger.warn('Failed to detach watcher before convert', {
        mountPointId: id,
        error: getErrorMessage(err),
      });
      throw err instanceof WatcherStillWorkingError ? new StoreAdminError(err.message, 'CONFLICT') : err;
    });

    // The database holds each file at its own path only, so a document open
    // through a symbolic link takes that path. Asked while the links can be read.
    const { openDocumentsBeforeMove, sweepChatDocumentsAfterConversion } = await import('@/lib/documents/core');
    const before = await openDocumentsBeforeMove({ scope: 'document_store', mountPoint: id, mountPointId: id, folderPath: '' });
    // Likewise where the album really is: `photos` may be a link, and the
    // database has no links (#1158). Read strictly: once the store is in the
    // database nothing says which folder the link led to.
    const linkedAlbum = await linkedAlbumFolder(mountPoint, { strict: true });
    const convertResult = await convertMountPointToDatabase(mountPoint);
    const converted = stillThere(await repos.docMountPoints.update(id, { mountType: 'database', basePath: '' }), 'The store');
    await settleAfterConversion(id);
    // None can have started while the store was marked as converting. Asked
    // again because one left on the old folder would cost documents.
    await detachMountPoint(id).catch((err) => {
      logger.warn('Failed to detach watcher after convert', { mountPointId: id, error: getErrorMessage(err) });
    });
    await sweepChatDocumentsAfterConversion({ mountPointId: id, before });
    await repos.docMountPoints.updateConversionStatus(id, 'idle');
    await queueVectorsOfOpenedStore(id);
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
      mountPoint: await readOr({ ...converted, conversionStatus: 'idle' as const }, () => repos.docMountPoints.findById(id), 'the store is converted; the answer has its row from before the last step'),
      convertResult,
      previousBasePath: mountPoint.basePath,
    };
  } catch (err) {
    const message = publicErrorMessage(err);
    logger.warn('A store conversion failed', { mountPointId: id, error: getErrorMessage(err) });
    // While the store still refuses every write, and before anything watches it.
    await settleAfterConversion(id);
    await repos.docMountPoints.updateConversionStatus(id, 'error', message);
    // Best-effort: re-attach the watcher so a partially-converted store still
    // picks up on-disk changes until the operator retries.
    settleWatcher(id, 'convert failed');
    await queueVectorsOfOpenedStore(id);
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
 * Refused for a store that has to stay in the database (a character's vault,
 * a project's or group's own store, a store every instance must have:
 * `deconvert-rule.ts`), before the target is looked at, and again before the
 * switch: writing the files can take long enough for the store to have been
 * given an owner. The second refusal says that a copy was left in the target.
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
  const seen = await loadStore(id);
  if (!isDatabaseBacked(seen.mountType)) {
    throw new StoreAdminError(
      `Mount point is not database-backed (mountType=${seen.mountType}); nothing to deconvert`,
      'INVALID',
    );
  }
  await assertMayLeaveDatabase(id);
  assertMayConvert(seen);

  // The target is checked before the store is claimed, so a bad target has
  // no claim to release. The await costs nothing: the claim below is atomic,
  // whatever happened while the target was being looked at.
  try {
    await validateDeconvertTarget(targetPath);
  } catch (err) {
    throw new StoreAdminError(getErrorMessage(err), 'INVALID');
  }

  const mountPoint = await claimForConversion(id, 'deconverting');

  try {
    // A mark left by a stop just after a Convert must not outlive the store's time
    // in the database: an upload kept there would be given to a file.
    await settleConvertedEntries(id);
    const deconvertResult = await writeStoreToDirectory(mountPoint, targetPath);
    await assertStillMayLeaveDatabase(id);

    const updated = await repos.docMountPoints.update(id, { mountType: 'filesystem', basePath: targetPath });
    if (!updated) throw new Error(`Mount point ${id} could not be updated after its files were written`);

    const adopted = await adoptDiskAsSource(updated);
    const scanResult = await scanMountPoint(updated);
    // The store is on disk by now. What this cannot release, the daily sweep does.
    const payloadsCollected = await repos.docMountFileLinks.sweepOrphanedFiles().catch((err: unknown) => {
      logger.warn('Deconvert could not release the database copies of the files', { mountPointId: id, error: getErrorMessage(err) });
      return null;
    });

    await repos.docMountPoints.updateConversionStatus(id, 'idle');
    const embeddingJobsEnqueued = await queueVectorsOfOpenedStore(id);
    // Live edits on disk now flow back into the index.
    settleWatcher(id, 'deconvert');

    logger.info('Deconvert completed', {
      mountPointId: id,
      name: mountPoint.name,
      targetPath,
      filesWritten: deconvertResult.filesWritten,
      foldersWritten: deconvertResult.foldersWritten,
      blobsWritten: deconvertResult.blobsWritten,
      bytesWritten: deconvertResult.bytesWritten,
      linksAdopted: adopted.linksAdopted,
      linksLeft: adopted.linksLeft,
      linksKeptInDatabase: adopted.linksKeptInDatabase,
      payloadsCollected,
      embeddingJobsEnqueued,
    });

    return {
      mountPoint: (await readOr({ ...updated, conversionStatus: 'idle' as const }, () => repos.docMountPoints.findById(id), 'the store is converted; the answer has its row from before the scan')) ?? updated,
      deconvertResult,
      scanResult,
    };
  } catch (err) {
    const message = publicErrorMessage(err);
    logger.warn('A store conversion failed', { mountPointId: id, error: getErrorMessage(err) });
    await repos.docMountPoints.updateConversionStatus(id, 'error', message);
    // It may have failed after the switch, and is then a folder to watch.
    settleWatcher(id, 'deconvert failed');
    await queueVectorsOfOpenedStore(id);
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
 * and an interrupted scan goes back to idle (the boot scan runs next). What the
 * interrupted conversion had moved goes back to the files (`settleConvertedEntries`).
 *
 * @returns how many stores were changed
 */
export async function settleInterruptedStoreWork(): Promise<number> {
  const repos = getRepositories();
  const stores = await repos.docMountPoints.findAll();
  let settled = 0;

  for (const store of stores) {
    // One that an import was building, and that could not be removed just now, goes
    // at the next start. Its mark is what keeps it out of sight until then.
    if (isStoreBeingBuilt(store.id)) continue;
    const wasConverting = isMidConversion(store);
    const wasScanning = store.scanStatus === 'scanning';
    if (!wasConverting && !wasScanning) continue;

    if (wasConverting) {
      // Before the watchers start and anything is written: an entry that looks like
      // an upload would keep the edits of its file out of the index.
      await settleAfterConversion(store.id);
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
