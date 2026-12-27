/**
 * Deleting a file that is a record of its own (a scenario, a system prompt, an
 * item) from the page that edits it.
 *
 * The file can be open in Document Mode like any other, and nothing is left at its
 * path to read, so its documents are closed with it (#1151). The Librarian posts no
 * note: a domain may not reach it (`lib/services`), and what was deleted is the
 * record, not a document. A delete of a file as a file asks `beforeDocumentDelete`
 * (`lib/services/librarian-notifications/deleted-open-documents.ts`) instead.
 *
 * @module lib/documents/core/delete-closing
 */

import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { getRepositories } from '@/lib/repositories/factory';
import { STANDALONE_CHAT_ID } from '@/lib/chat-documents/constants';
import { changeOpenDocuments, refreshDocumentMode } from '@/lib/chat-documents/document-mode';
import { openDocumentsBeforeMove, sweepChatDocumentsAfterDelete } from './move';

/**
 * Run a delete, and close the documents that were open on the file once it has
 * gone. `remove` answers whether it deleted anything; when it did not, or throws,
 * nothing is closed. Closing never fails the delete.
 */
export async function deleteClosingDocuments(
  { mountPointId, relativePath }: { mountPointId: string; relativePath: string },
  remove: () => Promise<boolean>,
): Promise<boolean> {
  const at = { scope: 'document_store', mountPoint: mountPointId, mountPointId };
  const before = await openDocumentsBeforeMove({ ...at, filePath: relativePath });
  if (!(await remove())) return false;
  const closed = await changeOpenDocuments(async () => {
    const rows = await sweepChatDocumentsAfterDelete({ ...at, deletedPath: relativePath, before });
    for (const chatId of new Set(rows.map((row) => row.chatId))) {
      if (chatId === STANDALONE_CHAT_ID) continue;
      try {
        await refreshDocumentMode(getRepositories(), chatId);
      } catch (error) {
        logger.warn('Could not settle a chat that had a deleted record open', { chatId, mountPointId, relativePath, error: getErrorMessage(error) });
      }
    }
    return rows;
  });
  if (closed.length > 0) logger.debug('Closed the documents open on a deleted record', { mountPointId, relativePath, closed: closed.length });
  return true;
}
