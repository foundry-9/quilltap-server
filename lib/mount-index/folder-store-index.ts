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
import { promises as fs } from 'fs';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories } from '@/lib/repositories/factory';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import type { DocMountFileLinkWithContent, DocMountFolder, DocMountPoint } from '@/lib/schemas/mount-index.types';
import type { ReadOfLink } from '@/lib/database/repositories/doc-mount-file-links.repository';
import { strictestPolicy, type DocumentPolicy } from '@/lib/doc-edit/document-policy';
import { isUnderDisguisesFolder } from '@/lib/disguises/folders';
import { callParent } from '@/lib/process/parent-call';
import { isJobChild } from '@/lib/process/runtime';
import { getErrorMessage } from '@/lib/error-utils';
import { readEach } from '@/lib/database/repositories/read-each';
import { storeMayBeRead } from './capabilities';
import { FileOpError, isStoreShut, linkedStoreShutError, linkedStoreUnseenError, ReachesElsewhereError } from './file-op-error';
import { emitDocumentMoved } from './db-store-events';
import { dropDiskEntry } from './disk-entry';
import { afterChange } from './after-change';
import { directoriesOfRow, isDirectoryAt, membersOfMoved, pathWithin } from './folder-members';
import { ensureFolderRows } from './folder-paths';
import { withIndexPathLock } from './index-path-lock';
import { reindexOtherNamesOnDisk } from './link-groups';
import { publishMountChange } from './realtime';
import { resolveFsAbsolute } from './resolve-fs-absolute';
import { guardStoreWrite } from './store-write-guard';
import { flagsOf, flagsToClose, folderStoresWithNamesToChange, forgetFreedFile, holdsOtherBytes, isMarkdownNameOfClosedLink } from './hard-link-names';
import { CLOSED_UNREAD_STATUS, CLOSURE_ONLY_STATUS, closeNamesOnDisk, detectFileType, indexedFileType, processMountFile, removeMountFile } from './scanner';
import { namesOnDisk } from './names-on-disk';
import { detectNativeText } from './path-utils';
import { isInside } from '@/lib/paths/resolve-inside';
import { foldStorePath, isInsideStoreFolder, sameStorePath } from './store-path-fold';
import { policyOfMovedText } from './unindexed-file-policy';
import { findUploadHiddenBy, indexedEntryPathAt, indexedPlaceOf, type IndexedPlace } from './indexed-place';

const logger = createServiceLogger('MountIndex:FolderStoreIndex');

interface StorePath {
  mountPointId: string;
  relativePath: string;
}

/** What happened on disk, for the index to follow. Plain data: it crosses to the parent. */
export type FolderStoreIndexChange =
  /**
   * `overUpload`: the write may have replaced an upload kept in the database, whose entry is the file's now.
   * `closedAs`: what closed the file the bytes came from; the entry is made closed.
   */
  | { kind: 'file-written'; file: StorePath; overUpload?: boolean; closedAs?: DocumentPolicy }
  /** Asked before the disk is changed, and undone when it was not: see {@link closeBeforeArrival}. */
  | { kind: 'file-arriving'; file: StorePath; sha256: string; sizeBytes: number; closedAs: DocumentPolicy }
  | { kind: 'arrival-undone'; file: StorePath; sha256: string; flagsBefore: DocumentPolicy | null }
  /**
   * `freed`: the file at the old path, when the move was a copy to another disk that removed it for good; as for `file-removed`.
   * `onlyIf`: for an upload, which is nothing but its entry: one that is not as it was read stays, and the answer is `changed`.
   */
  | { kind: 'file-moved'; linkId: string; from: StorePath; to: StorePath; freed?: string; onlyIf?: ReadOfLink }
  /**
   * `linkId`: the file's entry, the only one that goes ({@link removeMountFile}).
   * `freed`: the file, when Quilltap took its only name off the disk itself (`fileWithOneName`): it is not one that another program renamed.
   */
  | { kind: 'file-removed'; linkId: string; file: StorePath; freed?: string }
  /** Asked before the disk is changed: see {@link beforeNameLeaves}. */
  | { kind: 'name-leaving'; mountPointId: string; absolutePath: string }
  /** `onlyIf`: what a move read before it copied the upload elsewhere; one saved or moved since is kept, and the answer is `changed`. */
  | { kind: 'upload-removed'; linkId: string; file: StorePath; onlyIf?: ReadOfLink }
  | { kind: 'folder-moved'; mountPointId: string; fromPath: string; toPath: string }
  | { kind: 'folder-removed'; folder: StorePath };

function storesOf(change: FolderStoreIndexChange): string[] {
  switch (change.kind) {
    case 'file-moved': return [...new Set([change.from.mountPointId, change.to.mountPointId])];
    case 'file-written':
    case 'file-arriving':
    case 'arrival-undone':
    case 'file-removed':
    case 'upload-removed': return [change.file.mountPointId];
    case 'name-leaving':
    case 'folder-moved': return [change.mountPointId];
    case 'folder-removed': return [change.folder.mountPointId];
  }
}

/** `changed` when an `onlyIf` refused the change and nothing was done. */
type IndexChangeAnswer = 'changed' | void;

/** Bring the index in step with a change just made on disk, from either process. */
export async function changeFolderStoreIndex(change: FolderStoreIndexChange): Promise<IndexChangeAnswer> {
  if (!isJobChild()) return applyChange(change);
  logger.debug('Sending an index change of a folder-backed store to the parent', { ...change });
  return callParent<IndexChangeAnswer>('changeFolderStoreIndex', change);
}

/**
 * Ask before Quilltap takes a name of a file off the disk: deletes it or moves it.
 * (A write takes none: `writeOverFile` writes a file with several names in place.)
 * When it is the Markdown name of
 * a file whose text closes it, the file's other names are closed by entries of
 * their own first ({@link closeNamesOnDisk}): afterwards nothing says that
 * `notes.txt` was a hard link of `notes.md`. When one of them cannot be closed, or
 * the file cannot be looked at, the change is refused (`CONFLICT`) and the Markdown
 * name stays, which goes on closing them.
 */
export async function beforeNameLeaves(store: Pick<DocMountPoint, 'id'>, absolutePath: string): Promise<void> {
  try {
    if (!(await isMarkdownNameOfClosedLink(absolutePath))) return;
    await changeFolderStoreIndex({ kind: 'name-leaving', mountPointId: store.id, absolutePath });
  } catch (err) {
    logger.warn('Could not close the other names of a file whose Markdown name is about to go; the change is refused', {
      mountPointId: store.id, absolutePath, error: getErrorMessage(err),
    });
    throw new FileOpError(
      `${path.basename(absolutePath)} has other names on disk (hard links), and Quilltap could not keep those closed to characters without it. `
      + 'Nothing was changed. Try again; if the Scriptorium shows a document store whose folder has not been scanned yet, unfreeze that store first.',
      'CONFLICT',
    );
  }
}

/**
 * Close a path of a folder-backed store before a file that `closedAs` closes is put
 * there, where the name does not say so (`notes.md` copied to `notes.txt`). Its
 * entry is then all that keeps characters out, and indexing the file afterwards may
 * fail, or never come to it. Throws when the entry cannot be made: the caller must
 * then leave the disk as it is. A Markdown name gets none. A name that is no text
 * file's (`notes.md.bak`) gets one too: no document tool reads it there, but the
 * entry is what a later move, copy or conversion into the database goes by, where
 * `doc_read_blob` gives the bytes of any file.
 *
 * Answers what takes it back, for a caller whose change was not made. Given the
 * path on disk, that leaves the closure in place when a file is there that was not
 * there before: a write that failed half-way.
 */
export async function closeBeforeArrival(
  store: DocMountPoint,
  relativePath: string,
  { sha256, sizeBytes }: { sha256: string; sizeBytes: number },
  closedAs: DocumentPolicy | undefined,
): Promise<(leftAt?: string) => Promise<void>> {
  const nothingToUndo = async (): Promise<void> => undefined;
  if (!closedAs || store.mountType === 'database'
    || isUnderDisguisesFolder(relativePath) || Object.keys(flagsToClose(relativePath, closedAs)).length === 0) return nothingToUndo;
  const file: StorePath = { mountPointId: store.id, relativePath: await indexedEntryPathAt(store, relativePath) };
  const before = await withStrictRepositoryFailures(() => getRepositories().docMountFileLinks.findByMountPointAndPath(file.mountPointId, file.relativePath));
  const flagsBefore = before ? flagsOf(before) : null;
  if (flagsBefore && isSamePolicy(flagsBefore, strictestPolicy(flagsBefore, closedAs))) return nothingToUndo;
  await changeFolderStoreIndex({ kind: 'file-arriving', file, sha256, sizeBytes, closedAs });
  return async (leftAt) => {
    try {
      if (leftAt !== undefined && await holdsOtherBytes(leftAt, before?.sha256)) return;
      await changeFolderStoreIndex({ kind: 'arrival-undone', file, sha256, flagsBefore });
    } catch (err) {
      logger.warn('Could not take back the closure of a path no file was put at; a scan of its store settles it', {
        ...file, error: getErrorMessage(err),
      });
    }
  };
}

/**
 * {@link closeBeforeArrival} for a write over a file that is there. One with several
 * names is written in place (`writeOverFile`), so the closed text comes under all of
 * them, and where none is Markdown nothing would say so of the others: each is
 * closed first. Refused (`CONFLICT`) when the names cannot all be found.
 */
export async function closeNamesBeforeArrival(
  store: DocMountPoint,
  relativePath: string,
  absolutePath: string,
  written: { sha256: string; sizeBytes: number },
  closedAs: DocumentPolicy | undefined,
): Promise<(leftAt?: string) => Promise<void>> {
  const undos = [await closeBeforeArrival(store, relativePath, written, closedAs)];
  const undoAll = async (leftAt?: string): Promise<void> => {
    for (const undo of undos) await undo(leftAt);
  };
  if (!closedAs || (closedAs.embed && closedAs.characterRead && closedAs.characterWrite)) return undoAll;
  try {
    for (const name of await placesOfOtherNames(absolutePath)) {
      undos.push(await closeBeforeArrival(name.store, name.relativePath, written, closedAs));
      logger.debug('Closed another name of a file that closed text is about to be written into', {
        mountPointId: name.store.id, relativePath: name.relativePath, writtenAt: relativePath,
      });
    }
  } catch (err) {
    await undoAll();
    throw err;
  }
  return undoAll;
}

/**
 * Ask the writers' guard of every other store that has a name of a file about to be
 * written over: a write in place changes the file there too, and a store that is
 * switched off or being converted takes no write, by whatever name it comes. The
 * caller has asked for its own store (`ownStoreId`; none for a file that is in no store).
 *
 * @throws FileOpError `CONFLICT`, naming the store; also when the names cannot all be found
 */
export async function guardOtherNames(ownStoreId: string | undefined, relativePath: string, absolutePath: string): Promise<void> {
  const names = (await placesOfOtherNames(absolutePath)).filter((name) => name.store.id !== ownStoreId);
  const { rows: refusals, unread } = await readEach(names, async (name) => {
    try {
      await guardStoreWrite(name.store, 'write', { door: 'folder-store-index.guardOtherNames', relativePath: name.relativePath });
      return null;
    } catch (err) {
      if (!isStoreShut(err)) throw err;
      return err;
    }
  });
  // An owner that could not be read is not known to be awake.
  if (unread.length > 0) throw unread[0].error;
  for (const [name, refusal] of refusals) {
    if (!storeMayBeRead(name.store)) throw linkedStoreUnseenError(relativePath, name.store.name);
    throw linkedStoreShutError(relativePath, name.relativePath, refusal.message);
  }
}

/** What a sentence calls a place that could not be looked at: no path in a store that is out of sight. */
function placeSaid(store: DocMountPoint, relativePath = ''): string {
  if (!storeMayBeRead(store)) return `the document store "${store.name}" (its folder has not been scanned here yet: unfreeze it in the Scriptorium first)`;
  return relativePath === '' ? `the folder of the document store "${store.name}"` : `"${relativePath}" in the document store "${store.name}"`;
}

/**
 * Where the other names of a file on disk are, in every folder-backed store, indexed
 * or not, for a write that would change them. A store that is out of sight is looked at
 * too, last ({@link folderStoresWithNamesToChange}): a sentence about it says that it has the
 * file and no path in it. None for a symbolic link.
 *
 * @throws FileOpError `CONFLICT` when a name may be where nobody could look; it says where that is
 */
async function placesOfOtherNames(absolutePath: string): Promise<Array<{ store: DocMountPoint; relativePath: string }>> {
  const stat = await fs.lstat(absolutePath).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return null;
    throw err;
  });
  if (!stat?.isFile() || stat.nlink < 2) return [];
  const stores: Array<{ store: DocMountPoint; base: string }> = [];
  const outOfReach: string[] = [];
  for (const store of (await withStrictRepositoryFailures(() => folderStoresWithNamesToChange())).values()) {
    try {
      stores.push({ store, base: await fs.realpath(store.basePath) });
    } catch (err) {
      // A folder that is not there holds no name. One that cannot be reached may.
      if (['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '')) continue;
      logger.warn('The folder of a store cannot be reached to look for the names of a hard link', { mountPointId: store.id, error: getErrorMessage(err) });
      outOfReach.push(placeSaid(store));
    }
  }
  const own = await fs.realpath(absolutePath);
  const { paths, incomplete, all, unread, restless } = await namesOnDisk(absolutePath, stores.map(({ base }) => base));
  if (incomplete || (!all && outOfReach.length > 0)) {
    const places = [...new Set([...outOfReach, ...unread.flatMap((place) => stores
      .filter(({ base }) => isInside(base, place, true)).slice(0, 1)
      .map(({ store, base }) => placeSaid(store, path.relative(base, place).split(path.sep).join('/'))))])];
    logger.warn('A file is not written over whose other names could not all be found', { absolutePath, found: paths.length, unread, outOfReach, restless });
    const why = places.length > 0
      ? `Quilltap could not look at ${places[0]}${places.length > 1 ? `, and at ${places.length - 1} more` : ''}, which may hold one of them`
      : restless ? 'they kept changing while Quilltap looked for them' : 'Quilltap could not look for them';
    throw new ReachesElsewhereError(
      `${path.basename(absolutePath)} has other names on disk (hard links), and ${why}, so it cannot tell what a change would reach. Nothing was changed.${restless ? ' Try again.' : ''}`,
      'CONFLICT',
    );
  }
  return paths.filter((name) => name !== own).flatMap((name) => stores
    .filter(({ base }) => isInside(base, name, false))
    .map(({ store, base }) => ({ store, relativePath: path.relative(base, name).split(path.sep).join('/') })));
}

const isSamePolicy = (one: DocumentPolicy, two: DocumentPolicy): boolean =>
  one.embed === two.embed && one.characterRead === two.characterRead && one.characterWrite === two.characterWrite;

/**
 * The parent's half for a change made in the job child. Tells open browsers
 * and recounts the stores too: in the child neither could be done, and a store
 * with no watcher running has nobody else to do it.
 */
export async function changeFolderStoreIndexOnHost(change: FolderStoreIndexChange): Promise<IndexChangeAnswer> {
  if (await applyChange(change) === 'changed') return 'changed';
  for (const mountPointId of storesOf(change)) {
    publishMountChange(mountPointId);
    await getRepositories().docMountPoints.refreshStats(mountPointId).catch((err: unknown) => {
      logger.warn('Failed to refresh store stats after an index change', { mountPointId, error: getErrorMessage(err) });
    });
  }
}

async function applyChange(change: FolderStoreIndexChange): Promise<IndexChangeAnswer> {
  switch (change.kind) {
    case 'file-written':
      await indexWrittenFile(change.file, change);
      return;
    case 'file-arriving':
      await closeArrivingFile(change);
      return;
    case 'arrival-undone':
      await undoArrival(change);
      return;
    case 'file-moved': {
      const { linkId, from } = change;
      const to = await placeOfMovedEntry(linkId, change.to);
      const dir = path.posix.dirname(to.relativePath);
      const folderId = dir === '.' ? null : await ensureFolderRows(to.mountPointId, dir);
      if (await moveFileLink(linkId, from, to, folderId, change.onlyIf) === 'changed') return 'changed';
      // The folder watcher may have dropped the old entry as a file that went.
      if (change.freed) forgetFreedFile(change.freed);
      return;
    }
    case 'file-removed':
      await removeMountFile(change.file.mountPointId, { id: change.linkId, relativePath: change.file.relativePath });
      // After the entry has gone, whoever removed it: the folder watcher may have been first.
      if (change.freed) forgetFreedFile(change.freed);
      return;
    case 'name-leaving':
      if (await closeNamesOnDisk(change.absolutePath) > 0) throw new Error('A name of the file could not be closed');
      return;
    case 'upload-removed':
      return removeUpload(change.linkId, change.file, change.onlyIf);
    case 'folder-moved':
      await moveFolderRows(change.mountPointId, change.fromPath, change.toPath);
      return;
    case 'folder-removed': {
      const { mountPointId, relativePath } = change.folder;
      const { docMountFolders } = getRepositories();
      const row = await docMountFolders.findByMountPointAndPath(mountPointId, relativePath);
      if (!row) return;
      if (await leaveRowToTwin(mountPointId, row)) return;
      await docMountFolders.delete(row.id);
      logger.debug('Removed filesystem folder row with the folder', { mountPointId, path: relativePath });
      return;
    }
  }
}

/** The entry of {@link closeBeforeArrival}: the one at the path, closed, or one without chunks, which the indexer fills. */
async function closeArrivingFile(
  { file: { mountPointId, relativePath }, sha256, sizeBytes, closedAs }: Extract<FolderStoreIndexChange, { kind: 'file-arriving' }>,
): Promise<void> {
  await withIndexPathLock(mountPointId, relativePath, async () => {
    const { docMountFileLinks } = getRepositories();
    const existing = await withStrictRepositoryFailures(() => docMountFileLinks.findByMountPointAndPath(mountPointId, relativePath));
    const { embed, characterRead, characterWrite } = existing ? strictestPolicy(flagsOf(existing), closedAs) : closedAs;
    const flags = { allowEmbed: embed, allowCharacterRead: characterRead, allowCharacterWrite: characterWrite };
    if (existing) await docMountFileLinks.updatePolicyFlags(existing.id, flags);
    else {
      await docMountFileLinks.linkFilesystemFile({
        mountPointId, relativePath, sha256, fileSizeBytes: sizeBytes, ...flags,
        fileName: path.posix.basename(relativePath),
        // A name that is no text file's (`notes.md.bak`) is kept as the bytes it is.
        fileType: detectFileType(relativePath) ?? (detectNativeText(relativePath) === null ? 'blob' : 'txt'),
        lastModified: new Date().toISOString(),
        conversionStatus: CLOSURE_ONLY_STATUS,
        plainTextLength: null,
        chunkCount: 0,
      });
    }
    logger.debug('Closed a path before a closed file is put there', { mountPointId, relativePath, hadEntry: existing !== null, ...flags });
  });
}

/** Take back {@link closeArrivingFile}. An entry it made goes only while it is as it was made. */
async function undoArrival(
  { file: { mountPointId, relativePath }, sha256, flagsBefore }: Extract<FolderStoreIndexChange, { kind: 'arrival-undone' }>,
): Promise<void> {
  await withIndexPathLock(mountPointId, relativePath, async () => {
    const { docMountFileLinks } = getRepositories();
    const entry = await withStrictRepositoryFailures(() => docMountFileLinks.findByMountPointAndPath(mountPointId, relativePath));
    if (!entry) return;
    if (flagsBefore) {
      await docMountFileLinks.updatePolicyFlags(entry.id, {
        allowEmbed: flagsBefore.embed, allowCharacterRead: flagsBefore.characterRead, allowCharacterWrite: flagsBefore.characterWrite,
      });
    } else if (entry.sha256 === sha256 && entry.source === 'filesystem' && entry.conversionStatus === CLOSURE_ONLY_STATUS) {
      await dropDiskEntry(entry, 'no file was put at the path');
    }
    logger.debug('Took back the closure of a path no file was put at', { mountPointId, relativePath, hadEntry: flagsBefore !== null });
  });
}

/**
 * Delete an upload whose bytes the store keeps in the database. By its id, and
 * only while it still is one: a row that has come to stand for a file on disk
 * is that file's. With `onlyIf`, one that is no more as it was read is kept too,
 * and so is one that has gone or is not at the path any more: `changed`.
 */
async function removeUpload(linkId: string, { mountPointId, relativePath }: StorePath, onlyIf?: ReadOfLink): Promise<IndexChangeAnswer> {
  return withIndexPathLock(mountPointId, relativePath, async (): Promise<IndexChangeAnswer> => {
    const { docMountFileLinks } = getRepositories();
    const link = await withStrictRepositoryFailures(() => docMountFileLinks.findByIdWithContent(linkId));
    let removed = link?.source === 'database';
    if (removed && onlyIf) removed = (await docMountFileLinks.deleteWithGC(linkId, undefined, { onlyIf: { ...onlyIf, mountPointId, relativePath } })).fileId !== null;
    else if (removed) await docMountFileLinks.deleteWithGC(linkId);
    logger.debug('Asked to delete an upload kept in the database', { mountPointId, relativePath, linkId, removed });
    if (onlyIf && !removed) return 'changed';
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
  const store = await withStrictRepositoryFailures(() => docMountPoints.findById(to.mountPointId));
  if (!store || store.mountType === 'database') return to;
  const relativePath = await indexedEntryPathAt(store, to.relativePath);
  if (sameStorePath(relativePath, to.relativePath)) return to;
  if ((await withStrictRepositoryFailures(() => docMountFileLinks.findByIdWithContent(linkId)))?.source === 'database') return to;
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
    const current = await withStrictRepositoryFailures(() => docMountFileLinks.findByIdWithContent(upload.id));
    const taken = await withStrictRepositoryFailures(() => docMountFileLinks.findByMountPointAndPath(store.id, to.relativePath));
    if (current?.relativePath !== from.relativePath || current.source !== 'database' || taken) return;
    const dir = path.posix.dirname(to.relativePath);
    await docMountFileLinks.moveLink(upload.id, {
      ...to,
      fileName: path.posix.basename(to.relativePath),
      folderId: dir === '.' ? null : await ensureFolderRows(store.id, dir),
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
    const extra = await withStrictRepositoryFailures(() => docMountFileLinks.findByMountPointAndPath(store.id, typed.relativePath));
    if (!extra || extra.source === 'database') return;
    const own = await withStrictRepositoryFailures(() => docMountFileLinks.findByMountPointAndPath(store.id, real.relativePath));
    const moves = !own && entryCanMoveTo(store, typed.relativePath, real.relativePath);
    if (!moves) {
      if (!(await dropDiskEntry(extra, 'filed under a symbolic link'))) return;
    } else {
      const dir = path.posix.dirname(real.relativePath);
      await docMountFileLinks.moveLink(extra.id, {
        ...real,
        fileName: path.posix.basename(real.relativePath),
        folderId: dir === '.' ? null : await ensureFolderRows(store.id, dir),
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
async function indexWrittenFile(
  { mountPointId, relativePath: writtenPath }: StorePath,
  { overUpload = false, closedAs }: { overUpload?: boolean; closedAs?: DocumentPolicy },
): Promise<void> {
  const store = await withStrictRepositoryFailures(() => getRepositories().docMountPoints.findById(mountPointId));
  if (!store || store.mountType === 'database') {
    logger.debug('No folder-backed store to index a written file in', { mountPointId, relativePath: writtenPath });
    return;
  }
  try {
    // Loaded when needed, as `link-groups.ts` and `readAgain` load them.
    const { reindexSingleFile } = await import('@/lib/doc-edit/reindex-file');
    const { enqueueEmbeddingJobsForMountPoint } = await import('./embedding-scheduler');
    const { relativePath, absolutePath } = await settleWrittenPlace(store, writtenPath, { overUpload });
    // The document indexer has no word for `closedAs`, which `file-ops.ts` passes in the parent too.
    if (indexedFileType(store, relativePath) && !closedAs) {
      await reindexSingleFile(mountPointId, relativePath, absolutePath, { overUpload });
    } else {
      const { status } = await processMountFile(store, absolutePath, relativePath, { overUpload, closedAs });
      logger.debug('Indexed a written file, or checked the entry of one its store does not index', { mountPointId, relativePath, status });
    }
    const siblings = await reindexOtherNamesOnDisk(store, relativePath);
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
async function moveFileLink(linkId: string, from: StorePath, to: StorePath, folderId: string | null, onlyIf?: ReadOfLink): Promise<IndexChangeAnswer> {
  const { docMountFileLinks, docMountPoints } = getRepositories();
  const where = {
    linkId, mountPointId: from.mountPointId, from: from.relativePath, toMountPointId: to.mountPointId, to: to.relativePath,
  };
  let replaced = false;
  let moved: DocMountFileLinkWithContent | null = null;
  await withBothPathLocks(from, to, async () => {
    const occupant = await withStrictRepositoryFailures(() => docMountFileLinks.findByMountPointAndPath(to.mountPointId, to.relativePath));
    if (occupant && occupant.id !== linkId) {
      const moving = await withStrictRepositoryFailures(() => docMountFileLinks.findByIdWithContent(linkId));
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
      if (!(await dropDiskEntry(occupant, 'its file is one that was moved there'))) {
        logger.warn('Left a moved file\'s index entry at its old path: an upload has taken the new one', where);
        return;
      }
      replaced = true;
    }
    const dest = { mountPointId: to.mountPointId, relativePath: to.relativePath, fileName: path.posix.basename(to.relativePath), folderId };
    const move: Parameters<typeof docMountFileLinks.moveLink> = onlyIf
      ? [linkId, dest, undefined, { ...onlyIf, mountPointId: from.mountPointId, relativePath: from.relativePath }]
      : [linkId, dest];
    moved = await docMountFileLinks.moveLink(...move);
    logger.debug('Moved link to its new location', { ...where, replaced });
  });
  if (onlyIf && !moved) return 'changed';
  // A file that is Markdown only by its new name has frontmatter nobody has read,
  // one that was Markdown only by its old name may have been closed since its
  // entry was made, and one out of `Disguises/` was re-opened by its path alone.
  // One pass of the indexer over the bytes applies what the file says before the
  // move is reported, so characters never find it open. The last two are read as
  // Markdown whatever the new name is: what closed them goes with the text.
  const leavesDisguises = isUnderDisguisesFolder(from.relativePath);
  const wasMarkdown = detectNativeText(from.relativePath) === 'markdown';
  const maySayMore = !isUnderDisguisesFolder(to.relativePath)
    && (leavesDisguises || (detectNativeText(to.relativePath) === 'markdown') !== wasMarkdown);
  // `moveLink` has read the text of an upload, whose bytes the database holds.
  const unread = maySayMore && (moved ?? await afterChange('look at the entry of a moved file', where,
    () => withStrictRepositoryFailures(() => docMountFileLinks.findByIdWithContent(linkId)), null))?.source === 'filesystem';
  if (!replaced && !unread) return;
  const isAnswered = await afterChange('ask a moved file what it says of itself', where, async () => {
    const store = await withStrictRepositoryFailures(() => docMountPoints.findById(to.mountPointId));
    if (!store) return true;
    const read = await readAgain(store, to.relativePath, maySayMore && (leavesDisguises || wasMarkdown));
    // Neither name is that of a text file: there is no frontmatter to have missed.
    if (read || !maySayMore || (detectNativeText(from.relativePath) ?? detectNativeText(to.relativePath)) === null) return true;
    await closeByUnindexedText(store, linkId, to.relativePath);
    return true;
  }, false);
  // Nothing says that it is open, and no scan reads again a file that has not changed.
  if (!isAnswered && unread) await afterChange('close a moved file until it is read', where, () => closeUntilRead(linkId), undefined);
}

/** Close a file to characters until a pass of the indexer has read it (`isClosedUnread`). */
async function closeUntilRead(linkId: string): Promise<void> {
  const { docMountFileLinks } = getRepositories();
  await docMountFileLinks.update(linkId, { conversionStatus: CLOSED_UNREAD_STATUS });
  await docMountFileLinks.updatePolicyFlags(linkId, { allowEmbed: false, allowCharacterRead: false, allowCharacterWrite: false });
  logger.debug('Closed a moved file until it has been read', { linkId });
}

/**
 * Apply what a moved file says to its entry when the indexer did not read it: the
 * store's patterns leave its new path out, or it could not be read. In the second
 * case nothing says that it is open, so it is closed until a pass of the indexer
 * has read it (`isClosedUnread`), Markdown or not.
 */
async function closeByUnindexedText(store: DocMountPoint, linkId: string, relativePath: string): Promise<void> {
  const { docMountFileLinks } = getRepositories();
  const link = await withStrictRepositoryFailures(() => docMountFileLinks.findByIdWithContent(linkId));
  if (!link) return;
  const asked = await policyOfMovedText(store, relativePath);
  if (asked === null) {
    await closeUntilRead(linkId);
    logger.warn('A moved file could not be read for its own frontmatter; it is closed to characters until it can be', {
      mountPointId: store.id, relativePath, linkId,
    });
    return;
  }
  const { embed, characterRead, characterWrite } = strictestPolicy(flagsOf(link), asked);
  await docMountFileLinks.updatePolicyFlags(linkId, { allowEmbed: embed, allowCharacterRead: characterRead, allowCharacterWrite: characterWrite });
  logger.debug('Read a moved file its store does not index for its policy', { mountPointId: store.id, relativePath, linkId, embed, characterRead, characterWrite });
}

/**
 * One pass of the indexer over a file whose entry has moved. Best-effort: the
 * next scan does the same. Answers whether the file was read.
 */
async function readAgain(store: DocMountPoint, relativePath: string, asMarkdown: boolean): Promise<boolean> {
  try {
    const outcome = await processMountFile(store, resolveFsAbsolute(store, relativePath), relativePath, { asMarkdown });
    if ((outcome.status === 'new' || outcome.status === 'modified') && outcome.chunksCreated > 0) {
      await afterChange('queue the vectors of a moved file', { mountPointId: store.id, relativePath }, async () => {
        const { enqueueEmbeddingJobsForMountPoint } = await import('./embedding-scheduler');
        await enqueueEmbeddingJobsForMountPoint(store.id);
      }, undefined);
    }
    return !['in-cloud', 'names-unknown', 'unsupported', 'beside-upload'].includes(outcome.status);
  } catch (err) {
    logger.warn('Could not re-read a moved file; the next scan of its store will', {
      mountPointId: store.id,
      relativePath,
      error: getErrorMessage(err),
    });
    return false;
  }
}

/**
 * File a file by its own path again. The index has one folder row for `Lore` and
 * `lore`, so where the disk holds both, the files of the one that stays can be
 * filed under a row that has just moved (S8.P1).
 */
async function fileUnderOwnFolder({ id, mountPointId, relativePath, fileName }: DocMountFileLinkWithContent): Promise<void> {
  await getRepositories().docMountFileLinks.moveLink(id, { mountPointId, relativePath, fileName, folderId: null });
  logger.debug('Filed a file that stayed under a folder row of its own', { mountPointId, linkId: id, relativePath });
}

/**
 * Leave the row of a folder that has gone to the other folder it stood for, if
 * the disk has one: the row and the ones below it take that folder's spelling,
 * and its files stay filed. A disk or an index that cannot say is not a "no": the row stays
 * as it is, and nothing is thrown, since the folder has gone already. A scan
 * removes such a row only when nothing is filed under it. Answers whether the
 * row stays.
 */
async function leaveRowToTwin(mountPointId: string, row: { id: string; path: string }): Promise<boolean> {
  let standing: string[];
  try {
    const store = await withStrictRepositoryFailures(() => getRepositories().docMountPoints.findById(mountPointId));
    if (!store?.basePath) return false;
    standing = await directoriesOfRow(store)(row.path);
  } catch (err) {
    logger.warn('Could not tell whether a removed folder\'s row is another folder\'s too; the row stays', {
      mountPointId, path: row.path, error: getErrorMessage(err),
    });
    return true;
  }
  const twin = standing.find((folder) => folder !== row.path);
  if (twin === undefined) return false;
  await giveRowsToTwin(mountPointId, row, twin);
  return true;
}

/** Spell a folder's row, and the rows below it, as the other folder they stand for. */
async function giveRowsToTwin(mountPointId: string, row: { id: string; path: string }, twin: string): Promise<void> {
  const { docMountFolders } = getRepositories();
  const below = (await docMountFolders.findByMountPointId(mountPointId)).filter((other) => isInsideStoreFolder(other.path, row.path));
  await docMountFolders.update(row.id, { name: path.posix.basename(twin), path: twin });
  for (const other of below) await docMountFolders.update(other.id, { path: `${twin}${other.path.slice(row.path.length)}` });
  logger.debug('A folder row stays for the folder whose name differs only in letter case', { mountPointId, path: row.path, twin });
}

const depthOf = (relativePath: string): number => relativePath.split('/').length;

/**
 * Which rows of a moved folder go along with it, and which stay, spelled as the
 * folder they are now the row of (`left`). The index has one row for `Lore/Only`
 * and `lore/Only`, so the spelling does not say whose it is; the disk does. A row
 * goes along when its directory is at the new path. One without a directory there
 * is left to the other folder where that has one, unless an upload kept in the
 * database moves with it; where neither has one, it is a folder that is only a
 * row, and goes along. Where the disk cannot be asked, the spelling decides, and
 * the next scan settles it.
 */
async function sortFolderRows(
  store: DocMountPoint,
  { rows, links, fromRel, toRel, wentAlong, rebase }: {
    rows: readonly DocMountFolder[];
    links: readonly DocMountFileLinkWithContent[];
    fromRel: string;
    toRel: string;
    wentAlong: (child: string) => Promise<boolean>;
    rebase: (p: string) => string;
  },
): Promise<{ carried: DocMountFolder[]; left: Array<{ row: DocMountFolder; path: string }> }> {
  const carried: DocMountFolder[] = [];
  const left: Array<{ row: DocMountFolder; path: string }> = [];
  const holdUploads = new Set<string>();
  for (const { source, relativePath } of links) {
    if (source !== 'database' || !isInsideStoreFolder(relativePath, fromRel) || !(await wentAlong(relativePath))) continue;
    for (let dir = path.posix.dirname(foldStorePath(relativePath)); dir !== '.'; dir = path.posix.dirname(dir)) holdUploads.add(dir);
  }
  const directoriesOf = directoriesOfRow(store);
  for (const row of rows) {
    if (sameStorePath(row.path, fromRel)) {
      if (!(await wentAlong(row.path))) continue;
      // `Lore` moved into `lore`: the one row is that of the folder it is now in,
      // and cannot also be its own child.
      if (isInsideStoreFolder(toRel, fromRel)) left.push({ row, path: toRel.slice(0, fromRel.length) });
      else carried.push(row);
      continue;
    }
    if (!isInsideStoreFolder(row.path, fromRel)) continue;
    const spelledAsMoved = await wentAlong(row.path);
    try {
      if (await isDirectoryAt(store, rebase(row.path))) {
        if (spelledAsMoved || (await directoriesOf(row.path)).length === 0) carried.push(row);
      } else if (spelledAsMoved) {
        const [standing] = holdUploads.has(foldStorePath(row.path)) ? [] : await directoriesOf(row.path);
        if (standing === undefined) carried.push(row);
        else left.push({ row, path: standing });
      }
    } catch (err) {
      logger.warn('Could not ask the disk about a subfolder of a moved folder; its row goes by its spelling', {
        mountPointId: store.id, path: row.path, fromPath: fromRel, toPath: toRel, goesAlong: spelledAsMoved, error: getErrorMessage(err),
      });
      if (spelledAsMoved) carried.push(row);
    }
  }
  return { carried, left };
}

/** Carry a moved folder's rows, its subfolders' and the links of every file in it to the new path. */
async function moveFolderRows(mountPointId: string, fromRel: string, toRel: string): Promise<void> {
  const { docMountFolders, docMountFileLinks, docMountPoints } = getRepositories();
  const store = await withStrictRepositoryFailures(() => docMountPoints.findById(mountPointId));
  if (!store) return;

  // A case-insensitive disk (APFS, NTFS) renames `Notes/` when asked for
  // `notes`, so the index rows are matched by the index's rule (#147). A disk
  // that keeps case can hold both, and then the other one still stands: its rows
  // and files stay (S8.P1).
  const wentAlong = membersOfMoved(store, fromRel, toRel);
  const rebase = (p: string): string => path.posix.join(toRel, pathWithin(p, fromRel));
  const parentOf = async (folder: string): Promise<string | null> => {
    const dir = path.posix.dirname(folder);
    return dir === '.' ? null : ensureFolderRows(mountPointId, dir);
  };

  // The scanner records a filesystem store's folders as rows too. Carry them
  // along in place (ids kept, so the moved links' folderId stays right), or
  // the old path lingers in the listing beside the new one.
  const allRows = (await docMountFolders.findByMountPointId(mountPointId)).filter(row => typeof row.path === 'string');
  const links = await withStrictRepositoryFailures(() => docMountFileLinks.findByMountPointId(mountPointId));
  const { carried, left } = await sortFolderRows(store, { rows: allRows, links, fromRel, toRel, wentAlong, rebase });
  for (const { row, path: standing } of left) {
    await docMountFolders.update(row.id, { name: path.posix.basename(standing), path: standing });
  }
  // `Lore` moved into `lore`, or `lore/Inner` out to `Lore`: `Lore/Inner` can be
  // the old path of one folder and the new one of another, so no row can be
  // respelled in place, and the rows are made again. Anywhere else the ids are kept.
  const intoTwin = isInsideStoreFolder(toRel, fromRel);
  const overlaps = intoTwin || isInsideStoreFolder(fromRel, toRel);
  const shallowFirst = [...carried].sort((a, b) => depthOf(a.path) - depthOf(b.path));
  // The watcher may have indexed the folder at its new path already, or a row
  // been left there by a directory long gone. The files then join that row
  // (`moveLink` files each by its path) and the old one goes.
  const held = new Set(allRows.filter(row => !carried.includes(row)).map(row => foldStorePath(row.path)));
  const joining = overlaps ? [] : shallowFirst.filter(row => held.has(foldStorePath(rebase(row.path))));
  if (overlaps) {
    for (const row of [...shallowFirst].reverse()) await docMountFolders.delete(row.id);
    for (const row of shallowFirst) await ensureFolderRows(mountPointId, rebase(row.path));
  } else {
    const going = shallowFirst.filter(row => !joining.includes(row));
    const goingPaths = new Set(going.map(row => foldStorePath(row.path)));
    for (const row of going) {
      const newPath = rebase(row.path);
      // A subfolder hangs from the row it hung from, when that one goes along too.
      const place = goingPaths.has(foldStorePath(path.posix.dirname(row.path)))
        ? {} : { parentId: await parentOf(newPath), name: path.posix.basename(newPath) };
      await docMountFolders.update(row.id, { ...place, path: newPath });
    }
  }
  logger.debug('Moved filesystem folder rows with the folder', {
    mountPointId, fromPath: fromRel, toPath: toRel, rows: carried.length, joining: joining.length, left: left.length, remade: overlaps,
  });

  // Each link moves through `moveLink`, the one way a link moves: it
  // re-derives the link's policy from the new path (into `Disguises/` closes
  // the file to characters).
  const carriedIds = new Set(carried.map(row => row.id));
  const staying: DocMountFileLinkWithContent[] = [];
  // Deepest first when moved into the twin, for the same reason: `Lore/a.md` is
  // to take the path that `Lore/Inner/a.md` still has, and what is found at the
  // new path is taken for the watcher's copy of the file and dropped. The other
  // way round when moved out of it.
  const deeper = intoTwin ? -1 : 1;
  const inOrder = overlaps ? [...links].sort((a, b) => deeper * (depthOf(a.relativePath) - depthOf(b.relativePath))) : links;
  for (const link of inOrder) {
    if (sameStorePath(link.relativePath, fromRel) || !(await wentAlong(link.relativePath))) {
      if (link.folderId && carriedIds.has(link.folderId)) staying.push(link);
      continue;
    }
    const newPath = rebase(link.relativePath);
    await moveFileLink(
      link.id,
      { mountPointId, relativePath: link.relativePath },
      { mountPointId, relativePath: newPath },
      link.folderId ?? null,
    );
    emitDocumentMoved({ mountPointId, fromRelativePath: link.relativePath, toRelativePath: newPath });
  }

  for (const row of joining.reverse()) await docMountFolders.delete(row.id);
  // Only once the old rows have moved or gone: until then `lore` finds the row `Lore`.
  left.sort((a, b) => depthOf(a.path) - depthOf(b.path));
  for (const { row, path: standing } of left) {
    await docMountFolders.update(row.id, { parentId: await parentOf(standing) });
  }
  for (const link of staying) await fileUnderOwnFolder(link);
}
