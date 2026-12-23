import { Injectable, inject } from '@angular/core';

import { notifyQueueChange } from '@/lib/background-jobs/queue-status';
import { getErrorMessage } from '@/lib/error-utils';
import { ApiFetchError, apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { DELETE_CHAT_CONFIRMATION, REEXTRACT_MEMORIES_CONFIRMATION, reextractQueuedMessage } from '@/lib/ui/chat-card';

import { DialogService } from './dialog.service';
import { ToastService } from './toast.service';

/**
 * The two confirmed writes a chat's card offers, wherever the card is (the
 * Salon list, a character's conversations, a project's chats) and in the
 * Salon's own sidebar: the ports of `confirmAndDeleteChat` and
 * `confirmAndReextractChatMemories` (`lib/chat-utils.ts`). Each asks, does it,
 * says how it went, and answers whether it was done; the caller refreshes what
 * it shows.
 */
@Injectable({ providedIn: 'root' })
export class ChatActions {
  private readonly dialogs = inject(DialogService);
  private readonly toasts = inject(ToastService);

  /** Confirm, then delete the chat for good. Resolves whether it is gone. */
  async deleteChat(chatId: string): Promise<boolean> {
    const confirmed = await this.dialogs.confirm({
      body: DELETE_CHAT_CONFIRMATION,
      confirmLabel: 'Delete chat',
      tone: 'danger',
    });
    if (!confirmed) return false;
    try {
      await apiFetch(`/api/v1/chats/${chatId}`, { method: 'DELETE' });
      return true;
    } catch (err) {
      // A refusal is worded the same whatever the server says, as in React.
      this.toasts.error(
        err instanceof ApiFetchError ? 'Failed to delete chat' : getErrorMessage(err, 'Failed to delete chat'),
      );
      return false;
    }
  }

  /**
   * Confirm, then ask the server to wipe and rebuild the chat's extracted
   * memories. The server refuses before touching anything when it cannot
   * (#242), so a refusal leaves every memory where it was. Resolves whether
   * the rebuild was queued.
   */
  async reextractMemories(chatId: string): Promise<boolean> {
    const confirmed = await this.dialogs.confirm({
      body: REEXTRACT_MEMORIES_CONFIRMATION,
      confirmLabel: 'Rebuild memories',
      tone: 'danger',
    });
    if (!confirmed) return false;
    try {
      const data = await apiFetch<{ turnCount: number }>(`/api/v1/chats/${chatId}?action=reextract-memories`, {
        method: 'POST',
      });
      this.toasts.success(reextractQueuedMessage(data.turnCount));
      notifyQueueChange();
      return true;
    } catch (err) {
      this.toasts.error(apiErrorMessage(err, 'Failed to re-extract memories'));
      return false;
    }
  }
}
