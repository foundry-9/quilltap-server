import { DestroyRef, Injectable, computed, effect, inject, signal, untracked } from '@angular/core';

import { conversationQueryInForce, findConversationMatches, type ConversationSearchSource } from '@/lib/chat/conversation-search';
import { MESSAGE_REVEAL_EVENT, takePendingMessageReveal, type MessageRevealRequest } from '@/lib/chat/message-navigation';
import { renderItemMessageIds, renderItemNotices } from '@/lib/ui/salon/announcement-render-items';
import { paintSearchHighlight } from '@/lib/ui/salon/search-highlight';
import { getAnnouncementSenderName } from '@/lib/ui/salon/system-message-labels';

import { ToastService } from '../../ui/toast.service';
import { PageToolbar } from '../../workspace/tab-toolbar';
import { AutoScroll } from './auto-scroll';
import { SalonSession } from './salon-session';

/** How many frames the row is nudged for, and how many a hidden tab is waited for. */
const NUDGE_FRAMES = 40;
const HIDDEN_FRAMES = 600;
const FLASH_MS = 3000;

/** What the reveal asks of the transcript. */
export interface RevealTarget {
  element: () => HTMLElement | null;
  scrollToMessage: (messageId: string) => boolean;
}

/**
 * Finding a line in the Salon: the header search bar's look inside this chat,
 * and bringing a message to the top of the view, for a search hit, a `?msg=`
 * link, or a request from elsewhere in the workspace.
 */
@Injectable()
export class MessageReveal {
  private readonly session = inject(SalonSession);
  private readonly scroll = inject(AutoScroll);
  private readonly toasts = inject(ToastService);
  private readonly toolbar = inject(PageToolbar, { optional: true });
  private readonly destroyRef = inject(DestroyRef);
  private readonly query = signal<string | null>(null);
  /** The query in the form the search finds it by, so the paint and the list agree. */
  private readonly paintedQuery = computed(() => {
    const query = this.query();
    return query === null ? null : conversationQueryInForce(this.session.renderMessages(), query);
  });
  private target!: RevealTarget;
  private frame = 0;

  /** Called once by the view, in an injection context. */
  connect(target: RevealTarget): void {
    this.target = target;
    const chatId = this.session.chatId();

    effect((onCleanup) => onCleanup(paintSearchHighlight(target.element(), this.paintedQuery())));

    const source: ConversationSearchSource = {
      chatId,
      search: (query, limit) =>
        findConversationMatches(this.session.renderMessages(), query, {
          limit,
          speakerOf: (message) =>
            message.systemSender
              ? getAnnouncementSenderName(message, this.session.announcerNames())
              : (this.session.avatarOf(message)?.name ?? null),
        }),
      reveal: (messageId) => this.reveal(messageId),
      setHighlight: (query) => this.query.set(query),
    };
    untracked(() => this.toolbar?.setConversationSearch(source));

    // A request made before this chat was open waits in storage; one made
    // while it is arrives as an event. Either is taken once the first scroll to
    // the newest message is over, or it would be carried straight back down.
    const take = () => {
      const messageId = takePendingMessageReveal(chatId);
      if (messageId) this.reveal(messageId);
    };
    effect(() => {
      if (this.scroll.initialScrollDone() && this.session.messages().length > 0) untracked(take);
    });
    const onRequest = (event: Event) => {
      const request = (event as CustomEvent<MessageRevealRequest>).detail;
      if (request?.chatId === chatId && this.scroll.initialScrollDone()) take();
    };
    window.addEventListener(MESSAGE_REVEAL_EVENT, onRequest);
    this.destroyRef.onDestroy(() => {
      window.removeEventListener(MESSAGE_REVEAL_EVENT, onRequest);
      cancelAnimationFrame(this.frame);
      this.toolbar?.setConversationSearch(null);
    });
  }

  /** Bring a message to the top of the view and flash it. */
  reveal(messageId: string): void {
    if (!this.session.renderMessages().some((m) => m.id === messageId)) {
      const hidden = this.session.messages().find((m) => m.id === messageId);
      this.toasts.info(
        hidden?.targetParticipantIds?.length
          ? 'That line was a whisper meant for other ears. Choose “Show all whispers” in the sidebar to see it.'
          : 'That line isn’t on the page — it may belong to another version of a reply, or have been tidied away.',
      );
      return;
    }
    // A folded announcement's words are on screen only when it is open.
    const group = this.session.renderItems().find((item) => renderItemMessageIds(item).includes(messageId));
    if (group?.kind === 'announcement-group') this.session.toggleAnnouncement(messageId);
    else if (group && renderItemNotices(group).some((notice) => notice.message.id === messageId)) this.session.callBoard.reveal(messageId, group.id);

    cancelAnimationFrame(this.frame);
    let nudges = 0;
    let hiddenFrames = 0;
    let lastTop = -1;
    const settle = () => {
      const container = this.target.element();
      if (!container || nudges > NUDGE_FRAMES || hiddenFrames > HIDDEN_FRAMES) return;
      this.frame = requestAnimationFrame(settle);
      // The request can come in the same moment the tab is brought to the front.
      if (container.clientHeight === 0) {
        hiddenFrames += 1;
        return;
      }
      nudges += 1;
      const row = container.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(messageId)}"]`);
      if (!row) {
        this.target.scrollToMessage(messageId);
        return;
      }
      const offset = row.getBoundingClientRect().top - container.getBoundingClientRect().top - 12;
      // The rows above are still being measured, so the row moves as it is scrolled to.
      if (Math.abs(offset) > 2 && container.scrollTop !== lastTop) {
        lastTop = container.scrollTop;
        this.scroll.leaveFor();
        container.scrollTop += offset;
        return;
      }
      cancelAnimationFrame(this.frame);
      row.classList.add('qt-memory-source-highlight');
      setTimeout(() => row.classList.remove('qt-memory-source-highlight'), FLASH_MS);
    };
    this.frame = requestAnimationFrame(settle);
  }
}
