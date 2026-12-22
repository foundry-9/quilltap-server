import { DestroyRef, inject } from '@angular/core';

import { REVEAL_EVENT, revealAnchor } from '@/lib/ui/anchor-reveal';

// `revealAnchor` and the event's name live in `lib/ui/anchor-reveal.ts`, shared
// with the React UI.
export { revealAnchor };

/**
 * Reveal a collapsed card when something navigates to it: the port of
 * `useAnchorReveal` (`hooks/useAnchorReveal.ts`).
 *
 * A stat link on the character page scrolls to a card by its anchor id; a card
 * that starts collapsed (the photo album, Conversations, Memories) would then
 * scroll into view still shut. `revealAnchor(id)` announces the navigation and
 * `anchorReveal(id, onReveal)` lets the card open itself first. A window event
 * keeps the two decoupled: the navigator need not know which cards collapse,
 * and a card in a shared component need not know the page.
 *
 * Runs `onReveal` whenever `revealAnchor(anchor)` is called. `anchor` may be a
 * plain id or a function (an input signal) read at each reveal; with no anchor
 * nothing happens. Call it in an injection context; the listener goes with the
 * injector.
 *
 * @example
 * readonly anchor = input<string>();
 * protected readonly expanded = signal(false);
 *
 * constructor() {
 *   anchorReveal(this.anchor, () => this.expanded.set(true));
 * }
 */
export function anchorReveal(
  anchor: string | undefined | (() => string | undefined),
  onReveal: () => void,
): void {
  const current = typeof anchor === 'function' ? anchor : () => anchor;
  const listener = (event: Event) => {
    const mine = current();
    if (mine && (event as CustomEvent<string>).detail === mine) onReveal();
  };
  window.addEventListener(REVEAL_EVENT, listener);
  inject(DestroyRef).onDestroy(() => window.removeEventListener(REVEAL_EVENT, listener));
}
