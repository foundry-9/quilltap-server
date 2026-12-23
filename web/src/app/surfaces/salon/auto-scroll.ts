import { DestroyRef, Injectable, effect, inject, signal, untracked } from '@angular/core';

/** Within this many pixels of the end counts as at the end. */
const SCROLL_THRESHOLD = 100;
/** How long after the messages load before the first scroll. */
const SETTLE_DELAY_MS = 400;
const SCROLL_CHECK_DEBOUNCE_MS = 100;
/** How long what a press opens has to be drawn before it is asked again where the reader is. */
const PRESS_SETTLE_MS = 150;

export interface AutoScrollSource {
  /** The scroller, once it is drawn. */
  container: () => HTMLElement | null;
  /** The element after the last message. */
  end: () => HTMLElement | null;
  scrollToLastRow: () => void;
  /** While a press opens something, a row that changes size moves nothing else to make up for it. */
  holdStill?: (still: boolean) => void;
  messageCount: () => number;
  loading: () => boolean;
  /** A reply is awaited or arriving. */
  responding: () => boolean;
  /** The chat setting `autoScrollOnResponseComplete`: follow a finished reply to the end. */
  followReplies: () => boolean;
}

/**
 * Where the transcript is scrolled to: the port of `useAutoScroll`. The newest
 * message on arrival, once the rows have settled; the end when a person sends;
 * the end after a reply only when the setting says so and the reader is there
 * already. Otherwise the view stays where the reader left it.
 *
 * That holds over a visit to another tab, where React's wanders: a reader who
 * was at the end when the chat was hidden is at the end when it is shown, on
 * whatever was said meanwhile, and one who was reading back is where they were.
 * A reader who scrolls back while the view is on its way to the end is let go,
 * and so is one who opens something in the transcript as a reply ends: what they
 * pressed stays under the pointer. What takes room from the view (the turn's
 * banner, a composer that grows) does not cover the end for a reader who is there.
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
  private source!: AutoScrollSource;
  /** Scrolls to the end that are under way: each gives itself up when called. */
  private readonly goingToEnd = new Set<() => void>();
  /** A press in the transcript has just landed, and what it opens is not drawn yet: whether a reply has ended since. */
  private pressed: { followAsked: boolean } | null = null;
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();

  /** Called once, in an injection context. */
  connect(source: AutoScrollSource): void {
    this.source = source;
    this.destroyRef.onDestroy(() => this.timers.forEach(clearTimeout));

    effect((onCleanup) => {
      const container = source.container();
      if (!container) return;
      let check: ReturnType<typeof setTimeout> | undefined;
      let top = container.scrollTop;
      let nearEnd = true;
      const settle = () => {
        clearTimeout(check);
        check = undefined;
        this.atBottom.set(nearEnd);
      };
      const onScroll = () => {
        // A hidden tab has no height, and says nothing of where the reader is.
        if (container.clientHeight === 0) return;
        top = container.scrollTop;
        nearEnd = container.scrollHeight - top - container.clientHeight <= SCROLL_THRESHOLD;
        clearTimeout(check);
        check = setTimeout(settle, SCROLL_CHECK_DEBOUNCE_MS);
      };
      let height = container.clientHeight;
      const shown = new ResizeObserver(() => {
        const was = height;
        height = container.clientHeight;
        const hidden = height === 0;
        if (hidden === (was === 0)) {
          if (height < was && !this.pressed && untracked(this.atBottom)) container.scrollTop += was - height;
          return;
        }
        if (hidden) {
          // On the way to the end counts as there.
          if (this.goingToEnd.size > 0) nearEnd = true;
          if (check !== undefined || this.goingToEnd.size > 0) settle();
        } else if (untracked(this.atBottom)) {
          container.scrollTop = container.scrollHeight;
          this.toEnd('auto');
        } else {
          container.scrollTop = top;
        }
      });
      shown.observe(container);
      const giveUp = () => [...this.goingToEnd].forEach((stop) => stop());
      const onWheel = (event: WheelEvent) => {
        if (event.deltaY < 0) giveUp();
      };
      const onKey = (event: KeyboardEvent) => {
        if (['ArrowUp', 'PageUp', 'Home'].includes(event.key)) giveUp();
      };
      const onPress = () => {
        giveUp();
        const press = { followAsked: false };
        this.pressed = press;
        this.source.holdStill?.(true);
        this.after(PRESS_SETTLE_MS, () => {
          if (this.pressed !== press) return;
          this.pressed = null;
          this.source.holdStill?.(false);
          onScroll();
          settle();
          if (press.followAsked) this.follow();
        });
      };
      container.addEventListener('click', onPress, { capture: true });
      container.addEventListener('wheel', onWheel, { passive: true });
      container.addEventListener('touchmove', giveUp, { passive: true });
      container.addEventListener('keydown', onKey);
      container.addEventListener('scroll', onScroll, { passive: true });
      onCleanup(() => {
        shown.disconnect();
        container.removeEventListener('click', onPress, { capture: true });
        container.removeEventListener('wheel', onWheel);
        container.removeEventListener('touchmove', giveUp);
        container.removeEventListener('keydown', onKey);
        clearTimeout(check);
        container.removeEventListener('scroll', onScroll);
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
        this.toEnd('auto', () => this.initialScrollDone.set(true));
      }, SETTLE_DELAY_MS);
      onCleanup(() => clearTimeout(timer));
    });

    // A reply has finished, or a line has landed with nobody speaking.
    let wasResponding = false;
    let previousCount = source.messageCount();
    effect(() => {
      const responding = source.responding();
      const count = source.messageCount();
      const finished = wasResponding && !responding;
      const landed = count > previousCount && !responding;
      wasResponding = responding;
      previousCount = count;
      if (finished) this.after(100, () => this.follow());
      else if (landed) this.after(50, () => this.follow());
    });
  }

  /** The person has sent a line: always to the end. */
  onUserMessage(): void {
    this.toBottom();
  }

  /** A reply has completed: to the end when the setting follows replies and the reader is there. */
  onStreamComplete(): void {
    this.follow();
  }

  toBottom(): void {
    this.atBottom.set(true);
    this.toEnd('smooth');
  }

  private follow(): void {
    if (this.pressed) {
      this.pressed.followAsked = true;
      return;
    }
    if (untracked(() => this.settled() && this.atBottom() && this.source.followReplies())) this.toEnd('smooth');
  }

  /**
   * Rows are measured as they are drawn, so the end moves while it is being
   * scrolled to: the last row first, then the container, then the end marker,
   * and once more if it still fell short.
   */
  private toEnd(behavior: 'auto' | 'smooth', done?: () => void): void {
    const scroll = (how: 'auto' | 'smooth', slack: number) => {
      const container = this.source.container();
      if (!container) return;
      const top = container.scrollHeight - container.clientHeight;
      if (container.scrollTop < top - slack) container.scrollTo({ top, behavior: how });
    };
    // Hidden, there is nowhere to go: the end is found when the tab is shown.
    if (this.source.container()?.clientHeight) this.source.scrollToLastRow();
    const over = () => {
      this.goingToEnd.delete(over);
      steps.forEach((step) => this.forget(step));
      done?.();
    };
    this.goingToEnd.add(over);
    const steps = [
      this.after(50, () => scroll(behavior, 0)),
      this.after(150, () => this.source.end()?.scrollIntoView({ behavior })),
      this.after(300, () => {
        scroll('auto', 10);
        over();
      }),
    ];
  }

  private forget(timer: ReturnType<typeof setTimeout>): void {
    clearTimeout(timer);
    this.timers.delete(timer);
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
