/**
 * Stray files — bytes found loose in the instance's `files/` directory.
 *
 * Everything Quilltap files itself lives in a document store. What is still
 * under `files/` is either Quilltap's own (cached thumbnails, archived
 * characters' bundles, the old safety-net copies the store migrations left,
 * the directory of a project that names no store) or a *stray*: a file
 * somebody dropped there by hand, a terminal session's leavings, or the
 * original of a pre-4.17 file the start-up filing copied into a store and
 * left in place. This module is the one place that decides which files are
 * strays and what becomes of them. It reads the directory itself; no row
 * describes a stray (refactor 4.17 Phase 11 dropped the `files` table).
 *
 * Not strays, never touched:
 *
 *   - whatever the `files/` scanner skips (`scanDirectory`: `_thumbnails/`,
 *     the store migrations' `*_archive` / `*_doc_store_archive` directories,
 *     hidden files, legacy `.meta.json` sidecars);
 *   - an archive bundle directory, `files/<uuid>/` holding
 *     `character-archive.qtap` or its `bundle.json` sidecar
 *     (`lib/characters/archive-bundles.ts`);
 *   - the folder of a folder-backed (filesystem or Obsidian) store, enabled
 *     or not, whose base path an operator put inside `files/` (or a store
 *     whose folder holds `files/` itself): those files are the store's own;
 *   - the legacy directory `files/<projectId>/` of a project that names no
 *     official store. For such a project the doc tools still read and write
 *     that directory as the project's files (`resolveProjectPath`,
 *     `doc_grep`, `doc_list_files`), so its contents are live. A project that
 *     names a store (even one that is disabled or missing) keeps its files
 *     there, and a directory named for no project at all is nobody's: what
 *     is left in either is stray.
 *
 * Each stray is one of two kinds, by content:
 *
 *   - **duplicate** — some document store already holds exactly these bytes
 *     (the same SHA-256), or another stray earlier in path order does.
 *     Removed either way: the stored copy is the one in use. A picture's
 *     original is *not* a copy of the WebP a store made from it: the
 *     start-up filing left those originals on disk on purpose, and they are
 *     unique.
 *   - **unique** — bytes held nowhere else. *Filed* into the Quilltap Uploads
 *     store under `recovered/` (then the loose file is removed), or
 *     *discarded*.
 *
 * Nothing is offered or settled until the start-up filing
 * (`settleLegacyFileReferences`, the `fileReferenceRetarget` instance
 * setting) has finished: before then a loose original may still be the only
 * copy of a referenced file. The survey answers zeros with
 * `waitingForStartupFiling: true`, and a settle throws
 * {@link StrayFilesNotReadyError}.
 *
 * The survey is cheap to repeat. A file is hashed only when its size is the
 * size of some content a store holds or of another stray (a file of a size
 * nothing else has can be neither a copy nor a repeat), and each hash is
 * remembered in a process-wide cache for as long as the file is as it was seen
 * (the same file, size and modification time).
 *
 * Something may be writing to `files/` meanwhile, so a settle removes only what
 * it judged or read ({@link removeAsSeen}, L309): each file is looked at before
 * its bytes are, and one that was saved again since stays, is named in the
 * outcome's errors and is offered by the next survey. A copy also stays when
 * what it is a copy of is no longer there to be kept instead.
 *
 * Terminal sessions (Ariel) start in `files/` itself, so a file made there
 * by hand is a stray like any other dropped file, as it was before Phase 11
 * (the watcher gave it an `orphaned` row).
 *
 * Callers: `GET /api/v1/mount-points?action=stray-files` (the survey) and
 * `POST /api/v1/mount-points?action=settle-stray-files`, both behind the
 * Files page's notice.
 *
 * @module lib/files/stray-files
 */

import { createHash } from 'crypto';
import path from 'path';
import { logger } from '@/lib/logger';
import { getFilesDir } from '@/lib/paths';
import { fileStorageManager } from '@/lib/file-storage/manager';
import { detectMimeType, scanDirectory, type ScannedFile } from '@/lib/file-storage/scanner';
import { writeUserUploadToMountStore } from '@/lib/file-storage/user-uploads-bridge';
import { isAsSeen, seeOnDisk, unlinkIfAsSeen, type SeenOnDisk } from '@/lib/mount-index/move-file-on-disk';
import { resolveProjectStore } from '@/lib/mount-index/reach';
import {
  ARCHIVE_BUNDLE_FILENAME,
  ARCHIVE_SIDECAR_FILENAME,
  isArchiveBundleId,
} from '@/lib/characters/archive-bundles';
import type { RepositoryContainer } from '@/lib/database/repositories';
import { getErrorMessage, toError } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';
import { isFileReferenceRetargetDone } from '@/lib/instance-settings';
import { processSingleton } from '@/lib/utils/process-singleton';
import { realpathDeepest } from '@/lib/paths/resolve-inside';
import type { StrayFileMode, StrayFileOutcome, StrayFileSurvey } from './stray-files.types';

type StrayRepos = Pick<
  RepositoryContainer,
  'docMountFileLinks' | 'docMountFiles' | 'characters' | 'projects' | 'groups' | 'docMountPoints'
>;

export type { StrayFileMode, StrayFileOutcome, StrayFileSurvey } from './stray-files.types';

/** One loose file, as the survey found it. */
interface StrayFile {
  /** Path under `files/`, `/`-separated: the key `fileStorageManager.*Raw` take. */
  relativePath: string;
  name: string;
  size: number;
  /** The file as it was before anything was read of it: what a removal compares, and the hash cache. */
  seen: SeenOnDisk;
  mimeType: string;
}

/** A stray whose bytes are held elsewhere too, which is why it may go. */
interface StrayCopy extends StrayFile {
  sha256: string;
  /** The loose file it repeats; null when a document store holds the bytes. */
  twin: StrayFile | null;
}

/**
 * Refused: a settle asked for before the start-up filing has finished. The
 * route answers it with a 409.
 */
export class StrayFilesNotReadyError extends Error {
  constructor() {
    super('Quilltap is still filing older files away at start-up; the stray files can be settled once it has finished.');
    this.name = 'StrayFilesNotReadyError';
  }
}

interface HashCacheEntry {
  seen: SeenOnDisk;
  sha256: string;
}

/**
 * Each loose file's SHA-256, by path under `files/`, valid while the file is as
 * it was seen. Every partition replaces the map with the
 * entries it used, so it holds only files the last survey hashed.
 */
const hashCache = processSingleton('files.strayHashCache', () => ({
  entries: new Map<string, HashCacheEntry>(),
}));

/** Forget every remembered hash. Tests only. */
export function resetStrayHashCacheForTests(): void {
  hashCache.entries = new Map();
}

interface StrayPartition {
  duplicates: StrayCopy[];
  unique: StrayFile[];
}

/** Top-level directories of `files/` named by a UUID (archive bundles, project directories). */
const UUID_DIR = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function topDirOf(relativePath: string): string | null {
  const slash = relativePath.indexOf('/');
  return slash > 0 ? relativePath.slice(0, slash) : null;
}

/**
 * The top-level directories whose files are not strays: archive bundle
 * directories, and the legacy directory of a project that names no store. A
 * project whose store cannot be looked up keeps its directory too — "could
 * not tell" is never a reason to call a file stray.
 */
async function protectedTopDirs(repos: StrayRepos, scanned: ScannedFile[]): Promise<Set<string>> {
  const protectedDirs = new Set<string>();
  const uuidDirs = new Set<string>();
  for (const entry of scanned) {
    const top = topDirOf(entry.relativePath);
    if (!top || !UUID_DIR.test(top)) continue;
    uuidDirs.add(top);
    const rest = entry.relativePath.slice(top.length + 1);
    if (!entry.isDirectory && (rest === ARCHIVE_BUNDLE_FILENAME || rest === ARCHIVE_SIDECAR_FILENAME) && isArchiveBundleId(top)) {
      protectedDirs.add(top);
    }
  }

  for (const dir of uuidDirs) {
    if (protectedDirs.has(dir)) continue;
    try {
      const resolution = await resolveProjectStore(dir, { requireEnabled: false, context: 'stray-files' }, repos);
      if (resolution.status === 'unset') {
        protectedDirs.add(dir);
        logger.debug('[StrayFiles] Leaving the legacy directory of a project that names no store', { projectId: dir });
      }
    } catch (error) {
      protectedDirs.add(dir);
      logger.warn('[StrayFiles] Could not tell whether a directory is a project\'s; leaving it alone', {
        dir,
        error: getErrorMessage(error),
      });
    }
  }
  logger.debug('[StrayFiles] Directories that are not strays', {
    uuidDirs: uuidDirs.size,
    protectedDirs: protectedDirs.size,
  });
  return protectedDirs;
}

/**
 * The folders under `files/` that belong to a folder-backed (filesystem or
 * Obsidian) store, enabled or not, as `/`-separated paths relative to
 * `files/`. `''` means all of `files/` is inside some store's folder. Such a
 * store's own files would otherwise hash to its own links and be removed as
 * "copies". The stores are read strictly: a failed read throws rather than
 * reading as "no stores".
 */
async function storeFoldersUnderFiles(repos: StrayRepos, filesDir: string): Promise<string[]> {
  const stores = await repos.docMountPoints.findAllOrThrow();
  const realFiles = await realpathDeepest(filesDir);
  const folders: string[] = [];
  for (const store of stores) {
    if (store.mountType === 'database' || !store.basePath) continue;
    const realBase = await realpathDeepest(store.basePath);
    const fromFiles = path.relative(realFiles, realBase);
    if (isWithin(realBase, realFiles)) {
      folders.push('');
    } else if (isWithin(realFiles, realBase)) {
      folders.push(fromFiles.split(path.sep).join('/'));
    } else {
      continue;
    }
    logger.debug('[StrayFiles] A folder-backed store keeps its files under files/; leaving them alone', {
      mountPointId: store.id,
      folder: folders[folders.length - 1] || '(all of files/)',
    });
  }
  return folders;
}

/** Whether `child` is `parent` or lies beneath it (absolute, resolved paths). */
function isWithin(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function isInsideFolder(relativePath: string, folder: string): boolean {
  return folder === '' || relativePath === folder || relativePath.startsWith(`${folder}/`);
}

const absolutePathOf = (relativePath: string): string => path.join(getFilesDir(), ...relativePath.split('/'));

/** Look at a loose file; null when it cannot be looked at, as when it has gone. */
async function lookAt(relativePath: string): Promise<SeenOnDisk | null> {
  try {
    return await seeOnDisk(absolutePathOf(relativePath));
  } catch (error) {
    logger.debug('[StrayFiles] A loose file could not be looked at', { relativePath, error: getErrorMessage(error) });
    return null;
  }
}

/** Every loose file that is a stray, in path order. One that cannot be looked at is left out. */
async function listStrayFiles(repos: StrayRepos): Promise<StrayFile[]> {
  const filesDir = getFilesDir();
  const scanned = await scanDirectory(filesDir);
  const protectedDirs = await protectedTopDirs(repos, scanned);
  const storeFolders = await storeFoldersUnderFiles(repos, filesDir);
  const loose = scanned
    .filter((entry) => !entry.isDirectory)
    .filter((entry) => {
      const top = topDirOf(entry.relativePath);
      return !top || !protectedDirs.has(top);
    })
    .filter((entry) => !storeFolders.some((folder) => isInsideFolder(entry.relativePath, folder)))
    .sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  const strays: StrayFile[] = [];
  for (const { relativePath, name } of loose) {
    const seen = await lookAt(relativePath);
    if (seen) strays.push({ relativePath, name, size: Number(seen.file.size), seen, mimeType: detectMimeType(name) });
  }
  return strays;
}

const sha256Of = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

/**
 * A loose file's SHA-256 of its bytes as they are: from the cache while the
 * file is as it was seen, else read and hashed.
 * Null when the file cannot be read. Records what it used in `used`.
 */
async function hashOf(file: StrayFile, used: Map<string, HashCacheEntry>): Promise<string | null> {
  const cached = hashCache.entries.get(file.relativePath);
  if (cached && isAsSeen(file.seen, cached.seen)) {
    used.set(file.relativePath, cached);
    return cached.sha256;
  }
  const content = await fileStorageManager.readRaw(file.relativePath);
  if (!content) return null;
  const entry = { seen: file.seen, sha256: sha256Of(content) };
  used.set(file.relativePath, entry);
  logger.debug('[StrayFiles] Hashed a loose file', { relativePath: file.relativePath, size: file.size });
  return entry.sha256;
}

/** Whether some document store already holds exactly these bytes. */
async function heldByAStore(repos: StrayRepos, sha256: string): Promise<boolean> {
  return (await repos.docMountFileLinks.findBySha256(sha256)).length > 0;
}

/**
 * Sort the strays into copies and unique files. Only an exact SHA-256 match
 * makes a copy: of content a store holds, or of an earlier stray in path
 * order. A file is hashed only when its size could match: the size of some
 * stored content (one read of the distinct sizes) or of another stray. One
 * read of the sizes beats a `findBySha256` per file, which would still need
 * every file read and hashed first.
 */
async function partitionStrayFiles(repos: StrayRepos): Promise<StrayPartition> {
  const strays = await listStrayFiles(repos);
  const partition: StrayPartition = { duplicates: [], unique: [] };
  if (strays.length === 0) return partition;

  const storeSizes = new Set(await repos.docMountFiles.listLinkedContentSizes());
  const straysPerSize = new Map<number, number>();
  for (const file of strays) straysPerSize.set(file.size, (straysPerSize.get(file.size) ?? 0) + 1);

  const used = new Map<string, HashCacheEntry>();
  /** Each content met so far: the loose file that has it, or null when a store does. */
  const met = new Map<string, StrayFile | null>();
  let hashed = 0;
  for (const file of strays) {
    const couldMatch = storeSizes.has(file.size) || (straysPerSize.get(file.size) ?? 0) > 1;
    if (!couldMatch) {
      partition.unique.push(file);
      continue;
    }
    const sha256 = await hashOf(file, used);
    if (!sha256) {
      logger.debug('[StrayFiles] A loose file could not be read; leaving it out', { relativePath: file.relativePath });
      continue;
    }
    hashed += 1;
    let twin = met.get(sha256);
    if (twin === undefined && (await heldByAStore(repos, sha256))) twin = null;
    if (twin === undefined) {
      met.set(sha256, file);
      partition.unique.push(file);
    } else {
      met.set(sha256, twin);
      partition.duplicates.push({ ...file, sha256, twin });
    }
  }
  hashCache.entries = used;
  logger.debug('[StrayFiles] Partitioned the loose files', {
    strays: strays.length,
    hashed,
    duplicates: partition.duplicates.length,
    unique: partition.unique.length,
  });
  return partition;
}

function surveyOf(partition: StrayPartition): StrayFileSurvey {
  const sizeOf = (files: StrayFile[]) => files.reduce((sum, file) => sum + file.size, 0);
  const uniqueSize = sizeOf(partition.unique);
  return {
    strayCount: partition.duplicates.length + partition.unique.length,
    duplicateCount: partition.duplicates.length,
    uniqueCount: partition.unique.length,
    totalSize: sizeOf(partition.duplicates) + uniqueSize,
    uniqueSize,
    waitingForStartupFiling: false,
  };
}

/**
 * Count the stray files without touching any. Until the start-up filing has
 * finished, nothing is counted: the directory is not even read.
 */
export async function surveyStrayFiles(repos: StrayRepos): Promise<StrayFileSurvey> {
  if (!(await isFileReferenceRetargetDone())) {
    logger.debug('[StrayFiles] The start-up filing has not finished; offering nothing yet');
    return { ...surveyOf({ duplicates: [], unique: [] }), waitingForStartupFiling: true };
  }
  const survey = surveyOf(await partitionStrayFiles(repos));
  logger.debug('[StrayFiles] Surveyed', { ...survey });
  return survey;
}

/**
 * Remove a loose file, only while it is the one that was looked at (`seen`).
 * False when another is there by now: it stays, and the next survey offers it.
 * One that has gone already is no failure.
 */
async function removeAsSeen(file: StrayFile, seen: SeenOnDisk): Promise<boolean> {
  const { relativePath } = file;
  if ((await unlinkIfAsSeen(absolutePathOf(relativePath), seen)) === 'changed') {
    logger.debug('[StrayFiles] A stray file changed after it was read; it stays', { relativePath });
    return false;
  }
  // The description older versions kept beside a file, which no survey shows.
  await fileStorageManager.deleteRaw(`${relativePath}.meta.json`).catch((error) =>
    logger.debug('[StrayFiles] The old sidecar of a stray file was not removed', { relativePath, error: getErrorMessage(error) }));
  return true;
}

/** Remove a loose file the survey judged or counted, if it is still that file. */
async function discardFile(file: StrayFile): Promise<void> {
  if (!(await removeAsSeen(file, file.seen))) {
    throw new Error('the file was changed after it was checked, so it was left where it is');
  }
  logger.debug('[StrayFiles] Removed a stray file', { relativePath: file.relativePath });
}

/** Remove a copy, if what it is a copy of is still there: in a store, or as the loose file it repeats. */
async function discardCopy(repos: StrayRepos, copy: StrayCopy): Promise<void> {
  const original = copy.twin
    ? await lookAt(copy.twin.relativePath).then((now) => now !== null && isAsSeen(now, copy.twin!.seen))
    : await heldByAStore(repos, copy.sha256);
  if (!original) {
    throw new Error('the file it is a copy of was changed or removed meanwhile, so the copy was left where it is');
  }
  await discardFile(copy);
}

/**
 * Copy a loose file into the Uploads store under `recovered/`, with meta as
 * an upload, then remove the loose bytes. The copy is written first, so a
 * failed removal leaves a duplicate the next settle clears away. A file saved
 * again while its copy was stored stays, and the copy holds the earlier bytes.
 */
async function fileIntoUploads(file: StrayFile): Promise<void> {
  const seen = await lookAt(file.relativePath);
  const content = seen && (await fileStorageManager.readRaw(file.relativePath));
  if (!content) throw new Error('the file could not be read');
  const written = await writeUserUploadToMountStore({
    filename: file.name,
    content,
    contentType: file.mimeType,
    subfolder: 'recovered',
    meta: {
      category: file.mimeType.startsWith('image/') ? 'IMAGE' : 'DOCUMENT',
      source: 'UPLOADED',
      tags: [],
    },
  });
  if (!(await removeAsSeen(file, seen))) {
    throw new Error(
      'the file was changed while it was being filed; the earlier version is in Quilltap Uploads under recovered/, and the newer one was left where it is',
    );
  }
  logger.debug('[StrayFiles] Filed a stray file into the Uploads store', {
    from: file.relativePath,
    linkId: written.linkId,
    relativePath: written.relativePath,
  });
}

/**
 * Settle every stray file: duplicates are removed, and the unique ones are
 * filed or discarded as `mode` says. One file's failure is recorded and the
 * rest carry on. Throws {@link StrayFilesNotReadyError}, touching nothing,
 * until the start-up filing has finished.
 */
export async function settleStrayFiles(
  repos: StrayRepos,
  mode: StrayFileMode,
): Promise<StrayFileOutcome> {
  if (!(await isFileReferenceRetargetDone())) {
    logger.info('[StrayFiles] Refused a settle: the start-up filing has not finished', { mode });
    throw new StrayFilesNotReadyError();
  }
  const partition = await partitionStrayFiles(repos);
  const outcome: StrayFileOutcome = { ...surveyOf(partition), mode, filed: 0, discarded: 0, errors: [] };

  const attempt = async (file: StrayFile, what: string, work: () => Promise<void>): Promise<boolean> => {
    try {
      await work();
      return true;
    } catch (error) {
      const message = getErrorMessage(error);
      logger.error(`[StrayFiles] Failed to ${what} a stray file`, { relativePath: file.relativePath }, toError(error));
      outcome.errors.push(`${file.relativePath}: ${publicErrorMessage(error)}`);
      return false;
    }
  };

  for (const file of partition.duplicates) {
    if (await attempt(file, 'discard', () => discardCopy(repos, file))) outcome.discarded += 1;
  }

  for (const file of partition.unique) {
    if (mode === 'file') {
      if (await attempt(file, 'file', () => fileIntoUploads(file))) outcome.filed += 1;
    } else if (await attempt(file, 'discard', () => discardFile(file))) {
      outcome.discarded += 1;
    }
  }

  logger.info('[StrayFiles] Settled', {
    mode,
    filed: outcome.filed,
    discarded: outcome.discarded,
    errorCount: outcome.errors.length,
  });
  return outcome;
}
