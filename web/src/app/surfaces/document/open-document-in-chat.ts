import { Injectable, inject } from '@angular/core';

import { openDocumentInChat } from '@/lib/ui/document-mode/open-in-chat';

import type { DocumentInChatDeps, DocumentInChatDoor, DocumentInChatParams } from '../../workspace/search/open-document-from-search';
import { WorkspaceService } from '../../workspace/workspace.service';
import type { ChatDocumentOpener } from '../qtap-links/doors';

/**
 * Opens a document inside a chat (`openDocumentInChat`,
 * `lib/ui/document-mode/open-in-chat.ts`): the chat's row and the Librarian's
 * announcement, the document's tab, and the word to a Salon on screen. It is
 * the search's `DocumentInChatDoor` and the `qtap://` links'
 * `ChatDocumentOpener`; `app.config.ts` provides it as both.
 */
@Injectable({ providedIn: 'root' })
export class DocumentInChat implements DocumentInChatDoor, ChatDocumentOpener {
  private readonly workspace = inject(WorkspaceService);

  open(
    chatId: string,
    params: DocumentInChatParams,
    deps: DocumentInChatDeps = { openTab: (kind, payload, options) => this.workspace.openTab(kind, payload, options) },
  ): Promise<void> {
    return openDocumentInChat(chatId, params, deps);
  }
}
