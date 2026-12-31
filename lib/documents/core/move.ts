/**
 * Renaming or moving a document within its store, the rename-target math,
 * and the `chat_documents` sweeps that keep open documents pointing at a file
 * that moved, and close those whose file was deleted.
 *
 * @module lib/documents/core/move
 */

import path from 'path';
import { logger } from '@/lib/logger';
import { moveResolvedFile, statResolvedFile, type ResolvedPath } from '@/lib/doc-edit';
import { moveDatabaseFile, DatabaseStoreError } from '@/lib/mount-index/database-store';
import { getRepositories, type RepositoryContainer } from '@/lib/repositories/factory';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { getErrorMessage } from '@/lib/error-utils';
import { isJobChild } from '@/lib/process/runtime';
import type { ChatDocument } from '@/lib/schemas/chat-document.types';
import { rowsAtPath, type ChatDocumentPlace } from '@/lib/database/repositories/chat-documents.repository';
import { storeMayBeRead } from '@/lib/mount-index/capabilities';
import { resolveProjectStore } from '@/lib/mount-index/reach';
import type { DocMountFileLinkWithContent, DocMountPoint } from '@/lib/schemas/mount-index.types';
import { matchStoreRef } from '@/lib/mount-index/store-ref';
import { isInsideStoreFolder, sameStorePath } from '@/lib/mount-index/store-path-fold';
import { publishMountChange } from '@/lib/mount-index/realtime';
import { afterChange } from '@/lib/mount-index/after-change';
import { detectNativeText } from '@/lib/mount-index/path-utils';
import type { DocumentPolicy } from '@/lib/doc-edit/document-policy';
import { foldDiskPath, isAnotherFileOnDisk } from '@/lib/mount-index/same-disk-file';
import { diskPathOf, findIndexedEntry, findUploadApartFromDisk, findUploadBesideFile, indexedEntryPathAt, linksIn, openFolder, type StoreFolder } from '@/lib/mount-index/indexed-place';
import { isPathOutsideBaseError } from '@/lib/paths/resolve-inside';
import { getFilesDir } from '@/lib/paths';
import { recordedMountPoint } from '@/lib/chat-documents/store-ref';
import { getGeneralMountPointId } from '@/lib/instance-settings';
import { assertMissingNotUnreachable, statDocument, pathTaken, uploadedFileAt } from './read';
import { afterDocumentWrite, assertRoomForFile, isPathTakenError } from './write';
import { guardDocumentWrite, type DocumentWriteOptions } from './store-guard';

export type RenameDocumentResult =
  | { ok: true }
  | { ok: false; reason: 'source-missing' | 'source-not-a-file' | 'destination-taken' };

/**
 * Whether a rename changes only letter case — a legal rename that a
 * case-insensitive existence probe would report as a conflict with itself.
 * A database store folds as its index does (`sameStorePath`). For a folder
 * the disk decides whether the two spellings are one file, so a rename that
 * may be case-only is settled by `isAnotherFileOnDisk`.
 */
function isCaseOnlyStoreRename(from: string, to: string): boolean {
  return from !== to && sameStorePath(from, to);
}

function mayBeCaseOnlyDiskRename(from: string, to: string): boolean {
  return from !== to && from.toLowerCase() === to.toLowerCase();
}

/**
 * Where a rename on disk that only respells the file's own name lands
 * (`notes.md` to `Notes.md`, on a disk where the two are one file), or null
 * for any other move. The resolver gives both ends the disk's spelling, so
 * such a target resolves to the source itself: it looked taken, and the
 * rename was refused (#1109). The name asked for is put back here.
 *
 * Null too when either path is a symbolic link ({@link respellsLink} is for
 * those). A linked folder along a path changes nothing: both lead to one file,
 * in the folder where it really is.
 */
function respelledOnDisk(from: ResolvedPath, to: ResolvedPath): ResolvedPath | null {
  if (from.absolutePath !== to.absolutePath || from.entryPath !== undefined || to.entryPath !== undefined) return null;
  const newName = path.posix.basename(to.relativePath);
  if (path.posix.basename(from.relativePath) === newName) return null;
  const { diskRelativePath, ...target } = to;
  if (foldDiskPath(path.basename(to.absolutePath)) !== foldDiskPath(newName)) return null;
  // The disk will have the new name, in the folder it has now.
  const onDisk = path.posix.join(path.posix.dirname(diskRelativePath ?? to.relativePath), newName);
  return {
    ...target,
    absolutePath: path.join(path.dirname(to.absolutePath), newName),
    ...(onDisk === to.relativePath ? {} : { diskRelativePath: onDisk }),
  };
}

/**
 * Whether a rename changes only the spelling of a symbolic link's own name
 * (`entryPath`, #1126). Where the disk keeps the two names apart, a link at the
 * second one is another entry, and the move itself refuses it.
 */
function respellsLink(from: ResolvedPath, to: ResolvedPath): boolean {
  return from.entryPath !== undefined && to.entryPath !== undefined
    && from.entryPath !== to.entryPath
    && foldDiskPath(from.entryPath) === foldDiskPath(to.entryPath);
}

/**
 * Whether something holds the destination of a move on disk. `target` is `to`,
 * or the respelled path ({@link respelledOnDisk}). A symbolic link there holds
 * it, even a broken one, whose path reads as free because a check follows it.
 */
async function destinationTakenOnDisk(from: ResolvedPath, to: ResolvedPath, target: ResolvedPath): Promise<boolean> {
  if (respellsLink(from, to)) return false;
  if (to.entryPath !== undefined) return true;
  // On a case-sensitive disk `notes.md` and `Notes.md` are two files, and the
  // rename would replace the second. A link's own path says nothing of its
  // target's, so only a regular file is compared.
  const sameFile = from.entryPath === undefined
    && (target !== to || mayBeCaseOnlyDiskRename(from.absolutePath, to.absolutePath));
  return sameFile ? isAnotherFileOnDisk(from.absolutePath, target.absolutePath) : pathTaken(to);
}

/**
 * Move an uploaded file whose bytes a folder-backed store keeps in the
 * database, through the store's own move of one (`moveHeldUpload`, at once in
 * the job child too). A new name that does not suit the content is `UNSUPPORTED`.
 */
async function renameUploadInFolderStore(
  link: DocMountFileLinkWithContent,
  to: ResolvedPath,
): Promise<RenameDocumentResult> {
  const { moveHeldUpload } = await import('@/lib/mount-index/file-ops');
  const outcome = await moveHeldUpload({
    linkId: link.id,
    sourceMountPointId: link.mountPointId,
    sourceRelativePath: link.relativePath,
    destMountPointId: link.mountPointId,
    destRelativePath: to.relativePath,
  });
  logger.debug('renameDocument: an upload kept in the database by a folder-backed store', {
    mountPointId: link.mountPointId, linkId: link.id, from: link.relativePath, to: to.relativePath, outcome,
  });
  if (outcome === 'destination-taken') return { ok: false, reason: 'destination-taken' };
  // No folder watcher sees this move.
  publishMountChange(link.mountPointId);
  return { ok: true };
}

/** What closes a file under its new name, and what takes that back when the file did not move. */
interface NewNameClosed {
  closedAs?: DocumentPolicy;
  undo: (leftAt?: string) => Promise<void>;
}

/**
 * What closes a file on disk whose new name would not say so: `notes.md` with
 * `character_read: false`, renamed to `notes.txt`. Asked of the file itself, as
 * the store browser's move does, since it can have no entry or an older one. The
 * new name is closed by the time this answers, before the file is there.
 */
async function closeUnderNewName(store: DocMountPoint, from: string, to: string): Promise<NewNameClosed> {
  const [oldType, newType] = [detectNativeText(from), detectNativeText(to)];
  if (newType === 'markdown' || (oldType ?? newType) === null) return { undo: async () => undefined };
  const { closeNewNameOf } = await import('@/lib/mount-index/file-ops');
  return closeNewNameOf(store, from, to);
}

/**
 * Move a file from one resolved path to another in the same store. A
 * database store moves the link row (`moveDatabaseFile`), of a document and of
 * an uploaded file alike; an upload a folder-backed store keeps in the database
 * moves the same way ({@link renameUploadInFolderStore}); a filesystem
 * path is renamed on disk, its link re-pointed (`updateLinkLocation`), and
 * then refreshed ({@link afterDocumentWrite}).
 * Never overwrites: the source must be a file ({@link statDocument}, or
 * {@link uploadedFileAt}, #1131), and the destination must be held by nothing — a document, a folder or an uploaded
 * blob ({@link pathTaken}). A file that arrives there after that check is
 * refused the same way: the move itself never replaces one, in either kind of
 * store. A rename that changes only letter case is not held up by the file
 * itself. `DatabaseStoreError` UNSUPPORTED (a new name that does not suit the
 * content) bubbles, and so does the `FileOpError` CONFLICT of a move
 * on disk that something else saved over while it was under way
 * (`moveFileOnDisk`), the CONFLICT of a source that cannot be found because the
 * store's own folder is away, the PATH_TAKEN of a destination below a file of a
 * database store, and the INVALID_PATH of one below an
 * upload ({@link assertRoomForFile}). A symbolic link in a folder-backed store is moved as a
 * link: the file it leads to, and that file's index entry, stay as they are, and
 * the moved link gets no entry of its own, since scans skip links (#1126).
 * Refused, before anything is looked up, when the store is being converted or is disabled
 * ({@link guardDocumentWrite}).
 */
export async function renameDocument(
  from: ResolvedPath,
  to: ResolvedPath,
  opts: DocumentWriteOptions = {},
): Promise<RenameDocumentResult> {
  await guardDocumentWrite({ ...to, mountPointId: to.mountPointId ?? from.mountPointId }, 'moveIn', 'renameDocument', opts);
  await guardDocumentWrite(from, 'moveOut', 'renameDocument', opts);
  // An upload whose folder is now a link is what is moved, though the path leads
  // on disk to another file, which stays with its own entry.
  // A failed read of the store or of the index is not "no upload", so it ends the move.
  const { mountPointId: storeId } = from;
  const store = storeId && from.mountType !== 'database'
    ? await withStrictRepositoryFailures(() => getRepositories().docMountPoints.findById(storeId)) : null;
  const apart = store ? await findUploadApartFromDisk(store, from.relativePath) : null;
  const source = apart ? null : await statDocument(from);
  const upload = apart ?? (source === null ? await uploadedFileAt(from) : null);
  if (source === null && !upload) {
    await assertMissingNotUnreachable(from);
    return { ok: false, reason: 'source-missing' };
  }
  if (source === 'folder') return { ok: false, reason: 'source-not-a-file' };

  if (from.mountType === 'database' && from.mountPointId) {
    if (!isCaseOnlyStoreRename(from.relativePath, to.relativePath)
      && (await pathTaken({ ...to, mountPointId: from.mountPointId }))) {
      logger.debug('renameDocument: destination taken', {
        mountPointId: from.mountPointId,
        from: from.relativePath,
        to: to.relativePath,
      });
      return { ok: false, reason: 'destination-taken' };
    }
    try {
      await moveDatabaseFile(
        { mountPointId: from.mountPointId, relativePath: from.relativePath },
        { mountPointId: from.mountPointId, relativePath: to.relativePath },
      );
    } catch (error) {
      if (isPathTakenError(error) || (error instanceof DatabaseStoreError && error.code === 'CONFLICT')) {
        return { ok: false, reason: 'destination-taken' };
      }
      throw error;
    }
    logger.debug('renameDocument: moved a file in a database store', {
      mountPointId: from.mountPointId,
      from: from.relativePath,
      to: to.relativePath,
      uploaded: !!upload,
    });
    return { ok: true };
  }
  if (upload) return renameUploadInFolderStore(upload, to);

  const respelled = respelledOnDisk(from, to);
  if (respelled) {
    logger.debug('renameDocument: only the spelling of the name changes on this disk', {
      mountPointId: from.mountPointId,
      from: from.relativePath,
      to: to.relativePath,
    });
  }
  const target = respelled ?? to;
  if (await destinationTakenOnDisk(from, to, target)) {
    logger.debug('renameDocument: destination taken', { from: from.relativePath, to: to.relativePath });
    return { ok: false, reason: 'destination-taken' };
  }
  await assertRoomForFile(to);
  // A file in a folder-backed store keeps its index entry: its link is found
  // before the disk move and re-pointed after it (`updateLinkLocation`, at once
  // in the job child too, #1116), so its chunks, embeddings, caption and hard-link group move
  // with it. Indexed afresh, the new path was a new file and the old one stayed
  // in search until the watcher saw it go. Named through a linked folder, the
  // file has its entry under its own path (#1135). Where the entry is that of an
  // upload with other bytes, it stays with the upload, and the file moved gets
  // one of its own.
  const link = store && !(await findUploadBesideFile(store, from.relativePath))
    ? await withStrictRepositoryFailures(() => findIndexedEntry(store, from.relativePath)) : null;
  let movedAsLink = false;
  let freed: string | undefined;
  let newName: NewNameClosed = { undo: async () => undefined };
  if (store && from.entryPath === undefined) {
    const { beforeNameLeaves } = await import('@/lib/mount-index/folder-store-index');
    await beforeNameLeaves(store, from.absolutePath);
    newName = await closeUnderNewName(store, from.relativePath, to.relativePath);
  }
  try {
    // The disk may have the new spelling already, and only the index not.
    if (from.entryPath !== undefined || target.absolutePath !== from.absolutePath) {
      // A move to another disk (through a linked folder) is a copy, and the file here is then removed for good.
      const { fileWithOneName } = await import('@/lib/mount-index/hard-link-names');
      const onlyName = store ? await fileWithOneName(from.entryPath ?? from.absolutePath) : null;
      const outcome = await moveResolvedFile(from, target);
      movedAsLink = from.entryPath !== undefined && outcome !== 'copied';
      if (outcome === 'copied') freed = onlyName ?? undefined;
    }
  } catch (error) {
    await newName.undo(isPathTakenError(error) ? undefined : target.absolutePath);
    if (!isPathTakenError(error)) throw error;
    logger.debug('renameDocument: a file arrived at the destination before the move', {
      mountPointId: from.mountPointId,
      from: from.relativePath,
      to: to.relativePath,
    });
    return { ok: false, reason: 'destination-taken' };
  }
  if (link && from.mountPointId) {
    const { updateLinkLocation } = await import('@/lib/mount-index/file-ops');
    const entry: Parameters<typeof updateLinkLocation>[0] = {
      linkId: link.id,
      sourceMountPointId: from.mountPointId,
      sourceRelativePath: link.relativePath,
      destMountPointId: to.mountPointId ?? from.mountPointId,
      destRelativePath: to.relativePath,
      freed,
    };
    await afterChange('move the index entry of a renamed file', { ...entry }, () => updateLinkLocation(entry), undefined);
  }
  logger.debug('renameDocument: moved file', {
    from: from.relativePath,
    to: to.relativePath,
    linkMoved: !!link,
    movedAsLink,
  });
  if (!movedAsLink) await afterDocumentWrite(target, { closedAs: newName.closedAs });
  return { ok: true };
}

export type RenameTarget =
  | { ok: true; newFilePath: string; newDisplayTitle: string }
  | { ok: false; reason: string };

/**
 * Turn a user-typed title into the rename target path: the input is the new
 * basename (directory preserved); a missing extension inherits the old one so
 * users can type "backstory" and get "backstory.md". Path separators are
 * rejected — this is a rename within the current directory, not a move.
 */
export function computeRenameTarget(currentFilePath: string, newTitle: string): RenameTarget {
  const raw = newTitle.trim();
  if (!raw) {
    return { ok: false, reason: 'Name cannot be empty' };
  }
  if (raw.includes('/') || raw.includes('\\')) {
    return { ok: false, reason: 'Name cannot contain path separators' };
  }
  if (raw === '.' || raw === '..' || raw.split(/[\\/]/).includes('..')) {
    return { ok: false, reason: 'Invalid name' };
  }

  const oldExt = path.extname(currentFilePath);
  const oldDir = path.dirname(currentFilePath);
  const newBasename = path.extname(raw) ? raw : `${raw}${oldExt}`;
  const newFilePath = oldDir === '.' || oldDir === ''
    ? newBasename
    : `${oldDir.replace(/\\/g, '/')}/${newBasename}`;

  return { ok: true, newFilePath, newDisplayTitle: path.basename(newFilePath) };
}

/** A project's legacy directory, which is in no store, as the change that was made in it knows it. */
interface LegacyDirectory {
  /** Whose directory it is, or null when that could not be read. */
  projectId: string | null;
  /** The chat the change was made from. */
  chatId?: string;
}

/** Where a move landed, as the sweep needs it. */
interface SweepStore {
  /** The scope and store reference the caller addressed the file through. */
  scope: string;
  mountPoint: string | null | undefined;
  /**
   * The resolved store's id. When given, a row recorded under a different
   * address for the same store — `project` for the project's official store,
   * or that store by name — is swept too. Without it only rows under the
   * caller's exact (scope, mountPoint) are.
   */
  mountPointId?: string | null;
}

const projectIdOfChat = async (chatId: string, repos: RepositoryContainer): Promise<string | null> =>
  (await repos.chats.findById(chatId))?.projectId ?? null;

/**
 * Decide, row by row, whether a `chat_documents` row addresses the store a
 * move happened in. With the store's id in hand, a row's own address is
 * resolved to a store id and compared: a `document_store` row by the store
 * reference it holds (the store's id, or in an older row its name —
 * `matchStoreRef`), a `project` row through its chat's project's official
 * store — so a `project` row from another project's chat is not swept just
 * because it too says `project` — and a `general` row through the Quilltap
 * General store, which that scope means (#402). A project's legacy directory is
 * in no store: there `legacy` says whose it is, and only the `project` rows of
 * that project's chats match. When its project could not be read, a chat is
 * known to be in it only if it is the one the change was made from: the same
 * path in any other project is another file. Every row matches literally when
 * the caller has neither. Lookups are cached for one sweep.
 */
function sameStoreMatcher(store: SweepStore, repos: RepositoryContainer, legacy?: LegacyDirectory) {
  const callerMount = store.mountPoint ?? null;
  const byChat = new Map<string, Promise<string | null>>();
  const projectOfChat = new Map<string, Promise<string | null>>();
  let allStores: Promise<DocMountPoint[]> | null = null;
  let generalStoreId: Promise<string | null> | null = null;

  const storeIdForRef = async (ref: string): Promise<string | null> => {
    allStores ??= repos.docMountPoints.findAll();
    return matchStoreRef(ref, await allStores)?.store.id ?? null;
  };

  const storeIdForChatProject = (chatId: string) => {
    let pending = byChat.get(chatId);
    if (!pending) {
      pending = (async () => {
        const chat = await repos.chats.findById(chatId);
        if (!chat?.projectId) return null;
        // Ids are compared, nothing is read or written: a disabled store's
        // rows are still swept, a store that is gone has none to sweep.
        const projectStore = await resolveProjectStore(
          chat.projectId,
          { for: 'row', context: 'chat-documents-sweep' },
          repos,
        );
        return projectStore.store?.id ?? null;
      })();
      byChat.set(chatId, pending);
    }
    return pending;
  };

  return async (row: ChatDocumentPlace): Promise<boolean> => {
    if (legacy && !store.mountPointId) {
      if (row.scope !== 'project') return false;
      if (!legacy.projectId) return row.chatId === legacy.chatId;
      let project = projectOfChat.get(row.chatId);
      if (!project) {
        project = projectIdOfChat(row.chatId, repos);
        projectOfChat.set(row.chatId, project);
      }
      return (await project) === legacy.projectId;
    }
    const literal = row.scope === store.scope && (row.mountPoint ?? null) === callerMount;
    if (!store.mountPointId) return literal;
    if (row.scope === 'general') {
      if (literal) return true;
      generalStoreId ??= getGeneralMountPointId();
      return (await generalStoreId) === store.mountPointId;
    }
    if (row.scope === 'document_store' && row.mountPoint) {
      if (literal || row.mountPoint === store.mountPointId) return true;
      return (await storeIdForRef(row.mountPoint)) === store.mountPointId;
    }
    if (row.scope === 'project') {
      return (await storeIdForChatProject(row.chatId)) === store.mountPointId;
    }
    return false;
  };
}

/** Whether a move or a delete in this store is only buffered by now: the job child's, in a database-backed one. */
async function changesAreBuffered({ mountPointId }: SweepStore, repos: RepositoryContainer): Promise<boolean> {
  return isJobChild() && !!mountPointId && (await withStrictRepositoryFailures(() => repos.docMountPoints.findById(mountPointId)))?.mountType === 'database';
}

/**
 * How a sweep re-points a row. In the job child a move in a database-backed
 * store is only buffered, and the parent may yet leave it out, so nothing is
 * saved here: the job's own reads show the new path (`followMove`), and the
 * parent sweeps for the moves it made (`followOpenDocuments`, #1115). A file in
 * a folder-backed store has moved on disk by now, in the child too, and its rows
 * are updated from there.
 *
 * Answers whether the row moved. In the child an update is only buffered and
 * answers nothing, so one that was sent counts as made.
 */
async function rowMover(
  store: SweepStore,
  repos: RepositoryContainer,
): Promise<(row: ChatDocument, patch: Partial<ChatDocument>) => Promise<boolean>> {
  const { mountPointId } = store;
  if (mountPointId && await changesAreBuffered(store, repos)) {
    logger.debug('Open documents follow a buffered move in this job only; the parent re-points them', { mountPointId });
    return async (row, patch) => {
      await repos.chatDocuments.followMove(row.id, patch, { mountPointId, filePath: row.filePath });
      return true;
    };
  }
  return (row, patch) => giveRowPlace(row, patch, repos);
}

/**
 * Give a row the path its file has now. A chat has one row for one document, so
 * where the same chat has the file open by that path already, that row stays: its
 * id is the one its tab holds, and the one a rename has just answered with. The
 * row that arrives goes, and so an old closed entry never takes the place of an
 * open one. Where the row that is there is closed, it is older history, and
 * `update` puts this one in its place (#414).
 */
async function giveRowPlace(row: ChatDocument, patch: Partial<ChatDocument>, repos: RepositoryContainer): Promise<boolean> {
  const at = { ...row, ...patch };
  const open = (await repos.chatDocuments.findOpenForChat(row.chatId)).find((other) => other.id !== row.id
    && other.filePath === at.filePath && other.scope === at.scope && (other.mountPoint || null) === (at.mountPoint || null));
  if (open) {
    logger.debug('A chat has this file open by its new path already; that entry stays and the other goes', {
      chatId: row.chatId, kept: open.id, removed: row.id, from: row.filePath, to: at.filePath,
    });
    await repos.chatDocuments.delete(row.id);
    return true;
  }
  const updated = await repos.chatDocuments.update(row.id, patch);
  return isJobChild() || !!updated;
}

/** Where the file of an open document is on disk. */
interface PlaceOnDisk {
  /** The path of the entry it is open by: linked folders followed, a link at the end not. */
  ownPath: string;
  /** The path of the file itself: a link at the end followed too, when it leads to a file. */
  leadsTo: string;
}

/** An open document whose path runs through a symbolic link, or ends in one, and where its file really is. */
type OpenThroughLink = PlaceOnDisk & Pick<ChatDocument, 'id' | 'filePath' | 'scope' | 'mountPoint'>;

/** What a move or a delete has to know of the open documents before it changes the disk ({@link openDocumentsBeforeMove}). */
export interface OpenBeforeMove {
  /** The file's or folder's own path: the path named, or where a linked folder along it leads. */
  ownPath: string;
  throughLinks: OpenThroughLink[];
  /** The rows there were, so that the sweep can tell one that was opened since. */
  rowIds?: ReadonlySet<string>;
  /** The project directory the file is in, when it is in no store. */
  legacy?: LegacyDirectory;
}

/** The folder on disk that open documents are looked up in. */
type DiskArea = StoreFolder;

/** A folder-backed store's folder, or a project's legacy directory; null for a database store, which has no links, and for one that is out of sight, which is not looked at. */
async function diskAreaOf(
  { mountPointId }: SweepStore,
  legacy: LegacyDirectory | undefined,
  repos: RepositoryContainer,
): Promise<DiskArea | null> {
  if (!mountPointId) return legacy?.projectId ? openFolder(path.join(getFilesDir(), legacy.projectId)) : null;
  const store = await withStrictRepositoryFailures(() => repos.docMountPoints.findById(mountPointId));
  return store && store.mountType !== 'database' && store.basePath && storeMayBeRead(store) ? store : null;
}

/** Whether a file is there. A disk that cannot say throws: that is no "nothing there". */
async function isFileAt(area: DiskArea, relativePath: string): Promise<boolean> {
  const absolutePath = path.join(area.basePath, relativePath);
  return (await statResolvedFile({ scope: 'document_store', relativePath, absolutePath }))?.isFile ?? false;
}

/**
 * Whether a row found by its path is of another file than the one asked about.
 * The rows are found whatever their letter case (#147), and two such paths need
 * not be one file. A database store folds ASCII letters only (`Café.md` and
 * `CAFÉ.md` are two documents, #224), and a disk may keep `notes.md` and
 * `Notes.md` apart: there the row's own file is still in its place once the other
 * has gone. `newPath` is where the file went in the same store, because a rename
 * that only respells the name leaves something at both spellings.
 */
async function isAnotherFile(
  area: DiskArea | null,
  mountPointId: string | null | undefined,
  rowPath: string,
  askedPath: string,
  repos: RepositoryContainer,
  newPath?: string,
): Promise<boolean> {
  if (rowPath === askedPath) return false;
  const oneRow = sameStorePath(rowPath, askedPath);
  if (!area) return !oneRow;
  if (newPath !== undefined && foldDiskPath(newPath) === foldDiskPath(rowPath)) return false;
  if (await isFileAt(area, rowPath)) return true;
  // An upload the store keeps in the database is not on disk, and the index tells the two apart.
  return !oneRow && !!mountPointId
    && (await withStrictRepositoryFailures(() => repos.docMountFileLinks.findByMountPointAndPath(mountPointId, rowPath)))?.source === 'database';
}

/**
 * Where every `chat_documents` row's document is. The job child buffers its writes, and only the
 * reads of one chat, one path or one folder answer with them, so there the rows
 * are read again chat by chat. A chat whose first document this job opened has
 * no row in the database yet: the caller names it.
 */
async function everyChatDocument(repos: RepositoryContainer, chatId?: string): Promise<readonly ChatDocumentPlace[]> {
  const rows = await repos.chatDocuments.findPlaces();
  if (!isJobChild()) return rows;
  const chatIds = new Set([...rows.map((row) => row.chatId), ...(chatId ? [chatId] : [])]);
  const byChat = await Promise.all([...chatIds].map((id) => repos.chatDocuments.findByChatId(id)));
  return byChat.flat();
}

/**
 * Where a path leads on disk, or null when that cannot be asked. A link at the
 * end that leads to no file of the area, or round in a circle, is its own place,
 * unless it leads to what `isMoved` says has just been moved or deleted.
 */
async function placeOnDisk(
  area: DiskArea,
  filePath: string,
  isMoved: (relativePath: string) => boolean = () => false,
): Promise<PlaceOnDisk | null> {
  try {
    const ownPath = await indexedEntryPathAt(area, filePath);
    const leadsTo = await diskPathOf(area, filePath).catch((error: unknown) => {
      if (isPathOutsideBaseError(error) || (error as NodeJS.ErrnoException | null)?.code === 'ELOOP') return ownPath;
      throw error;
    });
    if (sameStorePath(leadsTo, ownPath)) return { ownPath, leadsTo: ownPath };
    return { ownPath, leadsTo: isMoved(leadsTo) || await isFileAt(area, leadsTo) ? leadsTo : ownPath };
  } catch (error) {
    logger.debug('The path of an open document cannot be followed on disk', {
      basePath: area.basePath, filePath, error: getErrorMessage(error),
    });
    return null;
  }
}

/** The symbolic links in each folder that was asked about, by the folder's path. */
type LinksByFolder = Map<string, Promise<ReadonlySet<string>>>;

/**
 * What the moves or deletes of one request need not look up again for each file:
 * it is handed to {@link openDocumentsBeforeMove} for each of them. A folder is
 * listed once, and the open documents behind links are looked for again only when
 * a row has come, gone or moved.
 */
export interface SweepLookups {
  links: LinksByFolder;
  behindLinks?: { store: string; rows: readonly ChatDocumentPlace[]; rowIds: ReadonlySet<string>; throughLinks: OpenThroughLink[] };
}

/** Make one for each request. */
export const newSweepLookups = (): SweepLookups => ({ links: new Map() });

/**
 * Whether a path may name a file that is elsewhere: a folder along it or its
 * last name is a symbolic link, or it has a letter that a disk can spell in two
 * ways. Most open documents have a plain path, and for those one listing of each
 * folder is all the disk is asked.
 */
async function mayLeadElsewhere(area: DiskArea, filePath: string, links: LinksByFolder): Promise<boolean> {
  const names = filePath.split('/');
  if (!/^[\x20-\x7e]*$/.test(filePath) || names.some((name) => name === '' || name === '.' || name === '..')) return true;
  let folder = '.';
  for (const name of names) {
    let inFolder = links.get(folder);
    if (!inFolder) {
      inFolder = linksIn(area, folder).then((found) => new Set(found.map(foldDiskPath)));
      links.set(folder, inFolder);
    }
    if ((await inFolder).has(foldDiskPath(name))) return true;
    folder = path.posix.join(folder, name);
  }
  return false;
}

/** How many paths are looked up on disk at a time. */
const LOOKUPS_AT_ONCE = 16;

/**
 * The rows of a store, or of a legacy directory, whose path is not the path of
 * their file. The disk is asked once for each path. Which project a row's chat
 * is in takes a read of the chat, so that is asked only of a row with a link.
 */
async function rowsThroughLinks(
  area: DiskArea,
  rows: readonly ChatDocumentPlace[],
  sameStore: (row: ChatDocumentPlace) => Promise<boolean>,
  isMoved: (relativePath: string) => boolean,
  links: LinksByFolder = new Map(),
): Promise<OpenThroughLink[]> {
  const asked: ChatDocumentPlace[] = [];
  for (const row of rows) if (row.scope === 'project' || (await sameStore(row))) asked.push(row);
  const places = new Map<string, PlaceOnDisk | null>();
  const paths = [...new Set(asked.map((row) => row.filePath))];
  for (let from = 0; from < paths.length; from += LOOKUPS_AT_ONCE) {
    await Promise.all(paths.slice(from, from + LOOKUPS_AT_ONCE).map(async (filePath) => {
      if (await mayLeadElsewhere(area, filePath, links)) places.set(filePath, await placeOnDisk(area, filePath, isMoved));
    }));
  }
  const found: OpenThroughLink[] = [];
  for (const row of asked) {
    const { id, filePath, scope, mountPoint } = row;
    const place = places.get(filePath);
    if (!place || (sameStorePath(place.ownPath, filePath) && place.leadsTo === place.ownPath)) continue;
    if (scope === 'project' && !(await sameStore(row))) continue;
    found.push({ id, filePath, scope, mountPoint, ...place });
  }
  return found;
}

/**
 * Where the open documents of a folder-backed store, or of a project's legacy
 * directory, really are, asked before a file or a folder in it is moved, or a
 * file deleted, and handed to the sweep after it. A document can be open by a
 * path that runs through a linked folder or ends in a link, which says nothing
 * of the file it leads to, and once that has moved the link leads nowhere
 * (#1141, #1151).
 *
 * `filePath` is for a file and `folderPath` for a folder. `chatId` is the chat
 * the change is made from: its project is the one whose legacy directory a
 * `project` path in no store is in, and without it no rows are swept there.
 * `shared` is handed to the calls for all the files of one request. Nothing is
 * looked up in a database store, which has no links. Best-effort, as the sweeps are: a failure is logged, and the move goes
 * on. A document whose path cannot be followed is left out, and the others are
 * still found.
 */
export async function openDocumentsBeforeMove(
  params: SweepStore & ({ filePath: string } | { folderPath: string }),
  opts: { repos?: RepositoryContainer; chatId?: string; shared?: SweepLookups } = {},
): Promise<OpenBeforeMove> {
  const moved = 'filePath' in params ? params.filePath : params.folderPath;
  const before: OpenBeforeMove = { ownPath: moved, throughLinks: [] };
  try {
    const repos = opts.repos ?? getRepositories();
    if (!params.mountPointId && params.scope === 'project') {
      // Set first: were the read to throw, the sweep still must not go by the path alone.
      before.legacy = { projectId: null, chatId: opts.chatId };
      before.legacy.projectId = opts.chatId ? await projectIdOfChat(opts.chatId, repos) : null;
      if (!before.legacy.projectId) {
        logger.warn('The project of a chat could not be read; only its own open documents follow a change of its files', {
          chatId: opts.chatId, moved,
        });
      }
    }
    const area = await diskAreaOf(params, before.legacy, repos);
    if (!area) return before;
    // An upload whose folder is now a link is what is moved, not the file its path leads to.
    const storeId = 'filePath' in params ? params.mountPointId : null;
    const store = storeId ? await withStrictRepositoryFailures(() => repos.docMountPoints.findById(storeId)) : null;
    const apart = store ? await findUploadApartFromDisk(store, moved) : null;
    if (!apart) before.ownPath = await indexedEntryPathAt(area, moved);
    const rows = await everyChatDocument(repos, opts.chatId);
    const inStore = JSON.stringify([params.mountPointId, before.legacy]);
    let found = opts.shared?.behindLinks;
    // The same array while nothing has been written (`findPlaces`), so the rows are seldom compared.
    if (found?.store !== inStore || (found.rows !== rows && JSON.stringify(found.rows) !== JSON.stringify(rows))) {
      found = {
        store: inStore,
        rows,
        rowIds: new Set(rows.map((row) => row.id)),
        throughLinks: await rowsThroughLinks(
          area, rows, sameStoreMatcher(params, repos, before.legacy),
          movedTest('filePath' in params ? 'file' : 'folder', before.ownPath), opts.shared?.links),
      };
      if (opts.shared) opts.shared.behindLinks = found;
    }
    before.rowIds = found.rowIds;
    before.throughLinks = found.throughLinks;
    // With no file on disk there, a document open by that path shows the upload.
    if (apart && !(await isFileAt(area, moved))) {
      before.throughLinks = before.throughLinks.filter((open) => !sameStorePath(open.filePath, moved));
    }
    logger.debug('Looked up where the open documents are before a move or a delete', {
      mountPointId: params.mountPointId ?? null, legacyProjectId: before.legacy?.projectId,
      moved, ownPath: before.ownPath, throughLinks: before.throughLinks.length,
    });
  } catch (error) {
    logger.warn('Could not look up the documents open through a link before a move or a delete', {
      mountPointId: params.mountPointId, moved, error: getErrorMessage(error),
    });
  }
  return before;
}

/**
 * Every row at a path, letter case aside. A folder of many files asks this of each
 * of them, and most are open nowhere: only a path that a row has is read in full.
 * The job child's own writes show in the full read alone, so there it is always made.
 */
async function rowsRecordedAt(filePath: string, repos: RepositoryContainer): Promise<ChatDocument[]> {
  if (!isJobChild() && rowsAtPath(await repos.chatDocuments.findPlaces(), filePath).length === 0) return [];
  return repos.chatDocuments.findByFilePath(filePath);
}

/** Whether a path is the moved file's own, or in the moved folder. */
function movedTest(kind: 'file' | 'folder', ownPath: string): (relativePath: string) => boolean {
  return kind === 'file'
    ? (relativePath) => sameStorePath(relativePath, ownPath)
    : (relativePath) => isInsideStoreFolder(relativePath, ownPath);
}

/**
 * The open documents behind links as a sweep goes through them, by row id: the
 * ones known before the change, and any that was opened while it was under way.
 * For those the disk is asked now, which works because a link that is broken
 * still says where its file was.
 */
async function openThroughLinks(
  area: DiskArea | null,
  before: OpenBeforeMove,
  kind: 'file' | 'folder',
  sameStore: (row: ChatDocumentPlace) => Promise<boolean>,
  repos: RepositoryContainer,
): Promise<Map<string, OpenThroughLink>> {
  const { rowIds } = before;
  const since = area && rowIds ? (await repos.chatDocuments.findPlaces()).filter((row) => !rowIds.has(row.id)) : [];
  const opened = area && since.length > 0
    ? await rowsThroughLinks(area, since, sameStore, movedTest(kind, before.ownPath))
    : [];
  return new Map([...before.throughLinks, ...opened].map((open) => [open.id, open]));
}

/**
 * A row as it is now, or null when it has gone or has another address than it had
 * before the move. The store counts too: moving a folder to another store sweeps
 * once for each file, and an earlier sweep may have taken the row there already.
 */
async function rowStillAt(
  repos: RepositoryContainer,
  { id, filePath, scope, mountPoint }: OpenThroughLink,
): Promise<ChatDocument | null> {
  return (await repos.chatDocuments.findByFilePath(filePath)).find((row) => row.id === id
    && row.scope === scope && (row.mountPoint || null) === (mountPoint || null)) ?? null;
}

/**
 * The file's own path for a document whose file stayed where it was, when the
 * path the document is open by does not lead to it any more; null while it does.
 */
async function ownPathIfLinkBroke(area: DiskArea | null, open: OpenThroughLink): Promise<string | null> {
  if (!area) return null;
  const now = await placeOnDisk(area, open.filePath);
  if (now && sameStorePath(now.leadsTo, open.leadsTo)) return null;
  logger.debug('A document was open through a link that leads to it no more; it is open by its own path now', {
    chatDocumentId: open.id, from: open.filePath, to: open.leadsTo,
  });
  return open.leadsTo;
}

/** Where a document that was open through a link is after a move, and whether the move took it there. */
interface NewPlace {
  filePath: string;
  moved: boolean;
}

/**
 * The path of a document that was open through a link, once a move is made, or
 * null when the one it has still leads to its file. `newPathOf` answers where
 * the move put a path, null for one it did not move, and `entryPaths` are the
 * paths of the document that may have moved as such. When a link itself moved,
 * the document takes its new name if that leads to the same file, and otherwise
 * the file's own path. That is not asked of a move to another store (`leftArea`).
 */
async function placeAfterMove(
  area: DiskArea | null,
  open: OpenThroughLink,
  entryPaths: readonly string[],
  newPathOf: (relativePath: string) => Promise<string | null>,
  { leftArea = false }: { leftArea?: boolean } = {},
): Promise<NewPlace | null> {
  const entry = (await Promise.all(entryPaths.map(newPathOf))).find((found) => found !== null) ?? null;
  const movedFile = await newPathOf(open.leadsTo);
  if (entry !== null) {
    if (!area || leftArea || entry === movedFile) return { filePath: entry, moved: true };
    const [byEntry, file] = await Promise.all([placeOnDisk(area, entry), placeOnDisk(area, movedFile ?? open.leadsTo)]);
    if (byEntry && file && sameStorePath(byEntry.leadsTo, file.leadsTo)) return { filePath: entry, moved: true };
    logger.debug('A document was open through a link that moved and leads to it no more; it is open by its own path now', {
      chatDocumentId: open.id, link: entry, to: movedFile ?? open.leadsTo,
    });
  }
  if (movedFile !== null) return { filePath: movedFile, moved: true };
  const own = entry !== null ? open.leadsTo : await ownPathIfLinkBroke(area, open);
  return own === null ? null : { filePath: own, moved: false };
}

/**
 * Keep every `chat_documents` row still pointing at the old path (any chat's,
 * or the standalone sentinel's) in step with a move, so an open document and
 * the recent-documents list follow it instead of 404ing on the next read.
 * Rows are matched by the store they reach, not the words they were recorded
 * with, so a file opened as `project` in one chat and by store name in another
 * follows a move made through either; so does one opened by its own path when
 * the move named it through a linked folder, or through any link, to a folder or
 * to the file itself, when the move named another path (#1141, #1151). They all
 * get `newFilePath`, whichever path they had. A move of a link takes the rows
 * open through it to its new name, and one that breaks another link gives the
 * rows open through that the path of their file ({@link placeAfterMove}).
 * Best-effort: the move already landed (or
 * is buffered, {@link rowMover}), so a tracking failure is logged and never
 * thrown. Returns how many rows moved, or in the job child how many will when
 * its writes are applied.
 *
 * `before` is what {@link openDocumentsBeforeMove} answered before the move.
 * Without it the links are looked up now, which a file's move leaves in place;
 * only the disk's own spelling of a name with an accented letter may be lost.
 *
 * `mountPoint` is the store the caller addressed — the resolved store's id or
 * name, never a caller's `self` (bug 256).
 *
 * A move into another store passes `newMountPointId`: every swept row is then
 * re-addressed to that store (`document_store` scope, the store's id, as
 * {@link recordedMountPoint} records it), since the old address — a `project`
 * scope, or the old store's reference — no longer reaches the file (#399).
 */
export async function sweepChatDocumentsAfterMove(
  params: SweepStore & {
    oldFilePath: string;
    newFilePath: string;
    /** Defaults to the new path's basename. */
    newDisplayTitle?: string;
    /** The store the file moved into, when it left the one it was in. */
    newMountPointId?: string | null;
    before?: OpenBeforeMove;
  },
  opts: { repos?: RepositoryContainer; logFields?: Record<string, unknown> } = {},
): Promise<number> {
  try {
    const repos = opts.repos ?? getRepositories();
    const moveRow = await rowMover(params, repos);
    const newDisplayTitle = params.newDisplayTitle ?? path.basename(params.newFilePath);
    const changesStore = !!params.newMountPointId && params.newMountPointId !== params.mountPointId;
    const newAddress = changesStore
      ? {
          scope: 'document_store' as const,
          mountPoint: recordedMountPoint('document_store', { mountPointId: params.newMountPointId }),
        }
      : {};
    const before = params.before ?? await openDocumentsBeforeMove({ ...params, filePath: params.oldFilePath }, { repos });
    const sameStore = sameStoreMatcher(params, repos, before.legacy);
    const area = await diskAreaOf(params, before.legacy, repos);
    const throughLinks = await openThroughLinks(area, before, 'file', sameStore, repos);
    const isOther = (relativePath: string, askedPath: string) => isAnotherFile(
      area, params.mountPointId, relativePath, askedPath, repos, changesStore ? undefined : params.newFilePath);
    const newPathOf = async (relativePath: string) =>
      (sameStorePath(relativePath, before.ownPath) && !(await isOther(relativePath, before.ownPath)) ? params.newFilePath : null);
    let rowsUpdated = 0;
    const follow = async (row: ChatDocument, place: NewPlace): Promise<void> => {
      const updated = await moveRow(row, place.moved
        ? { filePath: place.filePath, displayTitle: newDisplayTitle, ...newAddress }
        : { filePath: place.filePath, displayTitle: path.basename(place.filePath) });
      if (updated) rowsUpdated++;
    };
    const seen = new Set(throughLinks.keys());
    for (const oldFilePath of new Set([params.oldFilePath, before.ownPath])) {
      for (const row of await rowsRecordedAt(oldFilePath, repos)) {
        if (seen.has(row.id) || !(await sameStore(row)) || await isOther(row.filePath, oldFilePath)) continue;
        seen.add(row.id);
        await follow(row, { filePath: params.newFilePath, moved: true });
      }
    }
    for (const open of throughLinks.values()) {
      const place = await placeAfterMove(area, open, [open.ownPath], newPathOf, { leftArea: changesStore });
      const row = place && await rowStillAt(repos, open);
      if (place && row) await follow(row, place);
    }
    if (rowsUpdated > 0) {
      logger.info('Swept chat_documents after a document move', {
        ...opts.logFields,
        scope: params.scope,
        mountPoint: params.mountPoint,
        mountPointId: params.mountPointId ?? null,
        newMountPointId: changesStore ? params.newMountPointId : undefined,
        from: params.oldFilePath,
        to: params.newFilePath,
        rowsUpdated,
      });
    } else {
      logger.debug('No chat_documents rows to sweep after a document move', {
        ...opts.logFields,
        scope: params.scope,
        mountPoint: params.mountPoint,
        from: params.oldFilePath,
      });
    }
    return rowsUpdated;
  } catch (error) {
    logger.warn('Failed to sweep chat_documents after a document move', {
      ...opts.logFields,
      scope: params.scope,
      mountPoint: params.mountPoint,
      from: params.oldFilePath,
      to: params.newFilePath,
      error: getErrorMessage(error),
    });
    return 0;
  }
}

/**
 * The folder counterpart of {@link sweepChatDocumentsAfterMove}: rewrites the
 * `oldFolderPath/` prefix on every row under it that reaches the same store,
 * titling each by its new basename. Best-effort; returns how many rows moved.
 *
 * A caller whose folder is on disk passes `before`, which only
 * {@link openDocumentsBeforeMove} could answer before the move. A row under the
 * folder by its own path, or through a link, then moves the same way. A row
 * whose file is elsewhere but whose link went through the moved folder, and
 * leads there no more, gets the file's own path ({@link placeAfterMove}).
 */
export async function sweepChatDocumentsAfterFolderMove(
  params: SweepStore & { oldFolderPath: string; newFolderPath: string; before?: OpenBeforeMove },
  opts: { repos?: RepositoryContainer; logFields?: Record<string, unknown> } = {},
): Promise<number> {
  try {
    const repos = opts.repos ?? getRepositories();
    const before: OpenBeforeMove = params.before ?? { ownPath: params.oldFolderPath, throughLinks: [] };
    const sameStore = sameStoreMatcher(params, repos, before.legacy);
    const moveRow = await rowMover(params, repos);
    const area = await diskAreaOf(params, before.legacy, repos);
    const throughLinks = await openThroughLinks(area, before, 'folder', sameStore, repos);
    const withSlash = (folder: string) => (folder.endsWith('/') ? folder : `${folder}/`);
    const newPrefix = withSlash(params.newFolderPath);
    const oldFolders = [...new Set([params.oldFolderPath, before.ownPath])];
    /** Where the move put a path that is under one of these folders, letter case aside; null for another folder's file. */
    const rebased = async (relativePath: string, oldFolder: string): Promise<string | null> => {
      const rest = relativePath.slice(withSlash(oldFolder).length);
      const other = await isAnotherFile(area, params.mountPointId, relativePath, withSlash(oldFolder) + rest, repos, newPrefix + rest);
      return other ? null : newPrefix + rest;
    };
    const newPathOf = async (relativePath: string): Promise<string | null> => {
      const folder = oldFolders.find((oldFolder) => isInsideStoreFolder(relativePath, oldFolder.replace(/\/$/, '')));
      return folder === undefined ? null : rebased(relativePath, folder);
    };
    let rowsUpdated = 0;
    const follow = async (row: ChatDocument, newFilePath: string): Promise<void> => {
      const updated = await moveRow(row, {
        filePath: newFilePath,
        displayTitle: path.basename(newFilePath),
      });
      if (updated) rowsUpdated++;
    };
    const seen = new Set(throughLinks.keys());
    for (const oldFolder of oldFolders) {
      for (const row of await repos.chatDocuments.findUnderFolder(oldFolder)) {
        if (seen.has(row.id) || !(await sameStore(row))) continue;
        const newFilePath = await rebased(row.filePath, oldFolder);
        if (newFilePath === null) continue;
        seen.add(row.id);
        await follow(row, newFilePath);
      }
    }
    for (const open of throughLinks.values()) {
      const place = await placeAfterMove(area, open, [open.filePath, open.ownPath], newPathOf);
      const row = place && await rowStillAt(repos, open);
      if (place && row) await follow(row, place.filePath);
    }
    if (rowsUpdated > 0) {
      logger.info('Swept chat_documents after a folder move', {
        ...opts.logFields,
        scope: params.scope,
        mountPoint: params.mountPoint,
        mountPointId: params.mountPointId ?? null,
        from: params.oldFolderPath,
        to: params.newFolderPath,
        rowsUpdated,
      });
    }
    return rowsUpdated;
  } catch (error) {
    logger.warn('Failed to sweep chat_documents after a folder move', {
      ...opts.logFields,
      scope: params.scope,
      mountPoint: params.mountPoint,
      from: params.oldFolderPath,
      to: params.newFolderPath,
      error: getErrorMessage(error),
    });
    return 0;
  }
}

/** An open document that a delete closed. */
export interface ClosedDocument extends ChatDocument {
  /** The path of the entry it was open by, linked folders followed: a rule that goes by path asks about this one too. */
  ownPath: string;
}

/**
 * The delete's counterpart of {@link sweepChatDocumentsAfterMove}: closes every
 * document that was open on the deleted file, by its own path or through a link,
 * and answers the rows it closed, so that the caller can tell their chats
 * (`closeDocumentsOfDeletedFile`, `lib/services/librarian-notifications/`). A
 * document whose file is still there, and only the link to it was deleted, is
 * open by its own path from then on. A document of another file whose path
 * differs in letter case only stays ({@link isAnotherFile}). Nothing is closed when something is at the
 * path again by now. Best-effort: the file has gone, so a failure is logged.
 *
 * In the job child a delete in a database store is only buffered, and the parent
 * may yet leave it out: nothing is closed for it here.
 */
export async function sweepChatDocumentsAfterDelete(
  params: SweepStore & { deletedPath: string; before: OpenBeforeMove },
  opts: { repos?: RepositoryContainer; logFields?: Record<string, unknown> } = {},
): Promise<ClosedDocument[]> {
  const { before, deletedPath, mountPointId } = params;
  const logFields = { ...opts.logFields, scope: params.scope, mountPointId: mountPointId ?? null, deletedPath };
  const closed: ClosedDocument[] = [];
  try {
    const repos = opts.repos ?? getRepositories();
    if (await changesAreBuffered(params, repos)) {
      logger.debug('A delete in a database store is only buffered in the job child; its open documents stay', logFields);
      return closed;
    }
    const area = await diskAreaOf(params, before.legacy, repos);
    const isBack = area
      ? await isFileAt(area, before.ownPath)
      : !!mountPointId && !!(await withStrictRepositoryFailures(() => repos.docMountFileLinks.findByMountPointAndPath(mountPointId, deletedPath)));
    if (isBack) {
      logger.debug('Something is at the path of a deleted file again; its open documents stay', logFields);
      return closed;
    }
    const sameStore = sameStoreMatcher(params, repos, before.legacy);
    const throughLinks = await openThroughLinks(area, before, 'file', sameStore, repos);
    const close = async (row: ChatDocument, ownPath: string): Promise<void> => {
      if (!row.isActive) return;
      const updated = await repos.chatDocuments.update(row.id, { isActive: false });
      if (isJobChild() || updated) closed.push({ ...row, ownPath });
    };
    const seen = new Set(throughLinks.keys());
    for (const filePath of new Set([deletedPath, before.ownPath])) {
      for (const row of await rowsRecordedAt(filePath, repos)) {
        if (seen.has(row.id) || !(await sameStore(row))) continue;
        if (await isAnotherFile(area, mountPointId, row.filePath, filePath, repos)) continue;
        seen.add(row.id);
        await close(row, row.filePath);
      }
    }
    for (const open of throughLinks.values()) {
      const gone = sameStorePath(open.leadsTo, before.ownPath)
        && !(await isAnotherFile(area, mountPointId, open.leadsTo, before.ownPath, repos));
      const own = gone ? null : await ownPathIfLinkBroke(area, open);
      const row = gone || own !== null ? await rowStillAt(repos, open) : null;
      if (row && gone) await close(row, open.ownPath);
      else if (row && own !== null) await giveRowPlace(row, { filePath: own, displayTitle: path.basename(own) }, repos);
    }
    logger.debug('Closed the documents that were open on a deleted file', { ...logFields, closed: closed.length });
  } catch (error) {
    logger.warn('Failed to close the documents that were open on a deleted file', { ...logFields, error: getErrorMessage(error) });
  }
  return closed;
}

/**
 * After a folder-backed store became a database one: gives each document that
 * was open through a link the path of its file. The database holds every file
 * once, at its own path, and has no links. `before` is what
 * {@link openDocumentsBeforeMove} answered for the whole store
 * (`folderPath: ''`) before the conversion. Best-effort; returns how many rows
 * were updated.
 */
export async function sweepChatDocumentsAfterConversion(
  params: { mountPointId: string; before: OpenBeforeMove },
  opts: { repos?: RepositoryContainer } = {},
): Promise<number> {
  let rowsUpdated = 0;
  try {
    const repos = opts.repos ?? getRepositories();
    for (const open of params.before.throughLinks) {
      const row = await rowStillAt(repos, open);
      if (!row) continue;
      if (await giveRowPlace(row, { filePath: open.leadsTo, displayTitle: path.basename(open.leadsTo) }, repos)) rowsUpdated++;
    }
    logger.debug('Gave the documents open through links their own paths after a store conversion', {
      mountPointId: params.mountPointId, rowsUpdated,
    });
  } catch (error) {
    logger.warn('Failed to update the documents open through links after a store conversion', {
      mountPointId: params.mountPointId, error: getErrorMessage(error),
    });
  }
  return rowsUpdated;
}
