'use client'

/**
 * useNow — the shared clock
 *
 * Relative timestamps ("4m ago", "Yesterday") go stale for a reason that has
 * nothing to do with the server: the *client's* clock advanced. Before this
 * hook, nothing in the interface ticked — a "3m ago" only ever changed when
 * some unrelated state happened to re-render the component around it, so a
 * chat card could sit at "Just now" for an hour.
 *
 * Design notes:
 *   - **One timer per granularity, not one per component.** Every component
 *     asking for 60 000 ms shares a single `setTimeout` chain and a single
 *     subscriber set. Fifty chat cards cost one timer.
 *   - **Boundary-aligned ticks.** The timer fires just *after* each minute (or
 *     second, or local midnight) boundary rather than 60 s after whenever the
 *     first subscriber mounted, so every "4m ago" on screen flips to "5m ago"
 *     together instead of drifting apart.
 *   - **Inert on the server.** Backed by `useSyncExternalStore`, whose
 *     `subscribe` never runs during SSR; the server snapshot is a plain
 *     `Date.now()`, exactly what the formatters read before this hook existed.
 *   - **Hidden tabs don't get fine-grained ticks.** Anything finer than a
 *     minute pauses while `document.hidden`, and resyncs on the way back so
 *     the first visible frame is already correct.
 *
 * @module hooks/useNow
 */

import { useMemo, useSyncExternalStore } from 'react'

import { DAY_GRANULARITY_MS, __resetNowTickersForTests, nowSnapshot, subscribeNow } from '@/lib/ui/now-ticker'

// The tickers (one timer per granularity, boundary-aligned, paused in a hidden
// tab) live in `lib/ui/now-ticker.ts`, shared with the Angular app (5.0 port,
// phase A4).
export { DAY_GRANULARITY_MS, __resetNowTickersForTests }

/**
 * Subscribe to a shared, boundary-aligned clock.
 *
 * @param granularityMs How often the value may change — `60_000` for "m ago"
 *   readouts, `1_000` for second-resolution ones, {@link DAY_GRANULARITY_MS}
 *   for calendar-day rollovers.
 * @param enabled Pass `false` to freeze the value and stop subscribing at all.
 *   Hooks can't be called conditionally, so this is how a component that only
 *   *sometimes* needs a fast tick (a badge with a time budget, say) avoids
 *   re-rendering every second the rest of the time.
 * @returns The current epoch milliseconds, changing only on a tick.
 *
 * @example
 * const now = useNow(60_000)
 * return <span>{formatRelativeDate(task.createdAt, now)}</span>
 */
export function useNow(granularityMs = 60_000, enabled = true): number {
  const store = useMemo(() => {
    if (!enabled) {
      // Read the shared ticker without subscribing: a pure snapshot that simply
      // stops advancing on our account. Never `Date.now()` here — `getSnapshot`
      // must return the same value until it notifies, or React re-renders on
      // every read.
      return {
        subscribe: () => () => {},
        getSnapshot: () => nowSnapshot(granularityMs),
      }
    }
    return {
      subscribe: (onStoreChange: () => void) => subscribeNow(granularityMs, onStoreChange),
      getSnapshot: () => nowSnapshot(granularityMs),
    }
  }, [granularityMs, enabled])

  return useSyncExternalStore(store.subscribe, store.getSnapshot, () => Date.now())
}
