/**
 * The toolbar queue chips' pure logic: reading the activity snapshot, the
 * fallback poll cadence, the same-tab kick and what a chip says.
 *
 * Moved from `components/layout/queue-status-badges.tsx` (5.0 port, A6), so
 * the React chips and the Angular ones (`web/src/app/workspace/queue-status-badges.ts`)
 * run the same code. Client-safe: imports nothing but `activity-kinds`.
 *
 * @module lib/background-jobs/queue-status
 */

import { ACTIVITY_KINDS, emptyActivityCounts, type ActivityKind } from '@/lib/background-jobs/activity-kinds'

/** Custom event name for queue change notifications */
export const QUEUE_CHANGE_EVENT = 'quilltap:queue-change'

/**
 * Nudge the toolbar chips to re-read immediately.
 *
 * Optional — the chips are pushed to by the server and fall back to their own
 * heartbeat, and will notice the work regardless. Call this after an action you
 * know enqueues something, purely so the chip lights within this tab's next
 * frame instead of within a round trip.
 */
export function notifyQueueChange() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(QUEUE_CHANGE_EVENT))
  }
}

/** Fallback poll cadence while something is in flight. */
export const ACTIVE_POLL_INTERVAL = 1_500
/** Fallback poll cadence while everything is idle. */
export const IDLE_POLL_INTERVAL = 8_000
/** How long a chip keeps pulsing after between-read work is detected. */
export const PULSE_DURATION = 1_200

export type Counts = Record<ActivityKind, number>

export interface ActivityResponse {
  activeByKind?: unknown
  startedByKind?: unknown
  failedByKind?: unknown
}

export function coerceCounts(raw: unknown): Counts {
  const out = emptyActivityCounts()
  if (!raw || typeof raw !== 'object') return out
  for (const kind of ACTIVITY_KINDS) {
    const value = (raw as Record<string, unknown>)[kind]
    if (typeof value === 'number' && Number.isFinite(value)) {
      out[kind] = value
    }
  }
  return out
}

export function hasActivity(counts: Counts): boolean {
  return ACTIVITY_KINDS.some((kind) => counts[kind] > 0)
}

/**
 * What a chip says to a screen reader and in its tooltip: the plain name, then
 * the running and failed counts ("Memory: 2 running, 1 failed"). A chip with
 * nothing to report still says so ("Memory: nothing running").
 */
export function chipSummary(name: string, running: number, failed: number): string {
  const parts = [running > 0 ? `${running} running` : 'nothing running']
  if (failed > 0) parts.push(`${failed} failed`)
  return `${name}: ${parts.join(', ')}`
}
