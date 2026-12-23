import { DestroyRef, Injectable, computed, inject, signal, untracked } from '@angular/core';

import { CALL_BOARD_COLLAPSED_KEY, callBoardRoomFor, virtualRowOf } from '@/lib/ui/salon/call-board';

import { booleanCodec, persistentState } from '../../ui/persistent-state';
import { AutoScroll } from '../salon/auto-scroll';

/**
 * The Call Board's state: whether there is room for it, whether it is folded,
 * which entry is open and which stacks are shown in full. The port of
 * `useCallBoard` and `useCallBoardRoom`. What is pressed stays where it is, and
 * so does a reader's place when the board comes, goes or is folded: both are
 * `AutoScroll`'s doing, which alone moves the transcript.
 *
 * One of the Salon's own services (`SALON_PROVIDERS`): the session asks it how
 * to lay the transcript out, so it knows nothing of the session.
 */
@Injectable()
export class CallBoard {
  private readonly destroyRef = inject(DestroyRef);
  private readonly scroll = inject(AutoScroll);
  private readonly room = signal(false);
  private readonly openNotice = signal<string | null>(null);
  private readonly uncappedAnchors = signal<ReadonlySet<string>>(new Set());

  /** The chat is wide enough: the board is in use, displayed or folded. */
  readonly on = this.room.asReadonly();
  /** Folded to a thin strip: one choice for every chat. */
  readonly collapsed = persistentState(CALL_BOARD_COLLAPSED_KEY, false, booleanCodec);
  /** The one open entry. */
  readonly openNoticeId = this.openNotice.asReadonly();
  /** The rows whose stacks show every notice. */
  readonly uncapped = this.uncappedAnchors.asReadonly();
  /** The scroller's classes. */
  readonly scrollerClass = computed(() =>
    !this.on() ? '' : this.collapsed() ? 'qt-chat-messages-with-board qt-chat-messages-board-collapsed' : 'qt-chat-messages-with-board',
  );

  /** Measures `viewport` for as long as the transcript lives. Called once it is drawn. */
  watch(viewport: HTMLElement): void {
    this.judge(viewport.getBoundingClientRect().width);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => entries.forEach((entry) => this.judge(entry.contentRect.width)));
    observer.observe(viewport);
    this.destroyRef.onDestroy(() => observer.disconnect());
  }

  private judge(width: number): void {
    this.room.set(callBoardRoomFor(width, untracked(this.room)));
  }

  /** Open a closed entry, closing the open one, or close the open one; its header stays put. */
  toggleNotice(noticeId: string, header: HTMLElement | null): void {
    if (header) this.scroll.hold(header);
    this.openNotice.update((open) => (open === noticeId ? null : noticeId));
  }

  /** Show a stack in full, or cap it again; its row stays put. */
  toggleUncapped(anchorId: string, control: HTMLElement): void {
    this.scroll.hold(virtualRowOf(control));
    this.uncappedAnchors.update((anchors) => {
      const next = new Set(anchors);
      if (!next.delete(anchorId)) next.add(anchorId);
      return next;
    });
  }

  /** Fold the board away, or show it again. */
  toggleCollapsed(): void {
    this.collapsed.update((folded) => !folded);
  }

  /** A folded stack's count was pressed: show the board, with that row where it is. */
  showAt(control: HTMLElement): void {
    this.scroll.hold(virtualRowOf(control));
    this.collapsed.set(false);
  }

  /** A notice is wanted on screen (a search, a link): show the board, its whole stack, and its words. */
  reveal(noticeId: string, anchorId: string): void {
    this.collapsed.set(false);
    this.uncappedAnchors.update((anchors) => new Set(anchors).add(anchorId));
    this.openNotice.set(noticeId);
  }
}
