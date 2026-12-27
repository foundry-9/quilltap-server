import { ChangeDetectionStrategy, Component, computed, effect, inject, untracked } from '@angular/core';

import type { DocFocusTarget } from '@/lib/ui/document-mode/document-mode';
import { salonOwnsKeyboard } from '@/lib/ui/salon/salon-keyboard';
import { appendMessageOnce } from '@/lib/ui/salon/stream-helpers';
import type { Message } from '@/lib/ui/salon/types';

import { RealtimeService } from '../../data/realtime.service';
import { shortcut } from '../../workspace/shortcut';
import { WorkspaceTabRef } from '../../workspace/workspace-tab';
import { WorkspaceService } from '../../workspace/workspace.service';
import { SalonDialogs } from '../salon/salon-dialogs';
import { SalonSession } from '../salon/salon-session';
import { ChatDocumentPanes } from './chat-document-panes';
import { ChatDocuments } from './chat-documents';

/** The tools whose result may have changed which documents are open, or where they are kept. */
const DOCUMENT_TOOLS: ReadonlySet<string> = new Set([
  'doc_open_document',
  'doc_write_file',
  'doc_move_file',
  'doc_move_folder',
  'doc_delete_file',
  'doc_delete_blob',
  'doc_delete_folder',
]);

/**
 * Document Mode in a chat, as the Salon uses it. The Salon's view provides
 * `ChatDocuments` and mounts this once its chat is read. It ties the documents
 * to the chat, follows what a character does to them, answers their keys, and
 * draws them in their tabs.
 */
@Component({
  selector: 'qt-salon-documents',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ChatDocumentPanes],
  host: { class: 'contents' },
  template: `<qt-chat-document-panes [chatId]="session.chatId()" [roleplayTemplateId]="session.chat()?.roleplayTemplateId" />`,
})
export class SalonDocuments {
  protected readonly session = inject(SalonSession);
  private readonly docs = inject(ChatDocuments);

  constructor() {
    const { docs, session } = this;
    docs.connect({
      changing: (write) => session.data.changing(write),
      chatId: session.chatId,
      chat: session.chat,
      onLibrarianMessage: (message) => session.data.setMessages((rows) => appendMessageOnce(rows, message as Message)),
    });

    session.tools.onResult((name, success, result) => {
      if (!success) return;
      if (DOCUMENT_TOOLS.has(name)) void docs.reloadFromServer();
      else if (name === 'doc_focus' && result) docs.handleDocFocus(result as DocFocusTarget);
    });

    // A turn is over: read the open documents again, whatever the character said it did.
    const generating = computed(() => session.streams.responding() || session.streams.sending());
    let wasGenerating = false;
    effect(() => {
      const now = generating();
      if (wasGenerating && !now) untracked(() => void docs.handleLLMEditEnd());
      wasGenerating = now;
    });

    // The chat's open documents changed on the server: one was closed because its
    // file was deleted somewhere else (another chat, the Library, the page of a
    // scenario or an item), or follows a file that was moved. The chat's mode does
    // not change while other documents stay open, and not every delete posts a
    // Librarian note, so the rows themselves say so (#1151, #1153). This page's
    // own opens and closes come back here too, and read what it already shows.
    inject(RealtimeService).onTopic('chatDocuments', () => void docs.reloadFromServer(), () => session.chatId());

    this.answerKeys();
  }

  private answerKeys(): void {
    const { docs } = this;
    const dialogs = inject(SalonDialogs);
    const workspace = inject(WorkspaceService);
    const tab = inject(WorkspaceTabRef);
    const enabled = () => salonOwnsKeyboard(workspace.state(), tab.id);

    shortcut(
      'salon.toggle-document',
      () => {
        if (docs.documentMode() !== 'normal') void docs.closeDocument();
        else if (docs.documentActive()) docs.toggleFocusMode();
        else void dialogs.open('document-picker');
      },
      { enabled },
    );
    shortcut(
      'salon.toggle-focus',
      () => {
        if (docs.documentMode() === 'normal' || !docs.documentActive()) return false;
        docs.toggleFocusMode();
        return undefined;
      },
      { enabled },
    );
    shortcut(
      'salon.exit-focus',
      () => {
        if (docs.documentMode() !== 'focus') return false;
        docs.toggleFocusMode();
        return undefined;
      },
      { enabled },
    );
  }
}
