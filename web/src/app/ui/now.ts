import { DestroyRef, effect, inject, signal, untracked, type Signal } from '@angular/core';

import { DAY_GRANULARITY_MS, __resetNowTickersForTests, nowSnapshot, subscribeNow } from '@/lib/ui/now-ticker';

// The tickers (one timer per granularity, boundary-aligned, paused in a hidden
// tab) live in `lib/ui/now-ticker.ts`, shared with the React UI.
export { DAY_GRANULARITY_MS, __resetNowTickersForTests };

/**
 * The shared clock: the port of `useNow` (`hooks/useNow.ts`).
 *
 * Relative timestamps ("4m ago", "Yesterday") go stale for a reason that has
 * nothing to do with the server: the *client's* clock advanced. Nothing else
 * in the interface ticks, so without this a chat card could sit at "Just now"
 * for an hour.
 *
 * - **One timer per granularity, not one per component.** Every caller asking
 *   for 60 000 ms shares one timer. Fifty chat cards cost one timer.
 * - **Boundary-aligned ticks.** The timer fires just *after* each minute (or
 *   second, or local midnight) boundary, so every "4m ago" on screen flips to
 *   "5m ago" together instead of drifting apart.
 * - **Hidden tabs don't get fine-grained ticks.** Anything finer than a minute
 *   pauses while the tab is hidden, and resyncs on the way back.
 *
 * @param granularityMs How often the value may change: `60_000` for "m ago"
 *   readouts, `1_000` for second-resolution ones, {@link DAY_GRANULARITY_MS}
 *   for calendar-day rollovers.
 * @param enabled `false` freezes the value and subscribes to nothing. Pass a
 *   function (a signal) for a caller that only *sometimes* needs a fast tick
 *   (a badge with a time budget, say), so it is not redrawn every second the
 *   rest of the time.
 * @returns The current epoch milliseconds, changing only on a tick.
 *
 * Call it in an injection context; the subscription goes with the injector.
 *
 * @example
 * protected readonly now = now(60_000);
 * // template: <span>{{ formatRelativeDate(task().createdAt, now()) }}</span>
 */
export function now(granularityMs = 60_000, enabled: boolean | (() => boolean) = true): Signal<number> {
  const value = signal(nowSnapshot(granularityMs));
  let unsubscribe: (() => void) | null = null;

  const follow = (on: boolean) => {
    if (on && !unsubscribe) {
      unsubscribe = subscribeNow(granularityMs, () => value.set(nowSnapshot(granularityMs)));
      // The first subscriber back refreshes the ticker's reading.
      value.set(nowSnapshot(granularityMs));
    } else if (!on && unsubscribe) {
      unsubscribe();
      unsubscribe = null;
    }
  };

  if (typeof enabled === 'function') {
    follow(untracked(enabled));
    effect(() => {
      const on = enabled();
      untracked(() => follow(on));
    });
  } else {
    follow(enabled);
  }
  inject(DestroyRef).onDestroy(() => follow(false));

  return value.asReadonly();
}
