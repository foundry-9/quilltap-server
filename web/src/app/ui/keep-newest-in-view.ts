import { DestroyRef, afterNextRender, afterRenderEffect, inject, type ElementRef } from '@angular/core';

export interface KeepNewestOptions {
  /** The element that scrolls. */
  list: () => ElementRef<HTMLElement>;
  /** An empty element after the last line. */
  end: () => ElementRef<HTMLElement>;
  /** Reads what the transcript shows: a change to any of it brings the end into view. False while it is off screen. */
  watch: () => boolean | void;
  scroll?: ScrollIntoViewOptions;
}

/**
 * Keeps the end of a transcript in view as it grows, until the reader takes
 * the page in hand. A message's words are drawn after its row is, so the end
 * moves once more after the render that added it: that is followed too. The
 * next change brings the end back. Call it in an injection context.
 */
export function keepNewestInView({ list, end, watch, scroll = { behavior: 'smooth' } }: KeepNewestOptions): void {
  let following = false;
  const showNewest = (): void => end().nativeElement.scrollIntoView(scroll);
  afterRenderEffect(() => {
    following = watch() !== false;
    if (following) showNewest();
  });
  const drawn = new MutationObserver(() => {
    if (following) showNewest();
  });
  afterNextRender(() => {
    const element = list().nativeElement;
    drawn.observe(element, { childList: true, subtree: true });
    for (const hand of ['wheel', 'touchmove', 'pointerdown', 'keydown']) element.addEventListener(hand, () => (following = false), { passive: true });
  });
  inject(DestroyRef).onDestroy(() => drawn.disconnect());
}
