'use client'

/**
 * Queue Status Badges
 *
 * The compact chip group in the page toolbar — "Mem", "Emb", "Sum", "Dgr",
 * "Img" — reporting how much work of each kind is in flight right now, and
 * whether any of its jobs failed and waits to be retried.
 *
 * Each chip is a button. Its visible text is the short label and the count;
 * its tooltip (which also opens on keyboard focus) uses the plain name from
 * `ACTIVITY_CHIPS` ("Memory: 2 running, 1 failed"), and its accessible name is
 * the visible text followed by that sentence ("Mem 2, Memory: 2 running, 1
 * failed"), so the name contains what is shown (WCAG 2.5.3). A
 * chip with failures adds `qt-queue-badge-failed` and an alert icon. A click
 * opens the Tasks Queue filtered to the chip's kind, through
 * `useWorkspaceNavigate`, so a streaming Salon is never torn down.
 *
 * What a chip counts is defined once, server-side and client-side alike, in
 * `lib/background-jobs/activity-kinds`: active `background_jobs` rows mapped to
 * their kind, plus non-job work registered with the activity registry (the
 * inline image tool, the Concierge classifier, live embedding calls). A chip is
 * lit for the entire span of the work it names, from the first token of prompt
 * crafting through to the result landing.
 *
 * How the counts arrive:
 * - **Push, normally.** The server publishes a `jobs` hint from every queue
 *   chokepoint — enqueue, claim, complete, fail, cancel, and both edges of an
 *   activity span — and the realtime provider invalidates this query. The bus
 *   coalesces, so a thousand-job reindex is a stream of hints the chips can
 *   actually keep up with.
 * - **Polling, as the fallback.** While the socket is down the original
 *   adaptive heartbeat comes back: a fast tick while something is in flight, a
 *   slow one while everything is idle. A dropped connection costs latency, not
 *   correctness.
 * - `notifyQueueChange()` remains as an instant same-tab kick after a
 *   known-enqueuing action, but nothing depends on it any more.
 *
 * Work that starts and finishes between two reads would otherwise be invisible,
 * so the API also returns a monotonic `startedByKind` counter; a chip that has
 * advanced since the previous read pulses even if its live count is back to
 * zero. That stays exactly as it was — it is the missed-event insurance this
 * design wants, push or no push.
 *
 * @module components/layout/queue-status-badges
 */

import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import { useRealtimeConnected } from '@/hooks/useRealtime'
import { useWorkspaceNavigate } from '@/components/workspace/useWorkspaceNavigate'
import { Tooltip } from '@/components/ui/Tooltip'
import { Icon } from '@/components/ui/icon'
import { tasksQueueHref } from '@/lib/settings/hrefs'
import { ACTIVITY_CHIPS, ACTIVITY_KINDS, type ActivityKind } from '@/lib/background-jobs/activity-kinds'
import {
  ACTIVE_POLL_INTERVAL,
  IDLE_POLL_INTERVAL,
  PULSE_DURATION,
  QUEUE_CHANGE_EVENT,
  chipSummary,
  coerceCounts,
  hasActivity,
  notifyQueueChange,
  type ActivityResponse,
  type Counts,
} from '@/lib/background-jobs/queue-status'

export { chipSummary, notifyQueueChange }

/**
 * Read the activity snapshot — pushed while the socket is up, polled on the
 * old adaptive cadence while it is down — and report both live counts and the
 * kinds that blipped between reads.
 */
function useActivitySnapshot(): { counts: Counts; failed: Counts; pulsing: Set<ActivityKind> } {
  const queryClient = useQueryClient()
  const [pulsing, setPulsing] = useState<Set<ActivityKind>>(() => new Set())
  const previousStartedRef = useRef<Counts | null>(null)
  const pulseTimersRef = useRef(new Map<ActivityKind, ReturnType<typeof setTimeout>>())

  const connected = useRealtimeConnected()

  const { data } = useQuery({
    queryKey: queryKeys.system.jobs,
    queryFn: ({ signal }) =>
      apiFetch<ActivityResponse>('/api/v1/system/jobs', { signal, cache: 'no-store' }),
    // Counts are a live readout; a cached one is worse than none.
    staleTime: 0,
    // The old adaptive heartbeat, kept whole but gated. Reading the cadence off
    // the query's own last response is what lets it stay adaptive without a
    // second timer racing the first.
    refetchInterval: connected
      ? false
      : (query) =>
          hasActivity(coerceCounts(query.state.data?.activeByKind))
            ? ACTIVE_POLL_INTERVAL
            : IDLE_POLL_INTERVAL,
    // Keep the last good snapshot on a transient error rather than blanking
    // every chip, matching the old fetch-returns-null behaviour.
    retry: false,
  })

  const counts = coerceCounts(data?.activeByKind)
  const failed = coerceCounts(data?.failedByKind)
  const started = coerceCounts(data?.startedByKind)

  // A kind whose monotonic completed-span counter advanced did work since the
  // last read — pulse it even though the work has already finished. The counter
  // resets when the server restarts, so a decrease is a fresh baseline rather
  // than a blip.
  useEffect(() => {
    if (!data) return
    const previous = previousStartedRef.current
    previousStartedRef.current = started
    if (!previous) return

    const blipped = ACTIVITY_KINDS.filter((kind) => started[kind] > previous[kind])
    if (blipped.length === 0) return

    setPulsing((prev) => {
      const next = new Set(prev)
      for (const kind of blipped) next.add(kind)
      return next
    })

    const timers = pulseTimersRef.current
    for (const kind of blipped) {
      const existing = timers.get(kind)
      if (existing) clearTimeout(existing)
      timers.set(
        kind,
        setTimeout(() => {
          timers.delete(kind)
          setPulsing((prev) => {
            if (!prev.has(kind)) return prev
            const next = new Set(prev)
            next.delete(kind)
            return next
          })
        }, PULSE_DURATION)
      )
    }
    // `started` is derived fresh each render; `data` identity is the real signal.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- started is recomputed every render; data identity is the real change signal
  }, [data])

  // Clear any pulse timers still running when the toolbar unmounts.
  useEffect(() => {
    const timers = pulseTimersRef.current
    return () => {
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
    }
  }, [])

  // Same-tab zero-latency kick, unchanged in spirit: an action that just
  // enqueued something invalidates instead of driving a bespoke re-poll.
  useEffect(() => {
    const handleQueueChange = () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.system.jobs })
    }
    window.addEventListener(QUEUE_CHANGE_EVENT, handleQueueChange)
    return () => window.removeEventListener(QUEUE_CHANGE_EVENT, handleQueueChange)
  }, [queryClient])

  return { counts, failed, pulsing }
}

/**
 * Queue Status Badges component
 *
 * Renders the chip group. Chips dim when idle, pulse when work passed through
 * between two reads, and carry an alert icon while any of their jobs failed.
 */
export function QueueStatusBadges() {
  const { counts, failed, pulsing } = useActivitySnapshot()
  const navigate = useWorkspaceNavigate()

  return (
    <div className="qt-queue-badge-group" role="group" aria-label="Background activity">
      {ACTIVITY_CHIPS.map((chip) => {
        const count = counts[chip.kind]
        const failures = failed[chip.kind]
        const isIdle = count === 0
        const isPulsing = pulsing.has(chip.kind)
        const summary = chipSummary(chip.name, count, failures)

        return (
          <Tooltip
            key={chip.kind}
            placement="bottom"
            content={
              <>
                <p className="qt-tooltip-title">{summary}</p>
                <p>{chip.title}</p>
                <p className="qt-tooltip-hint">Opens the Tasks Queue, showing only this kind of work.</p>
              </>
            }
          >
            <button
              type="button"
              data-kind={chip.kind}
              className={[
                chip.badgeClass,
                isIdle ? 'qt-queue-badge-idle' : '',
                isPulsing ? 'qt-queue-badge-pulse' : '',
                failures > 0 ? 'qt-queue-badge-failed' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              aria-label={`${chip.label} ${count}, ${summary}`}
              onClick={() => navigate(tasksQueueHref(chip.kind))}
            >
              <span aria-hidden="true">{chip.label}</span>{' '}
              <span aria-hidden="true">{count}</span>
              {failures > 0 && <Icon name="alert-triangle" className="qt-queue-badge-failed-icon" />}
            </button>
          </Tooltip>
        )
      })}
    </div>
  )
}
