import { DestroyRef, Injectable, effect, inject, signal, untracked } from '@angular/core';

/** Within this many pixels of the end counts as at the end. */
const NEAR_END = 100;
/** How long after the messages load the rows are taken to have settled. */
const SETTLE_DELAY_MS = 400;
/** How long after that, or after a line is sent, a reply that is not to be followed is still shown as it starts. */
const SHOW_START_MS = 300;
/** A turn of the wheel is on its way for this long before it shows as a scroll. */
const GESTURE_MS = 150;
/** How long after it a move up is still taken to be the reader's doing. */
const GESTURE_LASTS_MS = 1000;
/** How long a reply that has ended is waited for: it goes from under the rows before its own row comes, and the row comes before its words. */
const REPLY_ROW_MS = 3000;
/** Scrolls this close together are one movement. */
const MOVEMENT_MS = 200;
/** How long what was pressed is held where it was, for what it opens to be drawn. */
const UNFOLD_MS = 500;
/** For this long after a press, words drawn late in the row that was pressed are still what it opened. */
const DRAWN_LATE_MS = 10_000;
/** The chat is another width when a pane comes or goes, and not when a scrollbar does. */
const PANE_WIDTH = 40;

/** A row of the transcript as it is laid out. */
export interface PlacedRow {
  key: string;
  start: number;
  size: number;
}

export interface AutoScrollSource {
  /** The scroller, once it is drawn. */
  container: () => HTMLElement | null;
  /** What stands under the rows: the reply still arriving. */
  tail: () => HTMLElement | null;
  /** The rows that lie between two heights, from the top, drawn or not, and a few before them. */
  rowsBetween: (from: number, to: number) => readonly PlacedRow[];
  /** Where a row is, drawn or not. */
  rowOf: (key: string) => PlacedRow | undefined;
  messageCount: () => number;
  /** The row of the newest line the person has sent. */
  newestOwn: () => string | undefined;
  /** The newest message is a note of the staff's, and nobody's line. */
  newestIsNote: () => boolean;
  /** The rows on the page have their words in them, and are laid out at the height that gives them. */
  drawn: () => boolean;
  loading: () => boolean;
  /** A reply is awaited or arriving. */
  responding: () => boolean;
  /** The chat setting `autoScrollOnResponseComplete`: follow a reply to its end. */
  followReplies: () => boolean;
}

/** The place of a reader who is not at the end. */
interface Place {
  /** How wide the lines were. */
  width: number;
  /** The first row that begins in the view, and how far down it begins. */
  begins?: { key: string; at: number };
  /** The row that runs past the top of the view, how far down it begins, and how much of it has gone by. */
  passing?: { key: string; at: number; gone: number };
  /** The rows round about, the nearest first: a line just sent is another row, with a key of its own, once it is saved. */
  near: Array<{ key: string; at: number }>;
  /** The lowest row that begins above the foot of the view, and whether it is the newest line the person sent. */
  lowest?: { key: string; at: number; own: boolean };
}

/** Something the reader has pressed, and what it may open. */
interface Unfolding {
  element: Element;
  /** How far down the view it was. */
  at: number;
  /** The rows down to it, the nearest first, and where they began: its own may give way to another. */
  above: Array<{ key: string; at: number }>;
  /** Its own row, or the one that took its place, and how tall that was. */
  row?: { key: string; size: number };
  /** How wide the lines were, and how tall the reply still arriving. */
  width: number;
  tail: number;
  pressedAt: number;
  until: number;
}

/**
 * Where the transcript is scrolled to. It is the only writer of that: a reader
 * is either at the end or reading a row, and `keep` puts the view back there
 * after every change of layout, whatever changed: words drawn late, a picture,
 * a pane opened beside the chat, a composer that grows, a visit to another tab.
 *
 * Being at the end is held, not measured: it is taken by opening the chat,
 * sending a line, the button, and scrolling down to it, and is given up by
 * scrolling up. A scroll is the reader's when the scroller is somewhere
 * `AutoScroll` did not put it, and, if the rows have changed too, when there was
 * a wheel, a finger, a key or a drag to account for it: the browser moves the
 * view by itself when there is suddenly less to scroll.
 *
 * The chat setting "Chase each reply to its end" is off unless chosen, and says
 * the Salon then holds its position while a reply arrives. So without it a
 * reply, or another's line, is let grow under a view that stands still, once
 * its start has been shown; the reader is at the end again if it all fits. A
 * note of the staff's is nobody's line, and comes of what the reader has just
 * done (the Librarian's, when a document is opened): it is shown.
 */
@Injectable()
export class AutoScroll {
  private readonly destroyRef = inject(DestroyRef);
  /** The reader is at the end, or near it. */
  readonly atBottom = signal(true);
  /** The rows have settled after the first load. */
  readonly settled = signal(false);
  /** The first scroll is over. Whatever scrolls elsewhere on arrival waits for this. */
  readonly initialScrollDone = signal(false);

  /** Nothing until the transcript connects: a piece of the Salon may be drawn without it. */
  private source!: AutoScrollSource;
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private held = true;
  /** A reply that is not followed is arriving: the end is not gone to. */
  private standing = false;
  private place: Place = { width: 0, near: [] };
  /** The rows as they lay when the view was last put right: what a reader who has moved since was looking at. */
  private laid: readonly PlacedRow[] = [];
  /** The scroller as last seen, to tell what has changed and who changed it. */
  private seen = { top: 0, height: 0, content: 0, fromEnd: 0 };
  /** When the reader last did something that scrolls up, and whether they have hold of the scrollbar. */
  private gesture = 0;
  private dragging = false;
  /** When the view was last put right. */
  private keptAt = 0;
  /** A movement of the reader's: where the end was as it began, how far the view has been put right since, when it was last seen, and which way it went. */
  private movement = { end: 0, moved: 0, at: 0, up: false };
  private unfolding: Unfolding | null = null;
  private standTimer: ReturnType<typeof setTimeout> | null = null;
  private ownLine = false;

  /** Called once, in an injection context. */
  connect(source: AutoScrollSource): void {
    this.source = source;
    this.destroyRef.onDestroy(() => this.timers.forEach(clearTimeout));

    effect((onCleanup) => {
      const container = source.container();
      if (!container) return;
      this.seen = { ...this.seen, top: container.scrollTop };
      const sizes = new ResizeObserver(() => this.keep());
      sizes.observe(container);
      const tail = source.tail();
      if (tail) sizes.observe(tail);

      const onScroll = () => this.notice(container);
      const upward = () => this.leaveFor();
      const onPress = (event: Event) => (this.dragging = event.target === container);
      const onRelease = () => {
        if (this.dragging) this.gesture = Date.now();
        this.dragging = false;
      };
      const onWheel = (event: WheelEvent) => {
        if (event.deltaY < 0) upward();
      };
      const onKey = (event: KeyboardEvent) => {
        if (['ArrowUp', 'PageUp', 'Home', 'Tab', ' '].includes(event.key) && !isWriting(event.target)) upward();
      };
      const onClick = (event: Event) => {
        const element = (event.target as Element).closest('button, a, summary, [aria-expanded]');
        if (element && container.contains(element)) this.hold(element);
      };
      container.addEventListener('scroll', onScroll, { passive: true });
      container.addEventListener('wheel', onWheel, { passive: true });
      container.addEventListener('touchmove', upward, { passive: true });
      // Wherever the focus is: a browser scrolls the pane that was last pressed.
      document.addEventListener('keydown', onKey);
      container.addEventListener('click', onClick, true);
      container.addEventListener('pointerdown', onPress);
      window.addEventListener('pointerup', onRelease);
      onCleanup(() => {
        sizes.disconnect();
        container.removeEventListener('scroll', onScroll);
        container.removeEventListener('wheel', onWheel);
        container.removeEventListener('touchmove', upward);
        document.removeEventListener('keydown', onKey);
        container.removeEventListener('click', onClick, true);
        container.removeEventListener('pointerdown', onPress);
        window.removeEventListener('pointerup', onRelease);
      });
    });

    effect((onCleanup) => {
      const loading = source.loading();
      const count = source.messageCount();
      if (loading || this.settled()) return;
      if (count === 0) {
        this.settled.set(true);
        this.initialScrollDone.set(true);
        return;
      }
      const timer = setTimeout(() => {
        this.settled.set(true);
        this.after(SHOW_START_MS, () => this.initialScrollDone.set(true));
      }, SETTLE_DELAY_MS);
      onCleanup(() => clearTimeout(timer));
    });

    // A reply begins or ends, or a line lands with nobody speaking.
    let previousCount = source.messageCount();
    let wasResponding = false;
    effect(() => {
      const responding = source.responding();
      const count = source.messageCount();
      const settled = this.settled();
      const landed = count > previousCount && !responding && !this.ownLine;
      const finished = wasResponding && !responding;
      previousCount = count;
      wasResponding = responding;
      this.ownLine = false;
      if (!settled) return;
      untracked(() => {
        if (responding) this.standSoon();
        else if (finished || landed) {
          if (landed && !source.newestIsNote() && !source.followReplies()) this.stand();
          this.after(100, () => this.replied());
        }
      });
    });
  }

  /** The person has sent a line: always to the end. */
  onUserMessage(): void {
    this.ownLine = true;
    this.toBottom();
  }

  /** A reply has completed: to the end when the setting follows replies and the reader is near. */
  onStreamComplete(): void {
    // What was just pressed stays under the pointer; a reader who is still at the end then is taken there after,
    // and what they pressed may have yet to open: it is not forgotten.
    if (this.unfolding && Date.now() < this.unfolding.until) return;
    if (untracked(() => this.settled() && this.atBottom() && this.source.followReplies())) this.goToEnd();
  }

  toBottom(): void {
    this.unfolding = null;
    this.goToEnd();
  }

  private goToEnd(): void {
    this.held = true;
    this.standing = false;
    this.cancelStand();
    if (untracked(this.source.responding)) this.standSoon();
    this.keep();
  }

  /** The view is about to be moved from the end, by the reader or to show them a line: what comes next is meant. */
  leaveFor(): void {
    this.gesture = Date.now();
    // A timer and the clock may differ by a moment.
    this.after(GESTURE_MS + 20, () => this.keep());
  }

  /** Something is about to be opened or folded away, and stays where it is while the rows round it change. */
  hold(element: Element): void {
    const container = untracked(() => this.source?.container());
    if (!container) return;
    // A scroll just before the press is told of after it, and would be taken for the reader leaving what they pressed.
    this.notice(container);
    const now = Date.now();
    this.unfolding = { element, ...this.unfoldingNow(container, topIn(container, element)), width: container.clientWidth, pressedAt: now, until: now + UNFOLD_MS };
    this.after(UNFOLD_MS + 20, () => this.keep());
  }

  /**
   * Put the view back where the reader is. Called after every layout: by the
   * transcript when its rows have been placed, and when the view or the reply
   * under the rows changes size.
   */
  keep(): void {
    const container = untracked(this.source.container);
    if (!container) return;
    if (container.clientHeight === 0) {
      // A hidden tab has no height, and says nothing of where the reader is. One who was near the end was there.
      if (this.seen.height > 0) {
        this.held ||= this.seen.fromEnd <= NEAR_END;
        this.seen.height = 0;
      }
      return;
    }
    if (this.seen.height === 0) {
      // Shown again: the browser may have lost the place while there was nothing to scroll.
      this.seen.top = container.scrollTop;
      if (this.held && this.standing) {
        this.standing = false;
        this.standSoon();
      }
    }
    this.notice(container);

    const unfolding = this.unfolding;
    if (unfolding && this.stillUnfolding(unfolding, container)) {
      if (unfolding.element.isConnected) container.scrollTop += topIn(container, unfolding.element) - unfolding.at;
      else container.scrollTop = this.topFor(unfolding.above) ?? container.scrollTop;
      // A reply that only grew meanwhile has not taken the reader from the end; what they opened has.
      this.held = endOf(container) - container.scrollTop - Math.max(0, this.tailHeight() - unfolding.tail) <= NEAR_END;
      this.remember(container);
      this.settlePlace(container);
      return;
    }

    const atEnd = this.held && !this.standing;
    // The reader's own turn of the wheel is on its way, and comes first.
    if (atEnd && Date.now() - this.gesture < GESTURE_MS) return;
    const top = atEnd ? endOf(container) : this.topOfPlace(container);
    if (top !== null && Math.abs(top - container.scrollTop) >= 1) {
      this.movement.moved += top - container.scrollTop;
      container.scrollTop = top;
    }
    this.remember(container);
    // Where there was no room to go back to it, the place waits until there is.
    if (atEnd || (top !== null && Math.abs(top - container.scrollTop) < 1)) this.settlePlace(container);
    else this.laid = this.rowsAbout(container);
    if (this.unfolding) {
      const { element, row, at } = this.unfolding;
      const now = row && this.source.rowOf(row.key);
      const down = element.isConnected ? topIn(container, element) : now ? now.start - container.scrollTop : at;
      Object.assign(this.unfolding, this.unfoldingNow(container, down, row));
    }
  }

  /** Whether what was pressed is opening: at once, or late, when its row has grown with no other cause. */
  private stillUnfolding(unfolding: Unfolding, container: HTMLElement): boolean {
    const now = Date.now();
    if (now - unfolding.pressedAt > DRAWN_LATE_MS || Math.abs(container.clientWidth - unfolding.width) > PANE_WIDTH) {
      this.unfolding = null;
      return false;
    }
    let row = unfolding.row && this.source.rowOf(unfolding.row.key);
    if (!row) {
      // Another row has taken its place: the one after the nearest that is left.
      const before = unfolding.above.map(({ key }) => this.source.rowOf(key)).find((one) => one !== undefined);
      row = this.source.rowsBetween(before?.start ?? 0, Infinity).find((one) => !before || one.start > before.start);
    }
    const grown = !!row && !!unfolding.row && Math.abs(row.size - unfolding.row.size) >= 1;
    unfolding.row = row && { key: row.key, size: row.size };
    if (now < unfolding.until) return true;
    if (!grown) return false;
    unfolding.until = now + UNFOLD_MS;
    this.after(UNFOLD_MS + 20, () => this.keep());
    return true;
  }

  /** What was pressed as it is now, `at` down the view. */
  private unfoldingNow(container: HTMLElement, at: number, row?: Unfolding['row']): Pick<Unfolding, 'at' | 'above' | 'row' | 'tail'> {
    const { scrollTop } = container;
    const above = this.rowsAbout(container)
      .filter((one) => one.start <= scrollTop + at + 1)
      .reverse();
    return {
      at,
      above: above.map(({ key, start }) => ({ key, at: start - scrollTop })),
      row: row ?? (above[0] && { key: above[0].key, size: above[0].size }),
      tail: this.tailHeight(),
    };
  }

  private tailHeight(): number {
    return untracked(this.source.tail)?.getBoundingClientRect().height ?? 0;
  }

  private settlePlace(container: HTMLElement): void {
    this.laid = this.rowsAbout(container);
    this.place = this.placeAt(this.laid, container);
  }

  /** The scroller may have been moved: by the reader, by a request to show a line, or by the browser. */
  private notice(container: HTMLElement): void {
    const { scrollTop: top, clientHeight: height } = container;
    if (height === 0 || this.seen.height === 0 || Math.abs(top - this.seen.top) < 1) return;
    const end = endOf(container);
    const up = top < this.seen.top;
    const now = Date.now();
    const changed = container.scrollHeight !== this.seen.content || height !== this.seen.height;
    const meant = this.dragging || now - this.gesture < GESTURE_LASTS_MS;
    const was = this.seen.top;
    this.seen.top = top;
    // With less to scroll the browser brings the view up to the new end, which may have moved on since. Nobody asked for that.
    // And a key's smooth scroll down goes on to where it was going, though it has been put at an end further on.
    const runsOn = !this.movement.up && now - this.movement.at <= MOVEMENT_MS;
    // Cut short and grown again since it was last put right, the page shows no change, only a nudge. A longer way is
    // somebody's: the browser's own search, a screen reader.
    const nudged = this.held && now - this.keptAt <= MOVEMENT_MS && was - top <= NEAR_END;
    if (up && !meant && (changed || runsOn || nudged)) {
      this.after(MOVEMENT_MS, () => this.keep());
      return;
    }
    // The wheel runs on, and a finger's throw.
    if (up && meant) this.gesture = Math.max(this.gesture, now - GESTURE_MS);
    if (now - this.movement.at > MOVEMENT_MS) {
      this.movement.end = this.seen.content - this.seen.height;
      this.movement.moved = 0;
    }
    this.movement.at = now;
    this.movement.up = up;
    if (up) this.held = end - top <= 1;
    // The End key goes to where the end was, whether or not the view has been put right on the way; the rows drawn since have moved it.
    else if (Math.min(end, this.movement.end, this.movement.end + this.movement.moved) - top <= NEAR_END) {
      this.held = true;
      // And with nothing more to be laid out, nobody else would go the rest of the way.
      if (end - top > NEAR_END && !this.standing) this.after(MOVEMENT_MS, () => this.keep());
    }
    this.unfolding = null;
    const inView = this.laid.some((row) => row.start >= top && row.start < top + height);
    this.place = this.placeAt(inView ? this.laid : this.rowsAbout(container), container);
    this.remember(container);
  }

  /** The rows in the view and a view's height above and below it. */
  private rowsAbout({ scrollTop, clientHeight }: HTMLElement): readonly PlacedRow[] {
    return this.source.rowsBetween(scrollTop - clientHeight, scrollTop + 2 * clientHeight);
  }

  private remember(container: HTMLElement): void {
    this.keptAt = Date.now();
    const fromEnd = endOf(container) - container.scrollTop;
    this.seen = {
      top: container.scrollTop,
      height: container.clientHeight,
      content: container.scrollHeight,
      fromEnd,
    };
    const near = fromEnd <= NEAR_END;
    if (untracked(this.atBottom) !== near) this.atBottom.set(near);
  }

  private placeAt(rows: readonly PlacedRow[], container: HTMLElement): Place {
    const lowest = rows.filter((row) => row.start < container.scrollTop + container.clientHeight).at(-1);
    return {
      ...placeAt(rows, container),
      lowest: lowest && { key: lowest.key, at: lowest.start - container.scrollTop, own: lowest.key === untracked(this.source.newestOwn) },
    };
  }

  /** Where the view has to be for the reader's row to be where it was. */
  private topOfPlace(container: HTMLElement): number | null {
    const { width, begins, passing, near, lowest } = this.place;
    if (lowest && this.held && this.standing) {
      // A reply grows under the newest line, and that is what stands still: the server puts a note of the staff's
      // over a line just sent, in the same breath as the line's own row takes the place of its bubble.
      const own = lowest.own ? untracked(this.source.newestOwn) : undefined;
      const row = this.source.rowOf(lowest.key) ?? (own === undefined ? undefined : this.source.rowOf(own));
      if (row) return row.start - lowest.at;
    }
    const first = begins && this.source.rowOf(begins.key);
    const over = passing && this.source.rowOf(passing.key);
    if (first) return first.start - begins.at;
    // One row fills the view, and its lines are of another width: the same words are at the top.
    if (over && passing.gone < 1 && container.clientWidth !== width) return over.start + passing.gone * over.size;
    if (over) return over.start - passing.at;
    return this.topFor(near);
  }

  /** Where the view has to be for the first of these that is still a row to be where it was. */
  private topFor(rows: ReadonlyArray<{ key: string; at: number }>): number | null {
    for (const { key, at } of rows) {
      const row = this.source.rowOf(key);
      if (row) return row.start - at;
    }
    return null;
  }

  /** A reply is on its way: without the setting, its start is shown and then the view stands still. */
  private standSoon(): void {
    if (this.standTimer !== null || this.standing || untracked(this.source.followReplies)) return;
    this.standTimer = this.after(SHOW_START_MS, () => {
      this.standTimer = null;
      if (untracked(this.source.responding)) this.stand();
    });
  }

  private stand(): void {
    if (this.seen.height > 0) this.standing = true;
  }

  private cancelStand(): void {
    if (this.standTimer === null) return;
    clearTimeout(this.standTimer);
    this.timers.delete(this.standTimer);
    this.standTimer = null;
  }

  /** The reply is in: followed, or left where it is, which is the end if it all fitted. */
  private replied(until = Date.now() + REPLY_ROW_MS): void {
    if (untracked(this.source.responding)) return;
    const container = untracked(this.source.container);
    // A row without its words is short enough to fit, and the reader would be taken for one at the end, and to the end when they came (#860).
    const inPlace = !container || (untracked(this.source.drawn) && (this.topOfPlace(container) ?? 0) <= endOf(container) + 1);
    if (this.standing && !inPlace && Date.now() < until) {
      this.after(100, () => this.replied(until));
      return;
    }
    this.cancelStand();
    if (this.standing) {
      this.standing = false;
      this.held &&= this.seen.fromEnd <= NEAR_END;
    }
    this.onStreamComplete();
  }

  private after(ms: number, run: () => void): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      run();
    }, ms);
    this.timers.add(timer);
    return timer;
  }
}

/** The scroll position of the end. */
const endOf = (container: HTMLElement) => container.scrollHeight - container.clientHeight;

/** Whether a key goes to words being written, and scrolls nothing. */
const isWriting = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

const topIn = (container: HTMLElement, element: Element) => element.getBoundingClientRect().top - container.getBoundingClientRect().top;

function placeAt(rows: readonly PlacedRow[], { scrollTop: top, clientHeight: height, clientWidth: width }: HTMLElement): Place {
  const begins = rows.find((row) => row.start >= top && row.start < top + height);
  const passing = rows.filter((row) => row.start < top).at(-1);
  return {
    width,
    begins: begins && { key: begins.key, at: begins.start - top },
    passing: passing && { key: passing.key, at: passing.start - top, gone: passing.size > 0 ? (top - passing.start) / passing.size : 0 },
    near: rows.map((row) => ({ key: row.key, at: row.start - top })).sort((a, b) => Math.abs(a.at) - Math.abs(b.at)),
  };
}
