import { DestroyRef, inject, signal, type Signal } from '@angular/core';

import { NARROW_MEDIA_QUERY } from '@/lib/layout/breakpoints';

/**
 * Whether the viewport is narrow (at or below `NARROW_MAX_WIDTH`,
 * `lib/layout/breakpoints.ts`), following the window as it narrows and widens:
 * the port of `useNarrowLayout()` (`hooks/useNarrowLayout.ts`). The one
 * `matchMedia` for the one breakpoint; never write a second.
 *
 * What a phone shows on first paint is decided by CSS alone (`_narrow.css`
 * hides the rail and shows the Menu button on the same media query); only a
 * choice made in code, such as the one pane of a split workspace, asks here.
 * Where `matchMedia` is missing the answer is wide.
 *
 * Call it in an injection context; the listener goes with the injector.
 *
 * React's `NarrowLayoutProvider`, which keeps `--qt-app-height` on `<html>`,
 * is the workspace's (phase A6) and is not ported here.
 *
 * @example
 * protected readonly narrow = injectNarrowLayout();
 * // template: @if (narrow()) { <one-pane /> } @else { <two-panes /> }
 */
export function injectNarrowLayout(): Signal<boolean> {
  const query = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(NARROW_MEDIA_QUERY)
    : null;
  const narrow = signal(query?.matches === true);
  if (query) {
    const onChange = () => narrow.set(query.matches === true);
    query.addEventListener('change', onChange);
    inject(DestroyRef).onDestroy(() => query.removeEventListener('change', onChange));
  }
  return narrow.asReadonly();
}
