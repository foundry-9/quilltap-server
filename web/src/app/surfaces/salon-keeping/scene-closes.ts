import { Injectable, computed, inject } from '@angular/core';
import { QueryClient, injectQuery } from '@tanstack/angular-query';

import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { renderItemMessageIds, renderItemNotices } from '@/lib/ui/salon/announcement-render-items';
import { closeDividersByMessage, isClosableAfter, type SceneCloseView } from '@/lib/ui/salon/scene-closes';
import { isProvisionalMessage } from '@/lib/ui/salon/transcript-reconcile';
import type { Message } from '@/lib/ui/salon/types';

import { DialogService } from '../../ui/dialog.service';
import { ToastService } from '../../ui/toast.service';
import { SalonDialogs } from '../salon/salon-dialogs';
import { SalonSession } from '../salon/salon-session';

const NO_CLOSES: SceneCloseView[] = [];

/** Re-reads every chat's closes and every history: a close, a dismissal and a removal each touch both. */
export function injectRefreshCloses(): () => void {
  const queryClient = inject(QueryClient);
  return () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.chats.sceneClosesAll });
    void queryClient.invalidateQueries({ queryKey: queryKeys.histories.all });
  };
}

/**
 * A chat's closed scenes, and the acts on them: the ports of `useSceneCloses`
 * (`lib/hooks/use-scene-closes.ts`), of the Salon's scene-close context, and
 * of what `SalonView` does with them. The Salon's view provides it; the
 * dividers, each line's buttons and the drawer (L4) share it.
 */
@Injectable()
export class SceneCloses {
  private readonly session = inject(SalonSession);
  private readonly dialogs = inject(DialogService);
  private readonly salonDialogs = inject(SalonDialogs);
  private readonly toasts = inject(ToastService);
  private readonly refresh = injectRefreshCloses();

  /** A Salon chat and an autonomous room keep a history; a help or console chat does not. */
  readonly offered = computed(() => {
    const chat = this.session.chat();
    return !!chat && (!chat.chatType || chat.chatType === 'salon' || chat.chatType === 'autonomous');
  });

  private readonly query = injectQuery(() => {
    const chatId = this.session.chatId();
    return {
      queryKey: queryKeys.chats.sceneCloses(chatId),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiFetch<{ closes: SceneCloseView[] }>(`/api/v1/chats/${chatId}?action=scene-closes`, { signal }),
      enabled: chatId !== '' && this.offered(),
      select: (data: { closes: SceneCloseView[] }) => data.closes,
    };
  });
  readonly closes = computed(() => (this.offered() ? (this.query.data() ?? NO_CLOSES) : NO_CLOSES));

  /** Names by character, for a close's witnesses. */
  readonly characterNames = computed<ReadonlyMap<string, string>>(
    () =>
      new Map(
        this.session
          .participantData()
          .flatMap(({ character }) => (character?.id && character.name ? [[character.id, character.name] as const] : [])),
      ),
  );

  /** The closes to draw, by the line each follows. */
  private readonly byMessage = computed(() => closeDividersByMessage(this.closes(), this.session.renderMessages()));

  /**
   * The closes drawn after a line, or before it: on the Call Board a close
   * that ended on a notice stands above the line the notice is beside.
   */
  dividers(message: Message, place: 'before' | 'after'): readonly SceneCloseView[] {
    const byMessage = this.byMessage();
    if (byMessage.size === 0) return NO_CLOSES;
    if (place === 'after') return byMessage.get(message.id) ?? NO_CLOSES;
    const item = this.session.renderItems().find((one) => renderItemMessageIds(one, { ownOnly: true }).includes(message.id));
    return item?.kind === 'message' ? renderItemNotices(item).flatMap((notice) => byMessage.get(notice.message.id) ?? []) : NO_CLOSES;
  }

  /** Whether the scene may be closed through a line: it comes after the last close, and is not a tool's result. */
  isClosable(message: Message): boolean {
    return this.offered() && message.role !== 'TOOL' && isClosableAfter(this.closes(), message);
  }

  closeThrough(messageId: string): void {
    void this.salonDialogs.open('scene-close', { throughMessageId: messageId });
  }

  /** Close the scene through the newest line, as the drawer's "Close the scene" does (L4). */
  closeThroughLast(): void {
    const last = this.session
      .messages()
      .filter((message) => message.role !== 'TOOL' && !isProvisionalMessage(message))
      .at(-1);
    if (last) this.closeThrough(last.id);
    else this.toasts.error('There is nothing in this chat to close yet.');
  }

  async dismissBefore(messageId: string): Promise<void> {
    const confirmed = await this.dialogs.confirm({
      body: 'Dismiss everything before this message? Nothing in it will be filed to any history or closed scene, and the daily sweeps will pass over it.',
      confirmLabel: 'Dismiss earlier messages',
      tone: 'danger',
    });
    if (!confirmed) return;
    try {
      await apiFetch(`/api/v1/chats/${this.session.chatId()}?action=scene-close-dismiss-before`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ beforeMessageId: messageId }),
      });
      this.toasts.success('Everything before that message is dismissed.');
    } catch (err) {
      this.toasts.error(apiErrorMessage(err, 'The messages could not be dismissed'));
    } finally {
      this.refresh();
    }
  }

  /** Ask, then strike a close from the ledger. Resolves whether it is gone. */
  async remove(close: SceneCloseView, onSending: () => void): Promise<boolean> {
    const memories =
      close.kind === 'filed'
        ? ' The memories it gave its witnesses are retired; anything it filed to a history stays.'
        : '';
    const confirmed = await this.dialogs.confirm({
      body: `Remove this close?${memories}`,
      confirmLabel: 'Remove close',
      tone: 'danger',
    });
    if (!confirmed) return false;
    onSending();
    try {
      await apiFetch(
        `/api/v1/chats/${this.session.chatId()}?action=scene-close&sceneCloseId=${encodeURIComponent(close.id)}`,
        { method: 'DELETE' },
      );
      this.toasts.success('The close is struck from the ledger.');
      return true;
    } catch (err) {
      this.toasts.error(apiErrorMessage(err, 'The close could not be removed'));
      return false;
    } finally {
      this.refresh();
    }
  }
}
