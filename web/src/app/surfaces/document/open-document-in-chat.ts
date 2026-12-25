import { Injectable, inject } from '@angular/core';

import { openDocumentInChat } from '@/lib/ui/document-mode/open-in-chat';
import { documentPaneFor, findTabByIdentity } from '@/lib/workspace/child-tabs';

import type { DocumentInChatDeps, DocumentInChatDoor, DocumentInChatParams } from '../../workspace/search/open-document-from-search';
import { WorkspaceService } from '../../workspace/workspace.service';
import type { ChatDocumentOpener } from '../qtap-links/doors';

/**
 * Opens a document inside a chat (`openDocumentInChat`,
 * `lib/ui/document-mode/open-in-chat.ts`): the chat's row and the Librarian's
 * announcement, the document's tab, and the word to a Salon on screen. It is
 * the search's `DocumentInChatDoor` and the `qtap://` links'
 * `ChatDocumentOpener`; `app.config.ts` provides it as both.
 *
 * The tab goes where the chat puts the documents opened from its own picker
 * (`ChatDocumentPanes`): under the chat's tab, in the pane opposite.
 */
@Injectable({ providedIn: 'root' })
export class DocumentInChat implements DocumentInChatDoor, ChatDocumentOpener {
  private readonly workspace = inject(WorkspaceService);

  open(chatId: string, params: DocumentInChatParams, deps: DocumentInChatDeps = {}): Promise<void> {
    return openDocumentInChat(chatId, params, {
      openTab: (kind, payload, options) => {
        // Asked once the server has answered: the chat may have moved, or closed, meanwhile.
        const state = this.workspace.state();
        const chatTab = deps.parentTabId ?? findTabByIdentity(state.tabs, 'salon', { chatId });
        return this.workspace.openTab(
          kind,
          payload,
          chatTab && state.tabs[chatTab] ? { ...options, parentTabId: chatTab, pane: documentPaneFor(state, chatTab) } : options,
        );
      },
    });
  }
}
