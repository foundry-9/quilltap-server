import { Injectable } from '@angular/core';

import { openDocumentInChat } from '@/lib/ui/document-mode/open-in-chat';

import type { DocumentInChatDeps, DocumentInChatDoor, DocumentInChatParams } from '../../workspace/search/open-document-from-search';

/**
 * Opens a document inside a chat (`openDocumentInChat`,
 * `lib/ui/document-mode/open-in-chat.ts`): the chat's row and the Librarian's
 * announcement, the document's tab, and the word to a Salon on screen. It is
 * the search's `DocumentInChatDoor`; `app.config.ts` provides it as that.
 */
@Injectable({ providedIn: 'root' })
export class DocumentInChat implements DocumentInChatDoor {
  open(chatId: string, params: DocumentInChatParams, deps?: DocumentInChatDeps): Promise<void> {
    return openDocumentInChat(chatId, params, deps);
  }
}
