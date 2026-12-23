import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import type { SearchReplaceResult } from '@/lib/search-replace/types';

import { SalonDialogRef } from '../salon/salon-dialogs';
import { SalonSession } from '../salon/salon-session';
import { SearchReplaceModal } from './search-replace-modal';

/** Search & Replace, as the Salon opens it: in this chat, unless Back is taken to another scope. */
@Component({
  selector: 'qt-chat-search-replace',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SearchReplaceModal],
  host: { class: 'contents' },
  template: `
    <qt-search-replace-modal
      [scope]="{ type: 'chat', chatId: session.chatId() }"
      [currentChatId]="session.chatId()"
      [chatTitle]="session.chat()?.title"
      (finished)="afterwards($event)"
      (closed)="dialog.close()"
    />
  `,
})
export class ChatSearchReplace {
  protected readonly dialog = inject(SalonDialogRef);
  protected readonly session = inject(SalonSession);

  /** The lines were rewritten, or may have been: a replace that failed can have failed part way. */
  protected afterwards(result: SearchReplaceResult | null): void {
    if (!result || result.messagesUpdated > 0) void this.session.data.fetchChat();
  }
}
