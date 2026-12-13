/**
 * Stray files — bytes found loose in the instance's `files/` directory.
 *
 * Everything Quilltap files itself lives in a document store. The `files/`
 * watcher and the startup reconciliation still notice a file somebody dropped
 * into the directory by hand and give it a `files` row marked `orphaned`;
 * nothing else points at it. This module is the one place that decides what
 * such a file is and what becomes of it:
 *
 *   - **referenced** — a character's avatar, an avatar override, or a row
 *     with `linkedTo` entries (or the same bytes as one). Never removed; its
 *     status is set right.
 *   - **duplicate** — the same bytes as a file Quilltap already tracks.
 *     Removed either way: the tracked copy is the one in use.
 *   - **unique** — bytes held nowhere else. *Filed* into the Quilltap Uploads
 *     store under `recovered/` (the row then addresses the store's copy and
 *     the loose file is removed), or *discarded*.
 *
 * A file an earlier clean-up set aside in the old `/orphans/` folder is still
 * loose in the directory, so it counts as stray too.
 *
 * Callers: `GET /api/v1/mount-points?action=stray-files` (the survey) and
 * `POST /api/v1/mount-points?action=settle-stray-files`, both behind the
 * Files page's notice.
 *
 * @module lib/files/stray-files
 */

import { logger } from '@/lib/logger';
import { fileStorageManager } from '@/lib/file-storage/manager';
import { isMountBlobStorageKey } from '@/lib/file-storage/mount-blob-key';
import { writeUserUploadToMountStore } from '@/lib/file-storage/user-uploads-bridge';
import { normalizeFolderPath } from '@/lib/files/folder-utils';
import { linkMetaFromFileRow } from '@/lib/files/link-meta-from-row';
import { canGenerateThumbnail, cleanupThumbnails } from '@/lib/files/thumbnail-utils';
import type { RepositoryContainer } from '@/lib/database/repositories';
import type { FileEntry } from '@/lib/schemas/file.types';
import { getErrorMessage, toError } from '@/lib/error-utils';

type StrayRepos = Pick<RepositoryContainer, 'files' | 'characters'>;

/** Where the old clean-up's "move" left a file: a virtual folder, the bytes still loose. */
const SET_ASIDE_FOLDER = '/orphans/';

export type StrayFileMode = 'file' | 'discard';

export interface StrayFileSurvey {
  /** Loose files nothing points at: `duplicateCount + uniqueCount`. */
  strayCount: number;
  /** Loose files still in use; never removed. */
  referencedCount: number;
  duplicateCount: number;
  uniqueCount: number;
  /** Bytes held by the stray files. */
  totalSize: number;
  /** Bytes held by the unique ones — what *discard* would lose for good. */
  uniqueSize: number;
}

export interface StrayFileOutcome extends StrayFileSurvey {
  mode: StrayFileMode;
  /** Unique files filed into the Uploads store. */
  filed: number;
  /** Files removed: duplicates, and the unique ones under `discard`. */
  discarded: number;
  /** Referenced files whose status was set right. */
  kept: number;
  errors: string[];
}

interface StrayPartition {
  referenced: FileEntry[];
  duplicates: FileEntry[];
  unique: FileEntry[];
}

/**
 * Whether a `files` row is a stray: loose bytes under `files/` that Quilltap
 * did not file (marked `orphaned`, or set aside in the old `/orphans/`
 * folder). The 4.17 reference settle (`settleLegacyFileReferences`) leaves
 * these to this module.
 */
export function isLoose(file: FileEntry): boolean {
  if (!file.storageKey || isMountBlobStorageKey(file.storageKey)) return false;
  if (file.fileStatus === 'orphaned') return true;
  return !file.projectId && normalizeFolderPath(file.folderPath) === SET_ASIDE_FOLDER;
}

/** File ids, and the content hashes behind them, that something still uses. */
async function referencedSets(
  repos: StrayRepos,
  allFiles: FileEntry[],
): Promise<{ ids: Set<string>; hashes: Set<string> }> {
  const ids = new Set<string>();
  // Raw rows: the hydrated read drops a character whose vault is unreadable,
  // and that character's avatar is the one a discard must not take.
  const characters = await repos.characters.findAllRaw();
  for (const character of characters) {
    if (character.defaultImageId) ids.add(character.defaultImageId);
    for (const override of character.avatarOverrides ?? []) {
      if (override.imageId) ids.add(override.imageId);
    }
  }
  for (const file of allFiles) {
    if (file.linkedTo && file.linkedTo.length > 0) ids.add(file.id);
  }

  // A referenced file's bytes are still needed under any id (reconciliation
  // can re-create a row under a new one), so match by content as well.
  const hashes = new Set<string>();
  const byId = new Map(allFiles.map((file) => [file.id, file]));
  for (const id of ids) {
    const sha256 = byId.get(id)?.sha256;
    if (sha256) hashes.add(sha256);
  }
  return { ids, hashes };
}

async function partitionStrayFiles(repos: StrayRepos): Promise<StrayPartition> {
  const allFiles = await repos.files.findAll();
  const loose = allFiles.filter(isLoose);
  if (loose.length === 0) return { referenced: [], duplicates: [], unique: [] };

  const { ids, hashes } = await referencedSets(repos, allFiles);
  const looseIds = new Set(loose.map((file) => file.id));
  const trackedHashes = new Set(
    allFiles.filter((file) => !looseIds.has(file.id) && file.sha256).map((file) => file.sha256),
  );

  const partition: StrayPartition = { referenced: [], duplicates: [], unique: [] };
  for (const file of loose) {
    if (ids.has(file.id) || (file.sha256 && hashes.has(file.sha256))) {
      partition.referenced.push(file);
    } else if (file.sha256 && trackedHashes.has(file.sha256)) {
      partition.duplicates.push(file);
    } else {
      partition.unique.push(file);
    }
  }
  return partition;
}

function surveyOf(partition: StrayPartition): StrayFileSurvey {
  const sizeOf = (files: FileEntry[]) => files.reduce((sum, file) => sum + (file.size ?? 0), 0);
  const uniqueSize = sizeOf(partition.unique);
  return {
    strayCount: partition.duplicates.length + partition.unique.length,
    referencedCount: partition.referenced.length,
    duplicateCount: partition.duplicates.length,
    uniqueCount: partition.unique.length,
    totalSize: sizeOf(partition.duplicates) + uniqueSize,
    uniqueSize,
  };
}

/** Count the stray files without touching any. */
export async function surveyStrayFiles(repos: StrayRepos): Promise<StrayFileSurvey> {
  const survey = surveyOf(await partitionStrayFiles(repos));
  logger.debug('[StrayFiles] Surveyed', { ...survey });
  return survey;
}

/** Remove a loose file: its bytes, its thumbnails, its row. */
async function discardFile(repos: StrayRepos, file: FileEntry): Promise<void> {
  await fileStorageManager.deleteFile(file);
  if (canGenerateThumbnail(file.mimeType)) await cleanupThumbnails(file.id, file.mountLinkId);
  await repos.files.delete(file.id);
}

/**
 * Copy a loose file into the Uploads store under `recovered/`, point its row
 * at the store's copy, then remove the loose bytes. The row is repointed
 * before the bytes go, so the watcher's unlink event finds no row to delete.
 */
async function fileIntoUploads(repos: StrayRepos, file: FileEntry): Promise<void> {
  const content = await fileStorageManager.downloadFile(file);
  const written = await writeUserUploadToMountStore({
    filename: file.originalFilename,
    content,
    contentType: file.mimeType,
    subfolder: 'recovered',
    description: file.description ?? undefined,
    // The row's meta and subjects beside its new link (refactor 4.17 Phase 7).
    ...linkMetaFromFileRow(file),
  });
  await repos.files.update(file.id, {
    storageKey: written.storageKey,
    mountLinkId: written.linkId,
    // All three describe the bytes as stored, which a transcode may have changed.
    mimeType: written.storedMimeType,
    size: written.sizeBytes,
    sha256: written.sha256,
    projectId: null,
    folderPath: null,
    fileStatus: 'ok',
  });
  await fileStorageManager.deleteFile(file);
  logger.debug('[StrayFiles] Filed a stray file into the Uploads store', {
    fileId: file.id,
    relativePath: written.relativePath,
  });
}

/**
 * Settle every stray file: referenced ones are kept and marked `ok`,
 * duplicates are removed, and the unique ones are filed or discarded as
 * `mode` says. One file's failure is recorded and the rest carry on.
 */
export async function settleStrayFiles(
  repos: StrayRepos,
  mode: StrayFileMode,
): Promise<StrayFileOutcome> {
  const partition = await partitionStrayFiles(repos);
  const outcome: StrayFileOutcome = { ...surveyOf(partition), mode, filed: 0, discarded: 0, kept: 0, errors: [] };

  const attempt = async (file: FileEntry, what: string, work: () => Promise<void>): Promise<boolean> => {
    try {
      await work();
      return true;
    } catch (error) {
      const message = getErrorMessage(error);
      logger.error(`[StrayFiles] Failed to ${what} a stray file`, { fileId: file.id }, toError(error));
      outcome.errors.push(`${file.originalFilename}: ${message}`);
      return false;
    }
  };

  for (const file of partition.referenced) {
    if (file.fileStatus === 'ok') {
      outcome.kept += 1;
    } else if (await attempt(file, 'keep', async () => { await repos.files.update(file.id, { fileStatus: 'ok' }); })) {
      outcome.kept += 1;
    }
  }

  for (const file of partition.duplicates) {
    if (await attempt(file, 'discard', () => discardFile(repos, file))) outcome.discarded += 1;
  }

  for (const file of partition.unique) {
    if (mode === 'file') {
      if (await attempt(file, 'file', () => fileIntoUploads(repos, file))) outcome.filed += 1;
    } else if (await attempt(file, 'discard', () => discardFile(repos, file))) {
      outcome.discarded += 1;
    }
  }

  logger.info('[StrayFiles] Settled', {
    mode,
    filed: outcome.filed,
    discarded: outcome.discarded,
    kept: outcome.kept,
    errorCount: outcome.errors.length,
  });
  return outcome;
}
