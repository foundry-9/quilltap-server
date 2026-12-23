import { DestroyRef, Injectable, computed, inject, signal, untracked } from '@angular/core';

import {
  CALL_BOARD_COLLAPSED_KEY,
  MODE_SWITCH_FRAMES,
  callBoardRoomFor,
  findMessageRow,
  firstVisibleMessageId,
  keepFirstVisibleRowInPlace,
  keepInPlace,
  virtualRowOf,
} from '@/lib/ui/salon/call-board';

import { booleanCodec, persistentState } from '../../ui/persistent-state';

/**
 * The Call Board's state: whether there is room for it, whether it is folded,
 * which entry is open and which stacks are shown in full. The port of
 * `useCallBoard` and `useCallBoardRoom`. Every change that moves rows holds
 * the pressed control, or the row under the eye, where it is.
 *
 * One of the Salon's own services (`SALON_PROVIDERS`): the session asks it how
 * to lay the transcript out, so it knows nothing of the session.
 */
@Injectable()
export class CallBoard {
  private readonly destroyRef = inject(DestroyRef);
  private scroller: () => HTMLElement | null = () => null;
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
  watch(viewport: HTMLElement, scroller: HTMLElement): void {
    this.scroller = () => scroller;
    this.judge(viewport.getBoundingClientRect().width);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => entries.forEach((entry) => this.judge(entry.contentRect.width)));
    observer.observe(viewport);
    this.destroyRef.onDestroy(() => observer.disconnect());
  }

  private judge(width: number): void {
    const was = untracked(this.room);
    const next = callBoardRoomFor(width, was);
    if (next === was) return;
    // The rows, their keys and their heights all change: hold the one under the eye.
    const scroller = this.scroller();
    const messageId = scroller ? firstVisibleMessageId(scroller) : null;
    const change = () => this.room.set(next);
    if (scroller && messageId) keepInPlace(scroller, () => findMessageRow(scroller, messageId), change, MODE_SWITCH_FRAMES);
    else change();
  }

  /** Open a closed entry, closing the open one, or close the open one; its header stays put. */
  toggleNotice(noticeId: string, header: HTMLElement | null): void {
    keepInPlace(this.scroller(), () => (header?.isConnected ? header : null), () =>
      this.openNotice.update((open) => (open === noticeId ? null : noticeId)),
    );
  }

  /** Show a stack in full, or cap it again; its row stays put. */
  toggleUncapped(anchorId: string, control: HTMLElement): void {
    this.holding(control, () =>
      this.uncappedAnchors.update((anchors) => {
        const next = new Set(anchors);
        if (!next.delete(anchorId)) next.add(anchorId);
        return next;
      }),
    );
  }

  /** Fold the board away, or show it again; the row under the eye stays put. */
  toggleCollapsed(): void {
    keepFirstVisibleRowInPlace(this.scroller(), () => this.collapsed.update((folded) => !folded));
  }

  /** A folded stack's count was pressed: show the board, with that row where it is. */
  showAt(control: HTMLElement): void {
    this.holding(control, () => this.collapsed.set(false));
  }

  /** A notice is wanted on screen (a search, a link): show the board, its whole stack, and its words. */
  reveal(noticeId: string, anchorId: string): void {
    this.collapsed.set(false);
    this.uncappedAnchors.update((anchors) => new Set(anchors).add(anchorId));
    this.openNotice.set(noticeId);
  }

  private holding(control: HTMLElement, change: () => void): void {
    const row = virtualRowOf(control);
    keepInPlace(this.scroller(), () => (row.isConnected ? row : null), change);
  }
}
