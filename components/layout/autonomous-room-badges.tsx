'use client'

/**
 * Autonomous Room Badges
 *
 * Compact handles in the page toolbar — one per autonomous chat that is
 * currently idle, paused, or running. Each badge abbreviates the chat
 * title (and the parent project, if any), shows a single budget-remaining
 * readout, and exposes an inline play/pause button.
 *
 * Polling mirrors the queue-status badges and the Settings → System
 * management list: 5s. A shared 1s clock (`useNow`) refreshes the time readout
 * between polls for running, time-budgeted rooms — that readout drifts because
 * the *client's* clock advances, so it never involves the server.
 *
 * @module components/layout/autonomous-room-badges
 */

import { Icon } from '@/components/ui/icon'
import { useNow } from '@/hooks/useNow'
import { useRealtimeRefetchInterval } from '@/hooks/useRealtime'
import { useAutonomousRoomAction } from '@/hooks/useAutonomousRoomAction'
import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import type { AutonomousRoomListResponse, AutonomousRoomRow } from '@/lib/api/contract/responses/system'
import { buildLabel, buildTooltip, selectBudgetReadout } from '@/lib/chat/autonomous-room-readout'

const POLL_INTERVAL_MS = 5_000
const TICK_INTERVAL_MS = 1_000


export function AutonomousRoomBadges() {
  const { data } = useQuery({
    queryKey: queryKeys.system.autonomousRooms,
    queryFn: ({ signal }) =>
      apiFetch<AutonomousRoomListResponse>('/api/v1/system/autonomous-rooms', { signal, cache: 'no-store' }),
    // Pushed by the `autonomousRooms` topic; the 5 s poll is the fallback
    // for a dropped socket.
    refetchInterval: useRealtimeRefetchInterval(POLL_INTERVAL_MS),
  })
  // Optimistic toggle: patch the cached run state immediately, roll back on
  // error, revalidate on settle. Shared with the Settings → System management
  // card — see hooks/useAutonomousRoomAction.
  const { run: runRoomAction, busyChatId } = useAutonomousRoomAction('Autonomous-room badge action failed')

  const rooms = (data?.rooms ?? []).filter(
    (r) => r.runState === 'idle' || r.runState === 'running' || r.runState === 'paused',
  )

  const hasTimeBudgetedRunning = rooms.some(
    (r) => r.runState === 'running' && r.budgetMaxWallClockMs != null,
  )

  // Only a running, time-budgeted room needs a second hand; everything else
  // reads a frozen snapshot and costs no re-renders at all.
  const nowMs = useNow(TICK_INTERVAL_MS, hasTimeBudgetedRunning)

  if (rooms.length === 0) return null

  const handleToggle = async (room: AutonomousRoomRow, e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    const isRunning = room.runState === 'running'
    const verb: 'pause' | 'resume' | 'start' = isRunning
      ? 'pause'
      : room.runState === 'paused'
      ? 'resume'
      : 'start'
    // The server flips the run state synchronously (start/resume → running,
    // pause → paused), so we can reflect it optimistically the instant the
    // button is clicked instead of waiting for the POST + revalidation
    // round-trip — which can lag when the server is busy running a turn.
    await runRoomAction(room.id, verb)
  }

  return (
    <div className="qt-autonomous-badge-group">
      {rooms.map((room) => {
        const isRunning = room.runState === 'running'
        const readout = selectBudgetReadout(room, nowMs)
        const label = buildLabel(room)
        const verbLabel = isRunning ? 'Pause' : room.runState === 'paused' ? 'Resume' : 'Start'
        const tooltip = buildTooltip(room, readout)
        const colorClass = isRunning
          ? 'qt-autonomous-badge-running'
          : 'qt-autonomous-badge-idle'
        return (
          <div key={room.id} className={`qt-autonomous-badge ${colorClass}`} title={tooltip}>
            <a href={`/salon/${room.id}`} className="qt-autonomous-badge-link">
              <span>{label}</span>
              {readout && <span>{readout.label}</span>}
            </a>
            <button
              type="button"
              className="qt-autonomous-badge-button"
              onClick={(e) => handleToggle(room, e)}
              disabled={busyChatId === room.id}
              aria-label={`${verbLabel} ${label}`}
              title={verbLabel}
            >
              {isRunning ? <Icon name="pause" className="w-2.5 h-2.5" /> : <Icon name="play" className="w-2.5 h-2.5" />}
            </button>
          </div>
        )
      })}
    </div>
  )
}
