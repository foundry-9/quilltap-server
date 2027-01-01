/**
 * Mount Index Path Resolution Utilities
 *
 * Utilities for resolving and managing file paths in document stores with
 * explicit folder entities. Used by database-backed stores to navigate,
 * validate, and create folder hierarchies.
 *
 * All paths are POSIX-style with forward slashes, regardless of OS.
 * Root folder is represented as parentId=null or path=''.
 *
 * @module mount-index/folder-paths
 */

import { getRepositories } from '@/lib/repositories/locator';
import { logger } from '@/lib/logger';
import { getJobFolderEnsureCache, jobFilledFolder, jobMoves, type EnsuredFolderMemo } from '@/lib/background-jobs/child/job-folder-cache';
import { getErrorMessage } from '@/lib/error-utils';
import { isJobChild } from '@/lib/process/runtime';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { DatabaseStoreError, type NoRoomReason } from './database-store-error';
import { foldStorePath, isInsideStoreFolder } from './store-path-fold';
import { guardStoreWriteById, loadStoreForWrite, type StoreWriteGuardContext } from './store-write-guard';

/** What keeps a file or a folder from having a path ({@link findInTheWay}). */
export interface InTheWay {
  /** The part of the path that is something else. */
  path: string;
  reason: NoRoomReason;
}

/**
 * The rule of a database store that one path is a file or a folder, and never
 * both: no file at a folder above the path, no folder where a file is to go, and
 * no file where a folder is to go. The shallowest thing in the way, or null.
 * {@link assertRoomInStore} asks it of the store; the importer asks it of the
 * store and the bundle together.
 */
export async function findInTheWay(
  relativePath: string,
  as: 'file' | 'folder',
  at: { file: (path: string) => boolean | Promise<boolean>; folder: (path: string) => boolean | Promise<boolean> },
): Promise<InTheWay | null> {
  const segments = relativePath.split('/');
  for (let depth = 1; depth < segments.length; depth += 1) {
    const above = segments.slice(0, depth).join('/');
    if (await at.file(above)) return { path: above, reason: 'below-file' };
  }
  if (as === 'file') return (await at.folder(relativePath)) ? { path: relativePath, reason: 'folder-there' } : null;
  return (await at.file(relativePath)) ? { path: relativePath, reason: 'file-there' } : null;
}

const NO_ROOM: Record<NoRoomReason, string> = {
  'folder-there': 'is a folder, so no file can have that path.',
  'file-there': 'is a file, so no folder can have that path.',
  'below-file': 'is a file, so nothing can be put inside it.',
};

/** The refusal of a path that has no room, which names what is in the way. */
export function noRoomError({ path, reason }: InTheWay): DatabaseStoreError {
  return new DatabaseStoreError(`"${path}" ${NO_ROOM[reason]}`, 'PATH_TAKEN', reason);
}

/** {@link assertRoomInStore}, of a store known to be in the database and a normalized path. */
async function refuseWithoutRoom(mountPointId: string, relativePath: string, as: 'file' | 'folder', leavingLinkId?: string): Promise<void> {
  const { docMountFileLinks, docMountFolders } = getRepositories();
  // A folder this job made is only buffered, and no read shows it. Nor does one
  // show what the job moved, which has left its path and has the one it went to.
  const madeInJob = getJobFolderEnsureCache();
  const moved = jobMoves();
  // The strict reads: one that failed must not pass for a path that is free.
  const inTheWay = await withStrictRepositoryFailures(() => findInTheWay(relativePath, as, {
    file: async (at) => {
      if (moved.fileTo(mountPointId, at)) return true;
      const link = await docMountFileLinks.findByMountPointAndPath(mountPointId, at);
      return link != null && link.id !== leavingLinkId && !moved.away(link.id, mountPointId, at);
    },
    folder: async (at) => {
      for (const id of moved.foldersTo(at)) {
        if ((await docMountFolders.findById(id))?.mountPointId === mountPointId) return true;
      }
      const folder = madeInJob?.get(`${mountPointId}:${foldStorePath(at)}`)
        ?? await docMountFolders.findByMountPointAndPath(mountPointId, at);
      return folder != null && !moved.away(folder.id, mountPointId, at);
    },
  }));
  if (!inTheWay) return;
  logger.debug('A path of a database store is no place for a new file or folder', {
    context: 'folder-paths.assertRoomInStore', mountPointId, relativePath, as, inTheWay: inTheWay.path, reason: inTheWay.reason,
  });
  throw noRoomError(inTheWay);
}

/**
 * Refuse to give a new file or folder a path that has no room for it
 * ({@link findInTheWay}, #1138 and #1144 for a folder-backed store, where the
 * disk and `assertNoUploadAlong` see to it and nothing is asked here).
 *
 * For what is new at the path only. An earlier version could leave a file and a
 * folder with one path, and such a file can still be saved, moved away and
 * deleted: a writer that may find its file there asks {@link assertRoomToSave}.
 * In the job child the answer is of now, with what the job itself has made and
 * moved, and not of when the parent applies the write.
 *
 * @param leavingLinkId The file that is being moved. It leaves its path, so it is
 *   not in its own way: `notes.md` can go to `notes.md/notes.md`
 * @throws DatabaseStoreError `PATH_TAKEN`, with `noRoom` for what is in the way
 */
export async function assertRoomInStore(
  mountPointId: string,
  relativePath: string,
  as: 'file' | 'folder',
  { leavingLinkId }: { leavingLinkId?: string } = {},
): Promise<void> {
  const at = normalizePath(relativePath);
  if (!at) return;
  const store = await withStrictRepositoryFailures(() => getRepositories().docMountPoints.findById(mountPointId));
  // Null for a store the running job made: a database one.
  if (store && store.mountType !== 'database') return;
  await refuseWithoutRoom(mountPointId, at, as, leavingLinkId);
}

/** {@link assertRoomInStore} for a write that makes a file, or saves the one that is there. */
export async function assertRoomToSave(mountPointId: string, relativePath: string): Promise<void> {
  const there = await withStrictRepositoryFailures(() =>
    getRepositories().docMountFileLinks.findByMountPointAndPath(mountPointId, normalizePath(relativePath)));
  if (!there) await assertRoomInStore(mountPointId, relativePath, 'file');
}

/**
 * The same for a folder that has no row. One that has files in it is there in
 * all but its row, whatever else has its path, and gets the row back: its files
 * can be listed, saved and moved out again.
 */
async function assertRoomForFolder(mountPointId: string, folderPath: string, leavingLinkId?: string): Promise<void> {
  try {
    await refuseWithoutRoom(mountPointId, folderPath, 'folder', leavingLinkId);
  } catch (error) {
    if (!(error instanceof DatabaseStoreError)) throw error;
    const links = await withStrictRepositoryFailures(() => getRepositories().docMountFileLinks.findByMountPointId(mountPointId));
    if (!links.some((link) => isInsideStoreFolder(link.relativePath, folderPath))) throw error;
    logger.debug('A folder at or below the path of a file has files already; its row is made', {
      context: 'folder-paths.ensureFolder', mountPointId, folderPath,
    });
  }
}

/**
 * Idempotently create all missing folder segments along a path.
 *
 * `folderPath` is the directory path only (not including a filename).
 * Empty string means root and returns null.
 * Otherwise walks from root, creating missing segments, and returns the leaf folder ID.
 *
 * Transaction-safe under concurrent calls via ON CONFLICT DO NOTHING semantics:
 * if a segment already exists, the create fails gracefully and we look it up.
 *
 * @param mountPointId The mount point ID
 * @param folderPath The directory path ('' for root; e.g. 'foo/bar')
 * @param made Takes the ids of the folders that had to be made, outermost first
 * @param leavingLinkId The file the folder is made for, when it is being moved ({@link assertRoomInStore})
 * @returns The leaf folder ID, or null for root
 * @throws FileOpError('MOUNT_NOT_FOUND') when a folder has to be made and the
 *   store is not there, and the read's error when that could not be read
 * @throws StoreShutError when a folder has to be made and the store is switched
 *   off or being converted; a folder that is there is answered as it is
 * @throws DatabaseStoreError('PATH_TAKEN') when a folder has to be made at or
 *   below the path of a file ({@link assertRoomInStore}); none is made then
 */
export async function ensureFolderPath(
  mountPointId: string,
  folderPath: string,
  made?: string[],
  leavingLinkId?: string,
): Promise<string | null> {
  return (await ensureFolder(mountPointId, folderPath, made, leavingLinkId))?.id ?? null;
}

/**
 * {@link ensureFolderPath}, answering the leaf folder's stored-casing path as
 * well as its id. For a caller that needs both: in the job child a folder made
 * here is only buffered, so reading it back by path finds nothing (#1110).
 *
 * The ids of the folders it had to make are added to `made`, outermost first.
 * In the job child the list stays live: if the job later asks for one of those
 * folders without a list of its own, as `doc_create_folder` and a document
 * write do, the folder is wanted for itself and is taken off the list (#1120).
 */
export async function ensureFolder(
  mountPointId: string,
  folderPath: string,
  made?: string[],
  leavingLinkId?: string,
): Promise<EnsuredFolderMemo | null> {
  return makeMissingFolders(mountPointId, folderPath, { made, leavingLinkId, guarded: true });
}

/**
 * The folder rows of a path, made without asking whether the store takes a write:
 * for the index of a folder that is on disk already, for a sync that has begun
 * (it asked before its first change), and for a store that an import is making,
 * which is marked as being converted. Answers the leaf folder's id. Any other
 * writer asks {@link ensureFolderPath}.
 */
export async function ensureFolderRows(mountPointId: string, folderPath: string): Promise<string | null> {
  return (await makeMissingFolders(mountPointId, folderPath, { guarded: false }))?.id ?? null;
}

/**
 * The path a file made at `relativePath` of a database store gets: the folders
 * that are there as the store spells them, and the rest as given. The walk is
 * {@link ensureFolder}'s, and makes nothing. A folder the running job has made
 * counts.
 *
 * @throws the read's error
 */
export async function storedFolderSpelling(mountPointId: string, relativePath: string): Promise<string> {
  const segments = relativePath.split('/');
  const madeInJob = getJobFolderEnsureCache();
  const { docMountFolders } = getRepositories();
  return withStrictRepositoryFailures(async () => {
    let at = '';
    for (let depth = 0; depth < segments.length - 1; depth += 1) {
      const asked = at ? `${at}/${segments[depth]}` : segments[depth];
      const folder = madeInJob?.get(`${mountPointId}:${foldStorePath(asked)}`)
        ?? await docMountFolders.findByMountPointAndPath(mountPointId, asked);
      if (!folder) return [asked, ...segments.slice(depth + 1)].join('/');
      at = folder.path;
    }
    return at ? `${at}/${segments[segments.length - 1]}` : relativePath;
  });
}

async function makeMissingFolders(
  mountPointId: string,
  folderPath: string,
  { made, leavingLinkId, guarded }: { made?: string[]; leavingLinkId?: string; guarded: boolean },
): Promise<EnsuredFolderMemo | null> {
  const normalized = normalizePath(folderPath);

  // Empty path = root
  if (!normalized) {
    return null;
  }

  const repos = await getRepositories();
  const segments = normalized.split('/').filter(s => s.length > 0);

  // In a forked job child, repository writes are buffered and reads use a
  // readonly connection (no read-your-writes). Without this per-job memo, a
  // second ensureFolderPath for a path already ensured earlier in the SAME
  // job would miss the buffered create on the lookup below and buffer a
  // duplicate docMountFolders.create — a unique-constraint poison write that
  // atomically rolls back the whole job at apply time. The memo holds the id
  // we already ensured this job so the duplicate is never created. It is null
  // outside a job scope (the parent path), where read-your-writes suffices.
  const folderCache = getJobFolderEnsureCache();

  // The folder namespace is case-insensitive (ASCII letters only, so `CAFÉ` is
  // not `Café`: the memo's key folds as the lookup does) and case-preserving: a
  // segment that matches an existing folder except for casing reuses that folder, and
  // the walk continues under the folder's STORED casing (`current` holds
  // the canonical prefix) so newly-created deeper segments get consistent
  // `path` values.
  let current: EnsuredFolderMemo | null = null;
  let storeIsThere = false;
  const askForStore = async (door: StoreWriteGuardContext) => {
    if (guarded) return guardStoreWriteById(mountPointId, 'createFolder', door);
    return loadStoreForWrite(mountPointId, 'createFolder', door);
  };

  for (const segment of segments) {
    // Build the path for this segment (canonical prefix + requested leaf)
    const requestedPath: string = current ? `${current.path}/${segment}` : segment;
    const cacheKey = `${mountPointId}:${foldStorePath(requestedPath)}`;

    // Already ensured (found or created) this folder earlier in the same job?
    const memoized = folderCache?.get(cacheKey);
    if (memoized) {
      if (memoized.madeForMove && !made) {
        const at = memoized.madeForMove.indexOf(memoized.id);
        if (at !== -1) memoized.madeForMove.splice(at, 1);
        delete memoized.madeForMove;
        logger.debug('A folder this job made for a move is now wanted for itself', {
          context: 'folder-paths.ensureFolder', mountPointId, folderId: memoized.id, path: memoized.path,
        });
      }
      current = memoized;
      continue;
    }

    let madeForMove: string[] | undefined;
    // Try to find the existing folder (case-insensitive)
    let folder = await repos.docMountFolders.findByMountPointAndPath(mountPointId, requestedPath);

    if (!folder) {
      if (!storeIsThere) {
        const door = { door: 'folder-paths.ensureFolder', relativePath: normalized };
        const store = await askForStore(door);
        // The whole path, before the first of its folders is made.
        if (!store || store.mountType === 'database') await assertRoomForFolder(mountPointId, normalized, leavingLinkId);
        storeIsThere = true;
      }
      // Create it if it doesn't exist
      try {
        folder = await repos.docMountFolders.create({
          mountPointId,
          parentId: current?.id ?? null,
          name: segment,
          path: requestedPath,
        });
        made?.push(folder.id);
        madeForMove = made;
      } catch (error) {
        // On conflict (concurrent creation), look it up
        const existing = await repos.docMountFolders.findByMountPointAndPath(mountPointId, requestedPath);
        if (existing) {
          folder = existing;
        } else {
          logger.error('Failed to create or find folder segment', {
            context: 'folder-paths.ensureFolderPath',
            mountPointId,
            segment,
            path: requestedPath,
            error: getErrorMessage(error),
          });
          throw error;
        }
      }
    }

    current = { id: folder.id, path: folder.path, ...(madeForMove ? { madeForMove } : {}) };
    folderCache?.set(cacheKey, current);
  }

  return current;
}

/**
 * Check if a folder has any contents (child folders, documents, or blobs).
 *
 * Returns true if the folder has at least one child folder, document, or blob.
 * Used to determine whether a folder can be safely deleted. In the job child
 * that includes a document the job wrote there, a file it moved there and a
 * folder it made or moved there, none of them committed yet.
 *
 * @param mountPointId The mount point ID
 * @param folderId The folder ID
 * @returns True if the folder has contents
 */
export async function folderHasContents(
  mountPointId: string,
  folderId: string,
): Promise<boolean> {
  const repos = await getRepositories();

  // Check for child folders
  const childFolders = await repos.docMountFolders.findChildren(mountPointId, folderId);
  if (childFolders.length > 0) {
    return true;
  }

  // Check for any link (file or document) under this folder. Post-refactor
  // folder membership lives on the link row, not on doc_mount_files /
  // doc_mount_documents.
  const links = await repos.docMountFileLinks.findByMountPointId(mountPointId);
  if (links.some(l => l.folderId === folderId)) {
    return true;
  }

  // The listing above drops the files the job has deleted but does not show
  // the documents it created, so without this a folder emptied and written to
  // again in one job looked empty, and its row was deleted from under the new
  // document (#1106). The folder read answers through the job's own writes.
  // No read shows what the job moved, or a folder it made, so the job itself
  // is asked for those (#1110).
  const folder = isJobChild() ? await repos.docMountFolders.findById(folderId) : null;
  if (folder) {
    if (jobFilledFolder(mountPointId, folderId, folder.path)) return true;
    const documents = await repos.docMountDocuments.findManyByMountPointsInFolder(
      [mountPointId], folder.path, '', { recursive: true },
    );
    if (documents.length > 0) {
      logger.debug('Folder holds documents this job wrote', { mountPointId, folderId, documents: documents.length });
      return true;
    }
  }

  // Check for blobs with this folderId (if repo exists)
  // Note: blobs don't have folderId yet; this is placeholder for completeness
  // and will be revisited in Phase B when blob folder support is added.

  return false;
}

// ============================================================================
// Helper: Path normalization
// ============================================================================

/**
 * Normalize a path to use forward slashes and remove trailing slashes.
 * Does not require the path to exist.
 *
 * @param path The path to normalize
 * @returns The normalized path
 */
function normalizePath(path: string): string {
  // Convert backslashes to forward slashes (Windows paths)
  let normalized = path.replace(/\\/g, '/');

  // Remove trailing slashes
  normalized = normalized.replace(/\/+$/, '');

  // Collapse multiple slashes
  normalized = normalized.replace(/\/+/g, '/');

  return normalized;
}
