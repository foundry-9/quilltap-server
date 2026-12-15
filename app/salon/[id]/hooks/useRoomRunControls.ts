'use client'

/**
 * The run controls an autonomous room offers in the composer's place (#670).
 *
 * Reads the room's run state from the shared autonomous-rooms list — the same
 * query the toolbar badges and the Settings card read, pushed by the
 * `autonomousRooms` realtime topic — so a click here, on a badge or in the
 * card moves all three at once through `useAutonomousRoomAction`'s optimistic
 * patch. The chat's own `runState` stands in until the list has loaded.
 *
 * @module app/salon/[id]/hooks/useRoomRunControls
 */

import { useCallback } from 'react'
import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import { useRealtimeRefetchInterval } from '@/hooks/useRealtime'
import { useAutonomousRoomAction, type AutonomousRoomActionVerb } from '@/hooks/useAutonomousRoomAction'
import type { AutonomousRoomListResponse, AutonomousRoomRow } from '@/lib/api/contract/responses/system'

/** Fallback poll cadence while the realtime socket is down (as the badges). */
const ROOMS_POLL_INTERVAL_MS = 5_000

export interface RoomRunControls {
  runState: AutonomousRoomRow['runState']
  runStateMessage: string | null
  busy: boolean
  run: (verb: AutonomousRoomActionVerb) => Promise<void>
}

export function useRoomRunControls(
  chatId: string,
  enabled: boolean,
  fallback: { runState?: AutonomousRoomRow['runState'] | null; runStateMessage?: string | null } | null | undefined,
): RoomRunControls {
  const refetchInterval = useRealtimeRefetchInterval(ROOMS_POLL_INTERVAL_MS)
  const { data } = useQuery({
    queryKey: queryKeys.system.autonomousRooms,
    queryFn: ({ signal }) => apiFetch<AutonomousRoomListResponse>('/api/v1/system/autonomous-rooms', { signal }),
    enabled,
    refetchInterval: enabled ? refetchInterval : false,
  })
  const { run: runRoomAction, busyChatId } = useAutonomousRoomAction('Autonomous-room action failed')
  const row = data?.rooms.find((r) => r.id === chatId)

  const run = useCallback((verb: AutonomousRoomActionVerb) => runRoomAction(chatId, verb), [runRoomAction, chatId])

  return {
    runState: row ? row.runState : (fallback?.runState ?? null),
    runStateMessage: row ? row.runStateMessage : (fallback?.runStateMessage ?? null),
    busy: busyChatId === chatId,
    run,
  }
}
