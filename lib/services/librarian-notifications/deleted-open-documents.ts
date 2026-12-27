/**
 * What becomes of the documents that are open on a file somebody deletes.
 *
 * Nothing is left at their path to read, so they are closed, whichever chat or
 * path they were open by, and the Librarian tells each chat that had one open
 * (#1151). The chat the delete was made from has its own announcement, posted by
 * the caller.
 *
 * @module lib/services/librarian-notifications/deleted-open-documents
 */

import path from 'path';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { getRepositories, type RepositoryContainer } from '@/lib/repositories/factory';
import { STANDALONE_CHAT_ID } from '@/lib/chat-documents/constants';
import { changeOpenDocuments, refreshDocumentMode } from '@/lib/chat-documents/document-mode';
import { isUnderDisguisesFolder } from '@/lib/disguises/folders';
import { newSweepLookups, openDocumentsBeforeMove, sweepChatDocumentsAfterDelete, type ClosedDocument, type SweepLookups } from '@/lib/documents/core';
import type { WatchRemoval } from '@/lib/files/delete-stored-file';
import { documentHiddenFromCharacters, postLibrarianDeleteAnnouncement, type LibrarianActorOrigin } from './writer';

/**
 * Close every document open on a file that has just been deleted, and tell the
 * other chats that had it open. `sweep.before` is what `openDocumentsBeforeMove`
 * answered before the delete, and `hiddenFromCharacters` was asked then too: a
 * file closed to characters is closed without a word. So is a document that was
 * open by a path under `Disguises/`, whatever path the delete named: the note
 * says the path it was open by, and characters may not know of that one. Never
 * throws: the file has gone already, and one chat that cannot be told does not
 * keep the next from it.
 */
export async function closeDocumentsOfDeletedFile(
  sweep: Parameters<typeof sweepChatDocumentsAfterDelete>[0],
  { repos = getRepositories(), actingChatId, origin, hiddenFromCharacters }: {
    repos?: RepositoryContainer;
    /** The chat the delete was made from, which the caller tells itself. */
    actingChatId?: string;
    origin: LibrarianActorOrigin;
    hiddenFromCharacters?: boolean;
  },
): Promise<void> {
  // The rows and each chat's mode as one change; the notes after it, which are not part of it.
  const unsettled = new Set<string>();
  const closed = await changeOpenDocuments(async () => {
    const rows = await sweepChatDocumentsAfterDelete(sweep, { repos, logFields: { actingChatId } });
    for (const chatId of new Set(rows.map((row) => row.chatId))) {
      if (chatId === STANDALONE_CHAT_ID) continue;
      try {
        await refreshDocumentMode(repos, chatId);
      } catch (error) {
        unsettled.add(chatId);
        logger.warn('Could not settle a chat that had a deleted document open', { chatId, error: getErrorMessage(error) });
      }
    }
    return rows;
  });
  const isHidden = (row: ClosedDocument) =>
    !!hiddenFromCharacters || isUnderDisguisesFolder(row.filePath) || isUnderDisguisesFolder(row.ownPath);
  // One note for each chat, about a document it may be told of when it had one open.
  const told = [...closed].sort((a, b) => Number(isHidden(b)) - Number(isHidden(a)));
  const oneInChat = new Map(told.map((row) => [row.chatId, row] as const));
  for (const [chatId, row] of oneInChat) {
    if (chatId === STANDALONE_CHAT_ID || chatId === actingChatId || unsettled.has(chatId)) continue;
    try {
      await postLibrarianDeleteAnnouncement({
        chatId,
        displayTitle: row.displayTitle || path.basename(row.filePath),
        filePath: row.filePath,
        scope: row.scope,
        mountPoint: row.mountPoint,
        origin,
        hiddenFromCharacters: isHidden(row),
      });
      logger.debug('Closed a deleted document in another chat', { chatId, chatDocumentId: row.id, told: !isHidden(row) });
    } catch (error) {
      logger.warn('Could not tell a chat that had a deleted document open', { chatId, error: getErrorMessage(error) });
    }
  }
}

/** A file about to be deleted, by the scope and store it is addressed through and its path as resolved. */
interface FileToDelete {
  scope: string;
  mountPoint: string | null | undefined;
  mountPointId?: string | null;
  relativePath: string;
}

/**
 * Ask, while a file is still there, what has to be known once it is deleted:
 * whether it is closed to characters, and where it is open. Call
 * `closeDocuments` when the delete has been made, and never for one that was
 * refused. The caller tells its own chat (`actingChatId`).
 */
export async function beforeDocumentDelete(
  { relativePath, ...openAt }: FileToDelete,
  { repos = getRepositories(), actingChatId, origin, shared }: {
    repos?: RepositoryContainer;
    actingChatId?: string;
    /** Asked once the file has gone. */
    origin: () => Promise<LibrarianActorOrigin>;
    /** Shared by the deletes of one folder's files, so that nothing is looked up again for each. */
    shared?: SweepLookups;
  },
): Promise<{ hiddenFromCharacters: boolean; closeDocuments: () => Promise<void> }> {
  const hiddenFromCharacters = await documentHiddenFromCharacters(openAt.mountPointId, relativePath);
  const before = await openDocumentsBeforeMove({ ...openAt, filePath: relativePath }, { repos, chatId: actingChatId, shared });
  return {
    hiddenFromCharacters,
    closeDocuments: async () => closeDocumentsOfDeletedFile(
      { ...openAt, deletedPath: relativePath, before },
      { repos, actingChatId, origin: await origin(), hiddenFromCharacters },
    ),
  };
}

/**
 * The `watchRemoval` of a delete the operator makes outside a chat (the Library,
 * an album, the CLI): the documents open on each file that goes are closed, and
 * the chats that had one open are told. Make one for each request.
 */
export function closingOpenDocuments(repos: RepositoryContainer = getRepositories()): WatchRemoval {
  const shared = newSweepLookups();
  return async ({ mountPointId, relativePath }) => (await beforeDocumentDelete(
    { scope: 'document_store', mountPoint: mountPointId, mountPointId, relativePath },
    { repos, shared, origin: async () => ({ kind: 'by-user' }) },
  )).closeDocuments;
}
