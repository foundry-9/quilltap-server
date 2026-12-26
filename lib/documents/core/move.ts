/**
 * Renaming or moving a document within its store, the rename-target math,
 * and the one `chat_documents` sweep that keeps open documents pointing at
 * the new path.
 *
 * @module lib/documents/core/move
 */

import path from 'path';
import { logger } from '@/lib/logger';
import { moveResolvedFile, type ResolvedPath } from '@/lib/doc-edit';
import { moveDatabaseFile, DatabaseStoreError } from '@/lib/mount-index/database-store';
import { getRepositories, type RepositoryContainer } from '@/lib/repositories/factory';
import { getErrorMessage } from '@/lib/error-utils';
import { isJobChild } from '@/lib/process/runtime';
import type { ChatDocument } from '@/lib/schemas/chat-document.types';
import { resolveProjectStore } from '@/lib/mount-index/reach';
import type { DocMountFileLinkWithContent, DocMountPoint } from '@/lib/schemas/mount-index.types';
import { matchStoreRef } from '@/lib/mount-index/store-ref';
import { isInsideStoreFolder, sameStorePath } from '@/lib/mount-index/store-path-fold';
import { publishMountChange } from '@/lib/mount-index/realtime';
import { foldDiskPath, isAnotherFileOnDisk } from '@/lib/mount-index/same-disk-file';
import { findIndexedEntry, findUploadApartFromDisk, indexedEntryPathAt } from '@/lib/mount-index/indexed-place';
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
 * store's own folder is away, and the INVALID_PATH of a destination below an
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
  const store = from.mountPointId && from.mountType !== 'database'
    ? await getRepositories().docMountPoints.findById(from.mountPointId) : null;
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
      if (error instanceof DatabaseStoreError && error.code === 'CONFLICT') {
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
  // file has its entry under its own path (#1135).
  const link = store ? await findIndexedEntry(store, from.relativePath) : null;
  let movedAsLink = false;
  try {
    // The disk may have the new spelling already, and only the index not.
    if (from.entryPath !== undefined || target.absolutePath !== from.absolutePath) {
      const outcome = await moveResolvedFile(from, target);
      movedAsLink = from.entryPath !== undefined && outcome !== 'copied';
    }
  } catch (error) {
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
    await updateLinkLocation({
      linkId: link.id,
      sourceMountPointId: from.mountPointId,
      sourceRelativePath: link.relativePath,
      destMountPointId: to.mountPointId ?? from.mountPointId,
      destRelativePath: to.relativePath,
    });
  }
  logger.debug('renameDocument: moved file', {
    from: from.relativePath,
    to: to.relativePath,
    linkMoved: !!link,
    movedAsLink,
  });
  if (!movedAsLink) await afterDocumentWrite(target);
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

/**
 * Decide, row by row, whether a `chat_documents` row addresses the store a
 * move happened in. With the store's id in hand, a row's own address is
 * resolved to a store id and compared: a `document_store` row by the store
 * reference it holds (the store's id, or in an older row its name —
 * `matchStoreRef`), a `project` row through its chat's project's official
 * store — so a `project` row from another project's chat is not swept just
 * because it too says `project` — and a `general` row through the Quilltap
 * General store, which that scope means (#402). Every row matches literally
 * when the caller has no store id. Lookups are cached for one sweep.
 */
function sameStoreMatcher(store: SweepStore, repos: RepositoryContainer) {
  const callerMount = store.mountPoint ?? null;
  const byChat = new Map<string, Promise<string | null>>();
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
          { requireEnabled: false, context: 'chat-documents-sweep' },
          repos,
        );
        return projectStore.store?.id ?? null;
      })();
      byChat.set(chatId, pending);
    }
    return pending;
  };

  return async (row: ChatDocument): Promise<boolean> => {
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
  if (isJobChild() && mountPointId && (await repos.docMountPoints.findById(mountPointId))?.mountType === 'database') {
    logger.debug('Open documents follow a buffered move in this job only; the parent re-points them', { mountPointId });
    return async (row, patch) => {
      await repos.chatDocuments.followMove(row.id, patch, { mountPointId, filePath: row.filePath });
      return true;
    };
  }
  return async (row, patch) => {
    const updated = await repos.chatDocuments.update(row.id, patch);
    return isJobChild() || !!updated;
  };
}

/** An open document whose path runs through a linked folder, and where its file really is. */
interface OpenThroughLink {
  id: string;
  filePath: string;
  ownPath: string;
}

/** What a move has to know of the open documents before it changes the disk ({@link openDocumentsBeforeMove}). */
export interface OpenBeforeMove {
  /** The moved file's or folder's own path: the path named, or where a linked folder along it leads. */
  ownPath: string;
  throughLinks: OpenThroughLink[];
}

/**
 * Every `chat_documents` row. The job child buffers its writes, and only the
 * reads of one chat, one path or one folder answer with them, so there the rows
 * are read again chat by chat. A chat whose first document this job opened has
 * no row in the database yet: the caller names it.
 */
async function everyChatDocument(repos: RepositoryContainer, chatId?: string): Promise<ChatDocument[]> {
  const rows = await repos.chatDocuments.findAll();
  if (!isJobChild()) return rows;
  const chatIds = new Set([...rows.map((row) => row.chatId), ...(chatId ? [chatId] : [])]);
  const byChat = await Promise.all([...chatIds].map((id) => repos.chatDocuments.findByChatId(id)));
  return byChat.flat();
}

/** Where the file of an open document really is, or null when its path cannot be followed. */
async function ownPathOfRow(
  mountPoint: DocMountPoint,
  row: Pick<ChatDocument, 'id' | 'filePath'>,
): Promise<string | null> {
  try {
    return await indexedEntryPathAt(mountPoint, row.filePath);
  } catch (error) {
    logger.debug('The path of an open document cannot be followed on disk', {
      mountPointId: mountPoint.id, chatDocumentId: row.id, filePath: row.filePath, error: getErrorMessage(error),
    });
    return null;
  }
}

/**
 * Where the open documents of a folder-backed store really are, asked before a
 * file or a folder in it is moved and handed to the sweep after it. A document
 * can be open by a path through a linked folder, which says nothing of the file
 * it leads to, and once a folder has moved a link to it leads nowhere (#1141).
 *
 * `filePath` is for the move of a file: only a path that ends in the file's own
 * name can lead to it through a linked folder, so no other is looked up.
 * `folderPath` is for the move of a folder. Nothing is looked up in a database
 * store, which has no links. Best-effort, as the sweeps are: a failure is
 * logged, and the move goes on. A document whose path cannot be followed (its
 * links go round in a circle) is left out, and the others are still found.
 */
export async function openDocumentsBeforeMove(
  params: SweepStore & ({ filePath: string } | { folderPath: string }),
  opts: { repos?: RepositoryContainer; chatId?: string } = {},
): Promise<OpenBeforeMove> {
  const moved = 'filePath' in params ? params.filePath : params.folderPath;
  const fileName = 'filePath' in params ? foldDiskPath(path.posix.basename(moved)) : null;
  const throughLinks: OpenThroughLink[] = [];
  let ownPath = moved;
  try {
    const repos = opts.repos ?? getRepositories();
    const mountPoint = params.mountPointId ? await repos.docMountPoints.findById(params.mountPointId) : null;
    if (!mountPoint || mountPoint.mountType === 'database') return { ownPath, throughLinks };
    ownPath = await indexedEntryPathAt(mountPoint, moved);
    const sameStore = sameStoreMatcher(params, repos);
    for (const row of await everyChatDocument(repos, opts.chatId)) {
      if (!row.filePath.includes('/')) continue;
      if (fileName !== null && foldDiskPath(path.posix.basename(row.filePath)) !== fileName) continue;
      if (!(await sameStore(row))) continue;
      const own = await ownPathOfRow(mountPoint, row);
      if (own !== null && !sameStorePath(own, row.filePath)) throughLinks.push({ id: row.id, filePath: row.filePath, ownPath: own });
    }
    logger.debug('Looked up where the open documents are before a move', {
      mountPointId: mountPoint.id, moved, ownPath, throughLinks: throughLinks.length,
    });
  } catch (error) {
    logger.warn('Could not look up the documents open through a linked folder before a move', {
      mountPointId: params.mountPointId, moved, error: getErrorMessage(error),
    });
  }
  return { ownPath, throughLinks };
}

/** A row as it is now, or null when it has gone or has another path than it had before the move. */
async function rowStillAt(repos: RepositoryContainer, { id, filePath }: OpenThroughLink): Promise<ChatDocument | null> {
  return (await repos.chatDocuments.findByFilePath(filePath)).find((row) => row.id === id) ?? null;
}

/**
 * Keep every `chat_documents` row still pointing at the old path (any chat's,
 * or the standalone sentinel's) in step with a move, so an open document and
 * the recent-documents list follow it instead of 404ing on the next read.
 * Rows are matched by the store they reach, not the words they were recorded
 * with, so a file opened as `project` in one chat and by store name in another
 * follows a move made through either; so does one opened by its own path when
 * the move named it through a linked folder, or through any linked folder when
 * the move named another path (#1141). They all get `newFilePath`, whichever
 * path they had. Best-effort: the move already landed (or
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
    const sameStore = sameStoreMatcher(params, repos);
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
    const seen = new Set<string>();
    let rowsUpdated = 0;
    const follow = async (row: ChatDocument): Promise<void> => {
      if (seen.has(row.id)) return;
      seen.add(row.id);
      const updated = await moveRow(row, {
        filePath: params.newFilePath,
        displayTitle: newDisplayTitle,
        ...newAddress,
      });
      if (updated) rowsUpdated++;
    };
    for (const oldFilePath of new Set([params.oldFilePath, before.ownPath])) {
      for (const row of await repos.chatDocuments.findByFilePath(oldFilePath)) {
        if (await sameStore(row)) await follow(row);
      }
    }
    for (const open of before.throughLinks) {
      if (!sameStorePath(open.ownPath, before.ownPath)) continue;
      const row = await rowStillAt(repos, open);
      if (row) await follow(row);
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
 * A folder-backed store's caller passes `before`, which only
 * {@link openDocumentsBeforeMove} could answer before the move. A row under the
 * folder by its own path, or through a linked folder, then moves the same way.
 * A row whose file is elsewhere but whose link went through the moved folder,
 * and leads there no more, gets the file's own path.
 */
export async function sweepChatDocumentsAfterFolderMove(
  params: SweepStore & { oldFolderPath: string; newFolderPath: string; before?: OpenBeforeMove },
  opts: { repos?: RepositoryContainer; logFields?: Record<string, unknown> } = {},
): Promise<number> {
  try {
    const repos = opts.repos ?? getRepositories();
    const sameStore = sameStoreMatcher(params, repos);
    const moveRow = await rowMover(params, repos);
    const withSlash = (folder: string) => (folder.endsWith('/') ? folder : `${folder}/`);
    const newPrefix = withSlash(params.newFolderPath);
    const ownFolder = params.before?.ownPath ?? params.oldFolderPath;
    const seen = new Set<string>();
    let rowsUpdated = 0;
    const follow = async (row: ChatDocument, newFilePath: string): Promise<void> => {
      seen.add(row.id);
      const updated = await moveRow(row, {
        filePath: newFilePath,
        displayTitle: path.basename(newFilePath),
      });
      if (updated) rowsUpdated++;
    };
    for (const oldFolder of new Set([params.oldFolderPath, ownFolder])) {
      for (const row of await repos.chatDocuments.findUnderFolder(oldFolder)) {
        if (seen.has(row.id) || !(await sameStore(row))) continue;
        await follow(row, newPrefix + row.filePath.slice(withSlash(oldFolder).length));
      }
    }
    const throughLinks = params.before?.throughLinks ?? [];
    const mountPoint = throughLinks.length > 0 && params.mountPointId
      ? await repos.docMountPoints.findById(params.mountPointId)
      : null;
    for (const open of throughLinks) {
      const row = seen.has(open.id) ? null : await rowStillAt(repos, open);
      if (!row) continue;
      if (isInsideStoreFolder(open.ownPath, ownFolder)) {
        await follow(row, newPrefix + open.ownPath.slice(withSlash(ownFolder).length));
        continue;
      }
      if (!mountPoint) continue;
      const leadsTo = await ownPathOfRow(mountPoint, row);
      if (leadsTo === null || !sameStorePath(leadsTo, open.ownPath)) {
        logger.debug('A document was open through a link that led through the moved folder; it is open by its own path now', {
          mountPointId: mountPoint.id, chatDocumentId: row.id, from: open.filePath, to: open.ownPath,
        });
        await follow(row, open.ownPath);
      }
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
