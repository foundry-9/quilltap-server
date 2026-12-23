import { Injectable, inject } from '@angular/core';

import { errorSentence } from '@/lib/api/contract/errors';
import type { ChatMemoryCountResponse } from '@/lib/api/contract/responses/memories';
import { notifyQueueChange } from '@/lib/background-jobs/queue-status';
import { triggerUrlDownload } from '@/lib/download-utils';
import { ApiFetchError, apiFetch } from '@/lib/query/fetcher';

import { ChatActions } from '../../ui/chat-actions';
import { DialogService } from '../../ui/dialog.service';
import { ToastService } from '../../ui/toast.service';
import { SalonSession } from '../salon/salon-session';

/** The words after a failure's colon: the server's own, else the status it gave. */
function reasonOf(err: ApiFetchError): string {
  return errorSentence(err.info) ?? String(err.status);
}

/**
 * What the drawer's Organize and Edit Content sections do to the chat as a
 * whole: its exports, its running summary, and the memories taken from it. The
 * ports of `useSummaryActions`, `useMemoryActions` and the sidebar's exports.
 * The Salon's view provides it; the drawer (L4) draws the buttons. The dialogs
 * beside them are opened by name (`SalonDialogs`), and the scene is closed by
 * `SceneCloses.closeThroughLast`.
 */
@Injectable()
export class ChatUpkeep {
  private readonly session = inject(SalonSession);
  private readonly dialogs = inject(DialogService);
  private readonly toasts = inject(ToastService);
  private readonly chatActions = inject(ChatActions);

  // The server names each file for the chat; these names are for a browser that is not told.
  exportChat(): void {
    void triggerUrlDownload(`/api/v1/chats/${this.session.chatId()}?action=export`, 'chat_export.jsonl');
  }

  exportMarkdown(): void {
    void triggerUrlDownload(`/api/v1/chats/${this.session.chatId()}?action=export-markdown`, 'chat_transcript.md');
  }

  async rebuildSummary(): Promise<void> {
    const confirmed = await this.dialogs.confirm({
      body: 'Discard this chat’s running summary and rebuild it from the beginning? The summary will be empty until the next few folds refill it.',
      confirmLabel: 'Rebuild summary',
      tone: 'danger',
    });
    if (!confirmed) return;
    try {
      await apiFetch(`/api/v1/chats/${this.session.chatId()}?action=rebuild-summary`, { method: 'POST' });
      this.toasts.success('Summary cleared — the Librarian is rebuilding it.');
      notifyQueueChange();
    } catch (err) {
      this.toasts.error(
        err instanceof ApiFetchError ? `Failed to rebuild the summary: ${reasonOf(err)}` : 'Failed to rebuild the summary',
      );
    }
  }

  /** The same wipe and rebuild as the chat list's. */
  async reextractMemories(): Promise<void> {
    await this.chatActions.reextractMemories(this.session.chatId());
  }

  async deleteMemories(): Promise<void> {
    const url = `/api/v1/memories?chatId=${this.session.chatId()}`;
    const known = this.session.data.chatMemoryCount;
    // Counted afresh: a number a dropped socket left behind must neither be quoted nor refuse the act.
    try {
      known.set((await apiFetch<ChatMemoryCountResponse>(url, { cache: 'no-store' })).memoryCount || 0);
    } catch {
      // The number on screen will do.
    }
    const count = known();
    if (count === 0) {
      this.toasts.error('This chat has no memories to delete');
      return;
    }
    const confirmed = await this.dialogs.confirm({
      body: `Delete the memories extracted from this chat (${count} on record)? Hand-written entries, archived entries and consolidated digests stay on the shelf. This action cannot be undone.`,
      confirmLabel: 'Delete memories',
      tone: 'danger',
    });
    if (!confirmed) return;
    try {
      const { deletedCount, sparedCount } = await apiFetch<{ deletedCount: number; sparedCount?: number }>(url, { method: 'DELETE' });
      const spared = sparedCount ?? 0;
      known.set(spared);
      this.toasts.success(
        spared > 0
          ? `Deleted ${deletedCount} memories; kept ${spared} hand-written, archived or digest entries`
          : `Deleted ${deletedCount} memories`,
      );
    } catch (err) {
      this.toasts.error(err instanceof ApiFetchError ? `Failed to delete memories: ${reasonOf(err)}` : 'Failed to delete memories');
    }
  }
}
