/**
 * Migration: Move the loose General-scope documents into the Quilltap General
 * store (#402)
 *
 * The doc tools' `general` scope once meant the loose `<filesDir>/_general/`
 * directory on disk. It now resolves through the Quilltap General store
 * (`instance_settings.generalMountPointId`, provisioned by
 * `provision-general-mount-v1`), so anything written to the old directory
 * would drop out of sight. This migration carries those files into the store
 * at the same relative paths.
 *
 * For every file under `<filesDir>/_general/`:
 *
 *   - **Skipped** (never read, never moved): anything under a directory whose
 *     name ends in `_archive` (`_generated_archive`, `_uploads_archive`,
 *     `story-backgrounds_archive`, and this migration's own archive — the
 *     safety nets earlier migrations left behind); `reports/capabilities-report-*.md`
 *     (the retired capabilities-report route's shelf — system diagnostics,
 *     which the 4.4 sweep sent to the Quilltap Uploads store's `diagnostics/`,
 *     not documents); hidden files (`.DS_Store`) and legacy `.meta.json`
 *     sidecars, which the file reconciler ignores too.
 *   - **Left in place**: a file a `files` row (storageKey `_general/<path>`)
 *     still stands behind. Startup reconciliation gives every loose file an
 *     `orphaned` tracking row, so a row only counts when it is more than that:
 *     a status other than `orphaned`, a link to a message or other owner, or a
 *     character naming it (`lib/file-storage/record-references.ts`).
 *   - **Copied** through `storeMountFile`, the store's one write door, so the
 *     file is indexed, linked, chunked and queued for embedding like any other
 *     store write. Images are normalized to WebP there as everywhere else, so
 *     an image's path may change extension.
 *   - **Never overwrites.** When the store already holds the same bytes at
 *     that path (or at a numbered sibling this migration made on an earlier
 *     pass; for an image, at its `.webp` name and as the store transcoded
 *     it), the file counts as already there. When it holds something else,
 *     the copy takes the first free name of the form `Name (2).md`.
 *   - **Archived**, once its copy is in the store: the original is moved (not
 *     deleted) to `_general/_general_store_archive/<same path>`, the pattern
 *     earlier migrations used. The `_archive` suffix keeps the reconciler and
 *     the scanner out of it. Nothing is deleted; the `orphaned` tracking rows
 *     of moved files are retired by the next reconciliation, as for any file
 *     that leaves the files directory.
 *
 * Empty directories are not mirrored: a folder with no files holds nothing to
 * lose, and mirroring would also recreate the retired `reports/` shelf.
 *
 * Idempotent: a moved file is no longer under `_general/`; a file whose copy
 * landed but whose archive move failed finds its own bytes in the store on the
 * next pass and is only archived. A pass with a failed file reports failure,
 * and as a `resumable` data pass it is deferred to the next boot without
 * stopping this one.
 *
 * Migration ID: move-general-doc-files-to-store-v1
 */

import type { Dirent } from 'fs';
import fsPromises from 'fs/promises';
import path from 'path';
import { createHash } from 'crypto';
import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import { reportProgress } from '../lib/progress';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
  sqliteColumnExists,
} from '../lib/database-utils';
import { getFilesDir } from '../../lib/paths';
import { getRepositories } from '../../lib/repositories/factory';
import { getMountIndexSQLiteClient } from '../../lib/database/backends/sqlite/mount-index-client';
import { loadMountIndexConfig } from '../../lib/database/config';
import { getGeneralMountPointId } from '../../lib/instance-settings';
import { storeMountFile } from '../../lib/mount-index/store-file';
import { destExists } from '../../lib/mount-index/file-ops';
import { possibleStoredBlobPaths } from '../../lib/mount-index/blob-transcode';
import { transcodeBlobForStore } from '../../lib/mount-index/normalize-blob-image';
import { mimeForExtension } from '../../lib/mount-index/path-utils';
import { FileOpError } from '../../lib/mount-index/file-op-error';
import { hasOwnerLinks, loadCharacterFileReferences } from '../../lib/file-storage/record-references';
import type { DocMountPoint } from '../../lib/schemas/mount-index.types';

const MIGRATION_ID = 'move-general-doc-files-to-store-v1';
const LOG_CONTEXT = { context: `migration.${MIGRATION_ID}` };

/** Where the originals go once their copies are in the store. */
const ARCHIVE_DIR_NAME = '_general_store_archive';
/** The retired capabilities-report route wrote here; those are not documents. */
const CAPABILITIES_REPORT_PATTERN = /^capabilities-report-.*\.md$/i;
/** Numbered names tried before a file is given up as unplaceable. */
const MAX_NAME_ATTEMPTS = 999;

interface GeneralFileCandidate {
  absolutePath: string;
  /** Path under `_general/`, forward slashes — also the path in the store. */
  relativePath: string;
}

interface FilesRowRef {
  id: string;
  fileStatus: string | null;
  linkedTo: string | null;
}

/** A directory the migration never walks into: an earlier pass's safety net. */
function isArchiveDirName(name: string): boolean {
  return name.endsWith('_archive');
}

/** Hidden files and legacy sidecars, which the file reconciler ignores too. */
function isIgnoredFileName(name: string): boolean {
  return name.startsWith('.') || name.endsWith('.meta.json');
}

function isCapabilitiesReport(relativePath: string): boolean {
  const segments = relativePath.split('/');
  return segments.length === 2 && segments[0] === 'reports' && CAPABILITIES_REPORT_PATTERN.test(segments[1]);
}

/**
 * Every file under `_general/` this migration may carry into the store, in a
 * stable order. Walks with an explicit stack so the loading screen can show
 * folders scanned against folders known.
 */
async function walkGeneralFiles(generalDir: string): Promise<GeneralFileCandidate[]> {
  const out: GeneralFileCandidate[] = [];
  const pending: string[] = [''];
  let scanned = 0;

  while (pending.length > 0) {
    const currentRel = pending.pop() as string;
    scanned++;
    reportProgress(scanned, scanned + pending.length, 'folders scanned');

    let entries: Dirent[];
    try {
      entries = await fsPromises.readdir(currentRel ? path.join(generalDir, currentRel) : generalDir, { withFileTypes: true });
    } catch (error) {
      logger.warn('Could not read a folder under _general/; leaving it be', {
        ...LOG_CONTEXT,
        folder: currentRel || '.',
        error: error instanceof Error ? error.message : String(error),
      });
      continue;
    }

    for (const entry of entries) {
      const childRel = currentRel ? `${currentRel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (isArchiveDirName(entry.name)) continue;
        pending.push(childRel);
      } else if (entry.isFile()) {
        if (isIgnoredFileName(entry.name) || isCapabilitiesReport(childRel)) continue;
        out.push({ absolutePath: path.join(generalDir, ...childRel.split('/')), relativePath: childRel });
      }
    }
  }

  out.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  return out;
}

/** `Notes/Amy.md` → `Notes/Amy (2).md`. */
function numberedPath(relativePath: string, attempt: number): string {
  const ext = path.posix.extname(relativePath);
  const dir = path.posix.dirname(relativePath);
  const stem = path.posix.basename(relativePath, ext);
  const name = `${stem} (${attempt})${ext}`;
  return dir === '.' ? name : `${dir}/${name}`;
}

function sha256Of(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * `files` rows keyed by storage key, for every row under `_general/`. A
 * `substr` comparison, not LIKE, because `_` is a LIKE wildcard.
 */
function loadGeneralFilesRows(): Map<string, FilesRowRef[]> {
  const byKey = new Map<string, FilesRowRef[]>();
  if (!sqliteTableExists('files')) return byKey;

  const hasStatus = sqliteColumnExists('files', 'fileStatus');
  const hasLinks = sqliteColumnExists('files', 'linkedTo');
  const db = getSQLiteDatabase();
  const rows = db
    .prepare(
      `SELECT id, storageKey,
              ${hasStatus ? '"fileStatus"' : 'NULL'} AS fileStatus,
              ${hasLinks ? '"linkedTo"' : 'NULL'} AS linkedTo
         FROM "files"
        WHERE storageKey IS NOT NULL AND substr(storageKey, 1, 9) = '_general/'`
    )
    .all() as Array<FilesRowRef & { storageKey: string }>;

  let index = 0;
  for (const row of rows) {
    index++;
    reportProgress(index, rows.length, 'file records');
    const list = byKey.get(row.storageKey) ?? [];
    // Without a status column an orphan tracking row cannot be told from a
    // real one, so every row stands behind its file.
    list.push({ id: row.id, fileStatus: hasStatus ? row.fileStatus : 'unknown', linkedTo: row.linkedTo });
    byKey.set(row.storageKey, list);
  }
  logger.debug('Loaded files rows under _general/', { ...LOG_CONTEXT, rows: rows.length, keys: byKey.size });
  return byKey;
}

function parseLinkedTo(raw: string | null): unknown[] | null {
  if (raw === null || raw === undefined || raw === '') return null;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [raw];
  } catch {
    // Unreadable, so it may well name an owner: count it as a link.
    return [raw];
  }
}

/** True when some row behind this storage key is more than a reconciler orphan. */
function isStoodBehind(rows: FilesRowRef[] | undefined, characterReferences: ReadonlySet<string>): boolean {
  if (!rows || rows.length === 0) return false;
  return rows.some(
    (row) =>
      row.fileStatus !== 'orphaned' ||
      hasOwnerLinks({ linkedTo: parseLinkedTo(row.linkedTo) }) ||
      characterReferences.has(row.id)
  );
}

type PlaceOutcome =
  | { kind: 'copied'; relativePath: string; renamed: boolean }
  | { kind: 'already-present'; relativePath: string };

/**
 * Put one file's bytes into the store without overwriting anything: the
 * requested path when it is free, the same bytes found where an earlier pass
 * put them, or the first free numbered name.
 *
 * An image is stored transcoded (`pic.png` lands as `pic.webp`, with the
 * WebP's sha256), so "where an earlier pass put them" is every path the store
 * may have written for the name (`possibleStoredBlobPaths`), and "the same
 * bytes" is either the original's hash or the hash of what the store makes of
 * it (`transcodeBlobForStore`, the store's own transcode). Without that, a
 * retry after a failed archive move copied the image again as `pic (2).webp`.
 */
async function placeInStore(store: DocMountPoint, relativePath: string, data: Buffer): Promise<PlaceOutcome> {
  const repos = getRepositories();
  const sha256 = sha256Of(data);
  const mimeType = mimeForExtension(relativePath);

  // What the store would hold for these bytes at this path; computed once,
  // and only when a stored image's hash differs from the original's.
  let storedSha256: string | null = null;
  const sameContent = async (target: string, linkSha256: string | undefined): Promise<boolean> => {
    if (!linkSha256) return false;
    if (linkSha256 === sha256) return true;
    // Only an image is ever stored as other bytes than it was handed.
    if (!mimeType.startsWith('image/')) return false;
    if (storedSha256 === null) {
      storedSha256 = (await transcodeBlobForStore({ mountPointId: store.id, relativePath: target, data, mimeType })).sha256;
      logger.debug('Computed the stored form of an image to compare with the store', {
        ...LOG_CONTEXT,
        relativePath,
        transcoded: storedSha256 !== sha256,
      });
    }
    return linkSha256 === storedSha256;
  };

  for (let attempt = 1; attempt <= MAX_NAME_ATTEMPTS; attempt++) {
    const target = attempt === 1 ? relativePath : numberedPath(relativePath, attempt);

    // Every path the store may have written for this name: the name itself
    // and, for an image, its `.webp` form.
    let taken = false;
    for (const candidate of possibleStoredBlobPaths(target, mimeType)) {
      if (!(await destExists(store, candidate))) continue;
      const link = await repos.docMountFileLinks.findByMountPointAndPath(store.id, candidate);
      if (await sameContent(candidate, link?.sha256)) {
        return { kind: 'already-present', relativePath: link?.relativePath ?? candidate };
      }
      taken = true;
    }
    if (taken) {
      logger.debug('Store path taken by different content; trying the next name', {
        ...LOG_CONTEXT,
        relativePath: target,
      });
      continue;
    }

    try {
      const stored = await storeMountFile({
        mountPointId: store.id,
        relativePath: target,
        data,
        originalFileName: path.posix.basename(relativePath),
        collisionStrategy: 'error-if-exists',
      });
      return { kind: 'copied', relativePath: stored.relativePath, renamed: attempt > 1 };
    } catch (error) {
      // An image is stored as WebP, so its stored path can collide where the
      // requested one did not. Take the next name rather than overwrite.
      if (error instanceof FileOpError && error.code === 'DEST_EXISTS') {
        logger.debug('Stored path already taken; trying the next name', {
          ...LOG_CONTEXT,
          relativePath: target,
          error: error.message,
        });
        continue;
      }
      throw error;
    }
  }

  throw new Error(`No free name for ${relativePath} in the Quilltap General store after ${MAX_NAME_ATTEMPTS} tries`);
}

async function pathExists(absolutePath: string): Promise<boolean> {
  try {
    await fsPromises.lstat(absolutePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Move the original under the archive. A rename replaces whatever is at its
 * destination, so an earlier archived copy at the same path is kept by taking
 * a numbered name instead.
 */
async function archiveOriginal(generalDir: string, candidate: GeneralFileCandidate): Promise<string> {
  const archiveRoot = path.join(generalDir, ARCHIVE_DIR_NAME);
  for (let attempt = 1; attempt <= MAX_NAME_ATTEMPTS; attempt++) {
    const archiveRel = attempt === 1 ? candidate.relativePath : numberedPath(candidate.relativePath, attempt);
    const destination = path.join(archiveRoot, ...archiveRel.split('/'));
    if (await pathExists(destination)) continue;
    await fsPromises.mkdir(path.dirname(destination), { recursive: true });
    await fsPromises.rename(candidate.absolutePath, destination);
    return `${ARCHIVE_DIR_NAME}/${archiveRel}`;
  }
  throw new Error(`No free archive name for ${candidate.relativePath}`);
}

function result(
  startTime: number,
  success: boolean,
  itemsAffected: number,
  message: string,
  error?: string
): MigrationResult {
  return {
    id: MIGRATION_ID,
    success,
    itemsAffected,
    message,
    ...(error ? { error } : {}),
    durationMs: Date.now() - startTime,
    timestamp: new Date().toISOString(),
  };
}

export const moveGeneralDocFilesToStoreMigration: Migration = {
  id: MIGRATION_ID,
  description:
    'Copy the loose files under files/_general/ into the Quilltap General store at the same paths, then move the originals into _general/_general_store_archive/',
  introducedInVersion: '4.16.0',
  // A failed file leaves its original where it was and nothing else depends
  // on this pass, so a failure defers it to the next boot instead of stopping
  // this one; shouldRun still finds the file then.
  resumable: true,
  dependsOn: [
    // The store must exist.
    'provision-general-mount-v1',
    // The 4.4 sweep claims `_general/` on the old mount-index shape; it goes first.
    'migrate-remaining-general-to-uploads-v1',
    // storeMountFile writes link rows with the policy flags and link groups.
    'add-doc-mount-file-links-v1',
    'add-doc-mount-file-policy-flags-v1',
    'add-doc-mount-link-groups-v1',
    // Character file references are read from the post-cutover characters table.
    'cutover-characters-to-vault-v1',
  ],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    const generalDir = path.join(getFilesDir(), '_general');
    try {
      const stat = await fsPromises.stat(generalDir);
      if (!stat.isDirectory()) return false;
    } catch {
      return false;
    }
    const candidates = await walkGeneralFiles(generalDir);
    logger.debug('Loose files under _general/ to consider', { ...LOG_CONTEXT, candidates: candidates.length });
    return candidates.length > 0;
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    let copied = 0;
    let renamed = 0;
    let alreadyPresent = 0;
    let leftInPlace = 0;
    let archiveFailures = 0;
    let errors = 0;

    try {
      const generalId = await getGeneralMountPointId();
      if (!generalId) {
        const message =
          'The Quilltap General store is not set up on this instance, so the loose files under _general/ have nowhere to go; nothing was moved';
        logger.error(message, LOG_CONTEXT);
        return result(startTime, false, 0, message, 'missing instance_settings.generalMountPointId');
      }

      // The store write door reaches the mount index through its repositories,
      // whose connection the app normally opens after migrations. Open it here
      // first, as the project cutover does.
      const mountIndexDb = getMountIndexSQLiteClient(loadMountIndexConfig());
      if (!mountIndexDb) {
        const message = 'The mount-index database could not be opened; nothing was moved';
        logger.error(message, LOG_CONTEXT);
        return result(startTime, false, 0, message, 'mount index unavailable');
      }

      const repos = getRepositories();
      const store = await repos.docMountPoints.findById(generalId);
      if (!store) {
        const message = `instance_settings names ${generalId} as the Quilltap General store, but no such store exists; nothing was moved`;
        logger.error(message, LOG_CONTEXT);
        return result(startTime, false, 0, message, 'Quilltap General store row missing');
      }
      if (!store.enabled) {
        logger.warn('The Quilltap General store is disabled; moving the files into it anyway so they are not lost', {
          ...LOG_CONTEXT,
          mountPointId: store.id,
        });
      }

      const generalDir = path.join(getFilesDir(), '_general');
      const candidates = await walkGeneralFiles(generalDir);
      logger.info('Moving loose General-scope files into the Quilltap General store', {
        ...LOG_CONTEXT,
        mountPointId: store.id,
        candidates: candidates.length,
      });

      const filesRows = loadGeneralFilesRows();
      // Only read the characters when some row could be one they name. A
      // failure here aborts the pass: without the answer, a referenced file
      // could be moved out from under its row.
      const characterReferences: ReadonlySet<string> =
        filesRows.size > 0 ? await loadCharacterFileReferences(repos) : new Set<string>();

      let index = 0;
      for (const candidate of candidates) {
        index++;
        reportProgress(index, candidates.length, 'files');
        const storageKey = `_general/${candidate.relativePath}`;

        if (isStoodBehind(filesRows.get(storageKey), characterReferences)) {
          leftInPlace++;
          logger.info('Leaving a file a files row still stands behind', {
            ...LOG_CONTEXT,
            relativePath: candidate.relativePath,
            fileIds: (filesRows.get(storageKey) ?? []).map((row) => row.id),
          });
          continue;
        }

        let outcome: PlaceOutcome;
        try {
          const data = await fsPromises.readFile(candidate.absolutePath);
          outcome = await placeInStore(store, candidate.relativePath, data);
        } catch (error) {
          errors++;
          logger.error('Could not copy a file into the Quilltap General store; left it where it was', {
            ...LOG_CONTEXT,
            relativePath: candidate.relativePath,
            error: error instanceof Error ? error.message : String(error),
          });
          continue;
        }

        if (outcome.kind === 'copied') {
          copied++;
          if (outcome.renamed) renamed++;
        } else {
          alreadyPresent++;
        }
        logger.debug('File is in the Quilltap General store', {
          ...LOG_CONTEXT,
          from: candidate.relativePath,
          to: outcome.relativePath,
          outcome: outcome.kind,
        });

        try {
          const archivedAs = await archiveOriginal(generalDir, candidate);
          logger.debug('Original moved to the archive', {
            ...LOG_CONTEXT,
            relativePath: candidate.relativePath,
            archivedAs: `_general/${archivedAs}`,
          });
        } catch (error) {
          // The copy is safe in the store; the next pass finds it and archives.
          archiveFailures++;
          logger.warn('Copied a file but could not move the original to the archive', {
            ...LOG_CONTEXT,
            relativePath: candidate.relativePath,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }

      const failed = errors + archiveFailures;
      const message =
        `Copied ${copied} file(s) into the Quilltap General store (${renamed} under a numbered name), ` +
        `${alreadyPresent} already there, ${leftInPlace} left in place for their files rows, ` +
        `${errors} copy failure(s), ${archiveFailures} archive failure(s)`;
      if (failed > 0) {
        logger.warn(message, LOG_CONTEXT);
      } else {
        logger.info(message, LOG_CONTEXT);
      }
      return result(
        startTime,
        failed === 0,
        copied + alreadyPresent,
        message,
        failed > 0 ? `${failed} file(s) not fully moved; the next boot tries again` : undefined
      );
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Moving the loose General-scope files aborted', { ...LOG_CONTEXT, error: errorMessage });
      return result(startTime, false, copied + alreadyPresent, 'Moving the loose General-scope files aborted', errorMessage);
    }
  },
};
