/**
 * The index half of a change to a folder-backed store's files.
 *
 * A write, move or delete in such a store happens on disk the moment it is
 * asked for, in either process, so its index entry has to change then too. In
 * the job child a repository write is only buffered until the job ends, and by
 * that time the store's folder watcher has indexed the disk as it is. The link
 * the job meant to move may stand for a newer file at the old path, and
 * replaying the move failed and took every other document change of the turn
 * with it (#1116). The chunks the job made of an edited file replaced the
 * watcher's newer ones, embeddings and all (#1121). So
 * {@link changeFolderStoreIndex} sends the change to the parent, which makes
 * it at once on the live rows, outside the job's batch. A job that fails
 * afterwards leaves the index changed, as it leaves the disk.
 *
 * An upload whose bytes such a store keeps in the database has nothing on disk,
 * and its move and its delete go the same way all the same. The path it leaves
 * is free on disk at once, so a file the job then puts there is indexed while a
 * buffered delete still waits: on the upload's own row, which that delete took
 * away with the new file's chunks when the job ended (#1131).
 *
 * In a database-backed store the index is the store, and a job's changes stay
 * buffered with the rest of its work; nothing here is for one.
 *
 * The callers (`file-ops.ts`, `folder-ops.ts`, the document core's
 * `write.ts`) have asked the writers' guard and changed the disk.
 *
 * @module mount-index/folder-store-index
 */

import path from 'path';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories } from '@/lib/repositories/factory';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import { isUnderDisguisesFolder } from '@/lib/disguises/folders';
import { callParent } from '@/lib/process/parent-call';
import { isJobChild } from '@/lib/process/runtime';
import { getErrorMessage } from '@/lib/error-utils';
import { emitDocumentMoved } from './db-store-events';
import { ensureFolderPath } from './folder-paths';
import { withIndexPathLock } from './index-path-lock';
import { reindexLinkGroupSiblings } from './link-groups';
import { publishMountChange } from './realtime';
import { resolveFsAbsolute } from './resolve-fs-absolute';
import { detectFileType, indexedFileType, processMountFile, removeMountFile } from './scanner';
import { detectNativeText } from './path-utils';
import { foldStorePath, sameStorePath } from './store-path-fold';
import { findUploadHiddenBy, indexedEntryPathAt, indexedPlaceOf, type IndexedPlace } from './indexed-place';

const logger = createServiceLogger('MountIndex:FolderStoreIndex');

interface StorePath {
  mountPointId: string;
  relativePath: string;
}

/** What happened on disk, for the index to follow. Plain data: it crosses to the parent. */
export type FolderStoreIndexChange =
  /** `overUpload`: the write may have replaced an upload kept in the database, whose entry is the file's now. */
  | { kind: 'file-written'; file: StorePath; overUpload?: boolean }
  | { kind: 'file-moved'; linkId: string; from: StorePath; to: StorePath }
  | { kind: 'file-removed'; file: StorePath }
  | { kind: 'upload-removed'; linkId: string; file: StorePath }
  | { kind: 'folder-moved'; mountPointId: string; fromPath: string; toPath: string }
  | { kind: 'folder-removed'; folder: StorePath };

function storesOf(change: FolderStoreIndexChange): string[] {
  switch (change.kind) {
    case 'file-moved': return [...new Set([change.from.mountPointId, change.to.mountPointId])];
    case 'file-written':
    case 'file-removed':
    case 'upload-removed': return [change.file.mountPointId];
    case 'folder-moved': return [change.mountPointId];
    case 'folder-removed': return [change.folder.mountPointId];
  }
}

/** Bring the index in step with a change just made on disk, from either process. */
export async function changeFolderStoreIndex(change: FolderStoreIndexChange): Promise<void> {
  if (!isJobChild()) return applyChange(change);
  logger.debug('Sending an index change of a folder-backed store to the parent', { ...change });
  await callParent<void>('changeFolderStoreIndex', change);
}

/**
 * The parent's half for a change made in the job child. Tells open browsers
 * and recounts the stores too: in the child neither could be done, and a store
 * with no watcher running has nobody else to do it.
 */
export async function changeFolderStoreIndexOnHost(change: FolderStoreIndexChange): Promise<void> {
  await applyChange(change);
  for (const mountPointId of storesOf(change)) {
    publishMountChange(mountPointId);
    await getRepositories().docMountPoints.refreshStats(mountPointId).catch((err: unknown) => {
      logger.warn('Failed to refresh store stats after an index change', { mountPointId, error: getErrorMessage(err) });
    });
  }
}

async function applyChange(change: FolderStoreIndexChange): Promise<void> {
  switch (change.kind) {
    case 'file-written':
      await indexWrittenFile(change.file, change.overUpload);
      return;
    case 'file-moved': {
      const { linkId, from } = change;
      const to = await placeOfMovedEntry(linkId, change.to);
      const dir = path.posix.dirname(to.relativePath);
      const folderId = dir === '.' ? null : await ensureFolderPath(to.mountPointId, dir);
      await moveFileLink(linkId, from, to, folderId);
      return;
    }
    case 'file-removed':
      await removeMountFile(change.file.mountPointId, change.file.relativePath);
      return;
    case 'upload-removed':
      await removeUpload(change.linkId, change.file);
      return;
    case 'folder-moved':
      await moveFolderRows(change.mountPointId, change.fromPath, change.toPath);
      return;
    case 'folder-removed': {
      const { mountPointId, relativePath } = change.folder;
      const { docMountFolders } = getRepositories();
      const row = await docMountFolders.findByMountPointAndPath(mountPointId, relativePath);
      if (!row) return;
      await docMountFolders.delete(row.id);
      logger.debug('Removed filesystem folder row with the folder', { mountPointId, path: relativePath });
      return;
    }
  }
}

/**
 * Delete an upload whose bytes the store keeps in the database. By its id, and
 * only while it still is one: a row that has come to stand for a file on disk
 * is that file's.
 */
async function removeUpload(linkId: string, { mountPointId, relativePath }: StorePath): Promise<void> {
  await withIndexPathLock(mountPointId, relativePath, async () => {
    const { docMountFileLinks } = getRepositories();
    const link = await docMountFileLinks.findByIdWithContent(linkId);
    const removed = link?.source === 'database';
    if (removed) await docMountFileLinks.deleteWithGC(linkId);
    logger.debug('Asked to delete an upload kept in the database', { mountPointId, relativePath, linkId, removed });
  });
}

/**
 * Where to file the entry of a file just moved on disk to `to`. Into a linked
 * folder that is the path where the file really is (#1135), settled before the
 * entry moves so that {@link moveFileLink} meets whatever entry that path
 * already has: the file moved there keeps its own id and caption. An upload the
 * store keeps in the database moves with nothing on disk, and `moveHeldUpload`
 * has settled its path; one met here lost its place on disk to the file that was
 * moved, and must not be filed over it.
 */
async function placeOfMovedEntry(linkId: string, to: StorePath): Promise<StorePath> {
  const { docMountFileLinks, docMountPoints } = getRepositories();
  const store = await docMountPoints.findById(to.mountPointId);
  if (!store || store.mountType === 'database') return to;
  const relativePath = await indexedEntryPathAt(store, to.relativePath);
  if (sameStorePath(relativePath, to.relativePath)) return to;
  if ((await docMountFileLinks.findByIdWithContent(linkId))?.source === 'database') return to;
  logger.debug('A file moved into a linked folder is filed where it really is', {
    mountPointId: to.mountPointId, linkId, to: to.relativePath, indexedAt: relativePath,
  });
  return { mountPointId: to.mountPointId, relativePath };
}

/**
 * Whether an entry left under a link can go to the path of the file itself:
 * the store indexes that path, or neither name is of a type the indexer reads
 * (a deconverted picture). Anywhere else nothing would read the file again, and
 * the entry would keep the old text in search until the next scan.
 */
function entryCanMoveTo(store: DocMountPoint, from: string, to: string): boolean {
  return indexedFileType(store, to) !== null || (detectFileType(from) === null && detectFileType(to) === null);
}

/**
 * A file written over an upload kept in the database takes the upload's entry,
 * as the index does by itself for a name in other ASCII letters. For an accented
 * name in another letter case or Unicode form it would make a second entry
 * instead, and leave the upload's behind a file that answers to both names. So
 * the upload's entry gets the file's spelling first, when the disk takes the two
 * names for one file and the file has no entry of its own yet.
 *
 * Only for a write that was asked to replace what is there (`overUpload`): the
 * upload's bytes go with its entry. No other write may land on such a name, and
 * one that did so all the same (a file that arrived meanwhile, one another
 * program made) leaves the upload's row and bytes where they are.
 */
async function takeHiddenUpload(store: DocMountPoint, place: IndexedPlace): Promise<void> {
  const upload = await findUploadHiddenBy(store, place);
  if (!upload) return;
  const from: StorePath = { mountPointId: store.id, relativePath: upload.relativePath };
  const to: StorePath = { mountPointId: store.id, relativePath: place.relativePath };
  await withBothPathLocks(from, to, async () => {
    const { docMountFileLinks } = getRepositories();
    const current = await docMountFileLinks.findByIdWithContent(upload.id);
    const taken = await docMountFileLinks.findByMountPointAndPath(store.id, to.relativePath);
    if (current?.relativePath !== from.relativePath || current.source !== 'database' || taken) return;
    const dir = path.posix.dirname(to.relativePath);
    await docMountFileLinks.moveLink(upload.id, {
      ...to,
      fileName: path.posix.basename(to.relativePath),
      folderId: dir === '.' ? null : await ensureFolderPath(store.id, dir),
    });
    logger.debug('A file written over an upload under another spelling of its name takes its entry', {
      mountPointId: store.id, linkId: upload.id, from: from.relativePath, to: to.relativePath,
    });
  });
}

/**
 * Where to index a file just written at `relativePath`, with the index made
 * ready for it. For a path through a symbolic link that is the place of the file
 * it leads to, and an entry an earlier version made under the path as typed goes
 * (#1135): a scan would drop it. When the file has no entry of its own yet, that
 * entry moves to it instead, chunks and caption with it, provided the store
 * indexes the file there ({@link entryCanMoveTo}). An upload whose bytes the
 * store keeps in the database is a file of its own and stays, but not one whose
 * accented name the file took in another spelling ({@link takeHiddenUpload}).
 * That is only for a write told to replace what is there (`overUpload`).
 * Parent only: it changes the index at once.
 */
export async function settleWrittenPlace(
  store: DocMountPoint,
  relativePath: string,
  { overUpload = false }: { overUpload?: boolean } = {},
): Promise<IndexedPlace> {
  const place = await indexedPlaceOf(store, relativePath);
  if (overUpload) await takeHiddenUpload(store, place);
  // Paths the index cannot tell apart have one entry, and it is the file's.
  if (!place.elsewhere || sameStorePath(place.relativePath, relativePath)) return place;
  const typed: StorePath = { mountPointId: store.id, relativePath };
  const real: StorePath = { mountPointId: store.id, relativePath: place.relativePath };
  await withBothPathLocks(typed, real, async () => {
    const { docMountFileLinks } = getRepositories();
    const extra = await docMountFileLinks.findByMountPointAndPath(store.id, typed.relativePath);
    if (!extra || extra.source === 'database') return;
    const own = await docMountFileLinks.findByMountPointAndPath(store.id, real.relativePath);
    const moves = !own && entryCanMoveTo(store, typed.relativePath, real.relativePath);
    if (!moves) {
      await docMountFileLinks.deleteWithGC(extra.id);
    } else {
      const dir = path.posix.dirname(real.relativePath);
      await docMountFileLinks.moveLink(extra.id, {
        ...real,
        fileName: path.posix.basename(real.relativePath),
        folderId: dir === '.' ? null : await ensureFolderPath(store.id, dir),
      });
    }
    logger.debug('Settled an index entry that was filed under a symbolic link', {
      mountPointId: store.id, linkId: extra.id, from: typed.relativePath, to: real.relativePath, moved: moves,
    });
  });
  return place;
}

/**
 * Index a file just written on disk, new or edited, from the disk: its own
 * entry through the document indexer (the indexing lock and the theme-draft
 * rule included), then its hard-linked names, then a pass that queues whatever
 * the store has without an embedding. The pass is asked for even when the file
 * was found unchanged, since whoever indexed it first may not have asked yet.
 *
 * A file the store does not index goes to `processMountFile` directly, because
 * the document indexer passes it over: a picture that has an entry all the same
 * (a deconversion leaves them) needs its recorded checksum to follow the bytes.
 *
 * A path through a symbolic link is indexed where the file really is
 * ({@link settleWrittenPlace}).
 *
 * Best-effort: the bytes are on disk, and the next scan picks up what this missed.
 */
async function indexWrittenFile({ mountPointId, relativePath: writtenPath }: StorePath, overUpload = false): Promise<void> {
  const store = await getRepositories().docMountPoints.findById(mountPointId);
  if (!store || store.mountType === 'database') {
    logger.debug('No folder-backed store to index a written file in', { mountPointId, relativePath: writtenPath });
    return;
  }
  try {
    // Loaded when needed, as `link-groups.ts` and `readAgain` load them.
    const { reindexSingleFile } = await import('@/lib/doc-edit/reindex-file');
    const { enqueueEmbeddingJobsForMountPoint } = await import('./embedding-scheduler');
    const { relativePath, absolutePath } = await settleWrittenPlace(store, writtenPath, { overUpload });
    if (indexedFileType(store, relativePath)) {
      await reindexSingleFile(mountPointId, relativePath, absolutePath);
    } else {
      const { status } = await processMountFile(store, absolutePath, relativePath, { overUpload });
      logger.debug('Checked the entry of a written file its store does not index', { mountPointId, relativePath, status });
    }
    const siblings = await reindexLinkGroupSiblings(mountPointId, relativePath);
    const queued = await enqueueEmbeddingJobsForMountPoint(mountPointId);
    logger.debug('Indexed a file written in a folder-backed store', { mountPointId, relativePath, siblings, queued });
  } catch (err) {
    logger.warn('Could not finish indexing a written file; the next scan of its store will', {
      mountPointId,
      relativePath: writtenPath,
      error: getErrorMessage(err),
    });
  }
}

/** Hold the indexing locks of both ends of a move, always in the same order. */
async function withBothPathLocks(a: StorePath, b: StorePath, fn: () => Promise<void>): Promise<void> {
  const key = (p: StorePath) => `${p.mountPointId}\u0000${foldStorePath(p.relativePath.replace(/\\/g, '/'))}`;
  const [first, second] = key(a) <= key(b) ? [a, b] : [b, a];
  // The lock is not re-entrant, and a case-only rename has one key for both.
  if (key(first) === key(second)) return withIndexPathLock(first.mountPointId, first.relativePath, fn);
  return withIndexPathLock(first.mountPointId, first.relativePath, () =>
    withIndexPathLock(second.mountPointId, second.relativePath, fn));
}

/**
 * Re-point a file's link at where the file now is, through `moveLink`, so its
 * id, chunks, embeddings, caption and hard-link group go with it.
 *
 * The folder watcher may have indexed the new path first. The move on disk
 * never replaces a file, so what it indexed there is this same file, and its
 * new entry gives way to the one with the history; the file is then read once
 * more, because the watcher will not come back for it. An entry whose bytes
 * the store keeps in the database is a file of its own and is never dropped.
 */
async function moveFileLink(linkId: string, from: StorePath, to: StorePath, folderId: string | null): Promise<void> {
  const { docMountFileLinks, docMountPoints } = getRepositories();
  const where = {
    linkId, mountPointId: from.mountPointId, from: from.relativePath, toMountPointId: to.mountPointId, to: to.relativePath,
  };
  let replaced = false;
  await withBothPathLocks(from, to, async () => {
    const occupant = await docMountFileLinks.findByMountPointAndPath(to.mountPointId, to.relativePath);
    if (occupant && occupant.id !== linkId) {
      const moving = await docMountFileLinks.findByIdWithContent(linkId);
      if (!moving) {
        logger.debug('The watcher has indexed a moved file at its new path and dropped the old entry', where);
        return;
      }
      // An upload moves with nothing on disk, so what the watcher indexed at
      // the new path is another file (#1131).
      if (occupant.source === 'database' || moving.source === 'database') {
        logger.warn('Left a moved file\'s index entry at its old path: another file holds the new one', where);
        return;
      }
      await docMountFileLinks.deleteWithGC(occupant.id);
      replaced = true;
    }
    await docMountFileLinks.moveLink(linkId, {
      mountPointId: to.mountPointId,
      relativePath: to.relativePath,
      fileName: path.posix.basename(to.relativePath),
      folderId,
    });
    logger.debug('Moved link to its new location', { ...where, replaced });
  });
  // A file that is Markdown only by its new name has frontmatter nobody has read,
  // and one out of `Disguises/` was re-opened by its path alone. One pass of the
  // indexer over the unchanged bytes applies what the file says before the move
  // is reported, so characters never find it open.
  const maySayMore = !isUnderDisguisesFolder(to.relativePath) && (isUnderDisguisesFolder(from.relativePath)
    || (detectNativeText(to.relativePath) === 'markdown' && detectNativeText(from.relativePath) !== 'markdown'));
  // `moveLink` has read the text of an upload, whose bytes the database holds.
  const unread = maySayMore && (await docMountFileLinks.findByIdWithContent(linkId))?.source === 'filesystem';
  if (!replaced && !unread) return;
  const store = await docMountPoints.findById(to.mountPointId);
  if (store) await readAgain(store, to.relativePath);
}

/** One pass of the indexer over a file whose entry has moved. Best-effort: the next scan does the same. */
async function readAgain(store: DocMountPoint, relativePath: string): Promise<void> {
  try {
    const outcome = await processMountFile(store, resolveFsAbsolute(store, relativePath), relativePath);
    if ((outcome.status === 'new' || outcome.status === 'modified') && outcome.chunksCreated > 0) {
      const { enqueueEmbeddingJobsForMountPoint } = await import('./embedding-scheduler');
      await enqueueEmbeddingJobsForMountPoint(store.id);
    }
  } catch (err) {
    logger.warn('Could not re-read a moved file; the next scan of its store will', {
      mountPointId: store.id,
      relativePath,
      error: getErrorMessage(err),
    });
  }
}

/** Carry a moved folder's rows, its subfolders' and the links of every file in it to the new path. */
async function moveFolderRows(mountPointId: string, fromRel: string, toRel: string): Promise<void> {
  const { docMountFolders, docMountFileLinks, docMountPoints } = getRepositories();
  const store = await docMountPoints.findById(mountPointId);
  if (!store) return;

  // A case-insensitive disk (APFS, NTFS) renames `Notes/` when asked for
  // `notes`, so the index rows are matched the same way, as the database
  // store's NOCASE lookups do (#147). Only the prefix's length is sliced off,
  // which is the same in either casing.
  const fromLower = fromRel.toLowerCase();
  const isUnderSource = (p: string): boolean => p.toLowerCase().startsWith(`${fromLower}/`);
  const rebase = (p: string): string => `${toRel}${p.slice(fromRel.length)}`;

  // The scanner records a filesystem store's folders as rows too. Carry them
  // along in place (ids kept, so the moved links' folderId stays right), or
  // the old path lingers in the listing beside the new one.
  const allRows = (await docMountFolders.findByMountPointId(mountPointId)).filter(row => typeof row.path === 'string');
  const sourceRow = allRows.find(row => row.path.toLowerCase() === fromLower);
  const moving = allRows.filter(row => row === sourceRow || isUnderSource(row.path));
  // The watcher may have indexed the folder at its new path already, or a row
  // been left there by a directory long gone. The files then join that row
  // (`moveLink` files each by its path) and the old rows go.
  const newPaths = new Set(moving.map(row => rebase(row.path).toLowerCase()));
  const joins = allRows.some(row => !moving.includes(row) && newPaths.has(row.path.toLowerCase()));
  if (sourceRow && !joins) {
    const destDir = path.posix.dirname(toRel);
    const parentId = destDir === '.' ? null : await ensureFolderPath(mountPointId, destDir);
    await docMountFolders.update(sourceRow.id, { parentId, name: path.posix.basename(toRel), path: toRel });
    for (const row of moving) {
      if (row !== sourceRow) await docMountFolders.update(row.id, { path: rebase(row.path) });
    }
    logger.debug('Moved filesystem folder rows with the folder', {
      mountPointId, fromPath: fromRel, toPath: toRel, rows: moving.length,
    });
  }

  // Each link moves through `moveLink`, the one way a link moves: it
  // re-derives the link's policy from the new path (into `Disguises/` closes
  // the file to characters).
  for (const link of await docMountFileLinks.findByMountPointId(mountPointId)) {
    if (!isUnderSource(link.relativePath)) continue;
    const newPath = rebase(link.relativePath);
    await moveFileLink(
      link.id,
      { mountPointId, relativePath: link.relativePath },
      { mountPointId, relativePath: newPath },
      link.folderId ?? null,
    );
    emitDocumentMoved({ mountPointId, fromRelativePath: link.relativePath, toRelativePath: newPath });
  }

  if (joins) {
    const deepestFirst = [...moving].sort((a, b) => b.path.split('/').length - a.path.split('/').length);
    for (const row of deepestFirst) await docMountFolders.delete(row.id);
    logger.debug('A moved folder joined the rows already at its new path', {
      mountPointId, fromPath: fromRel, toPath: toRel, rowsRemoved: moving.length,
    });
  }
}
