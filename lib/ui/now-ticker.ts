/**
 * The shared clock's tickers: one timer per granularity, firing just after
 * each boundary (a minute, a second, local midnight), paused in a hidden tab
 * for anything finer than a minute and resynced on the way back. React's
 * `useNow` and the Angular app's `now` signal (`web/src/app/ui/now.ts`,
 * 5.0 port, phase A4) both subscribe here, so every relative time on screen
 * flips together.
 *
 * @module lib/ui/now-ticker
 */

/**
 * Granularity for anything that only changes at a day boundary — chat-list
 * dates rolling "today" → "Yesterday" → weekday. Ticks at *local* midnight,
 * not every 24 h from mount.
 */
export const DAY_GRANULARITY_MS = 86_400_000

/** Below this, ticking is suspended while the tab is hidden. */
const HIDDEN_TAB_PAUSE_BELOW_MS = 60_000

interface Ticker {
  subscribers: Set<() => void>
  timer: ReturnType<typeof setTimeout> | null
  now: number
}

const tickers = new Map<number, Ticker>()
let visibilityWired = false

/**
 * Delay until just after the next boundary of `granularityMs`. Day granularity
 * aligns to local midnight; everything else to a multiple of the granularity
 * since the epoch. The extra millisecond keeps us on the far side of the
 * boundary, so `Math.floor((now - then) / 60000)` has actually advanced.
 */
function nextBoundaryDelay(granularityMs: number, from: number): number {
  if (granularityMs === DAY_GRANULARITY_MS) {
    const midnight = new Date(from)
    midnight.setHours(24, 0, 0, 0)
    return Math.max(1, midnight.getTime() - from)
  }
  return granularityMs - (from % granularityMs) + 1
}

function isPaused(granularityMs: number): boolean {
  return (
    granularityMs < HIDDEN_TAB_PAUSE_BELOW_MS &&
    typeof document !== 'undefined' &&
    document.hidden
  )
}

/**
 * Arm the next tick, if one isn't already armed. Idempotent by design: fifty
 * chat cards mounting at once must not each tear down and re-create the shared
 * timer.
 */
function schedule(granularityMs: number, ticker: Ticker): void {
  if (ticker.timer) return
  if (ticker.subscribers.size === 0) return
  if (isPaused(granularityMs)) return

  const now = Date.now()
  ticker.timer = setTimeout(() => {
    ticker.timer = null
    ticker.now = Date.now()
    for (const notify of ticker.subscribers) notify()
    schedule(granularityMs, ticker)
  }, nextBoundaryDelay(granularityMs, now))
}

/** Drop any armed tick and arm a fresh one from the current instant. */
function reschedule(granularityMs: number, ticker: Ticker): void {
  if (ticker.timer) {
    clearTimeout(ticker.timer)
    ticker.timer = null
  }
  schedule(granularityMs, ticker)
}

/**
 * Bring every ticker back in step after the tab was hidden. Fine-grained
 * tickers were parked; coarse ones kept running but may have been throttled by
 * the browser, so both get a fresh reading and a re-armed timer.
 */
function resyncAll(): void {
  const now = Date.now()
  for (const [granularityMs, ticker] of tickers) {
    if (ticker.subscribers.size === 0) continue
    if (ticker.now !== now) {
      ticker.now = now
      for (const notify of ticker.subscribers) notify()
    }
    reschedule(granularityMs, ticker)
  }
}

function wireVisibility(): void {
  if (visibilityWired || typeof document === 'undefined') return
  visibilityWired = true
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) resyncAll()
    else {
      // Park the fine-grained tickers; coarse ones are cheap enough to leave.
      for (const [granularityMs, ticker] of tickers) {
        if (granularityMs < HIDDEN_TAB_PAUSE_BELOW_MS && ticker.timer) {
          clearTimeout(ticker.timer)
          ticker.timer = null
        }
      }
    }
  })
}

function getTicker(granularityMs: number): Ticker {
  let ticker = tickers.get(granularityMs)
  if (!ticker) {
    ticker = { subscribers: new Set(), timer: null, now: Date.now() }
    tickers.set(granularityMs, ticker)
  }
  return ticker
}

/** The ticker's current reading: the same value until it next notifies. */
export function nowSnapshot(granularityMs: number): number {
  return getTicker(granularityMs).now
}

/**
 * Subscribe to the ticker of one granularity; returns the unsubscribe. The
 * last subscriber to leave stops the timer.
 */
export function subscribeNow(granularityMs: number, onChange: () => void): () => void {
  wireVisibility()
  const ticker = getTicker(granularityMs)
  const firstSubscriber = ticker.subscribers.size === 0
  ticker.subscribers.add(onChange)
  // A ticker nobody was watching holds a stale reading; refresh it before
  // arming, so the first subscriber back isn't a minute behind. While
  // others are already subscribed the shared reading is current and must
  // not be disturbed: they would render a different instant than they
  // last committed.
  if (firstSubscriber) ticker.now = Date.now()
  schedule(granularityMs, ticker)
  return () => {
    ticker.subscribers.delete(onChange)
    if (ticker.subscribers.size === 0 && ticker.timer) {
      clearTimeout(ticker.timer)
      ticker.timer = null
    }
  }
}

/** Test seam: drop every ticker and its timer. */
export function __resetNowTickersForTests(): void {
  for (const ticker of tickers.values()) {
    if (ticker.timer) clearTimeout(ticker.timer)
  }
  tickers.clear()
}
