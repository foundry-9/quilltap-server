'use client'

/**
 * The Green Room's state in the Salon — what the opening (or a narrated join)
 * has said so far, folded from `greenRoom` stream frames.
 *
 * Each opening or watched join is one *room*. The newest room is pinned above
 * the transcript while it is live; the operator may close it, which **docks**
 * it: the room then sits in the transcript as a collapsed card at the point
 * where its part of the conversation began, and scrolls with everything else.
 * Starting a new room docks the one before it, so earlier records are kept in
 * their places for the rest of the session.
 *
 * Purely client-side: none of this is persisted, and none of it reaches a
 * model.
 *
 * @module app/salon/[id]/hooks/useGreenRoom
 */

import { useCallback, useMemo, useReducer } from 'react'
import type { GreenRoomEvent } from '@/lib/chat/stream-frames'
import { greenRoomReducer, NO_GREEN_ROOMS } from '@/lib/ui/salon/green-room'

// The rooms and their reducer moved to `lib/ui/salon/green-room.ts`, which the Angular Salon shares (5.0 port).
export * from '@/lib/ui/salon/green-room'

/** The Green Room's rooms and the things that change them. */
export function useGreenRoom() {
  const [state, dispatch] = useReducer(greenRoomReducer, NO_GREEN_ROOMS)
  const begin = useCallback(
    (title: string, priorMessageIds: string[] = []) => dispatch({ type: 'begin', title, priorMessageIds }),
    [],
  )
  const onEvent = useCallback((event: GreenRoomEvent) => dispatch({ type: 'event', event }), [])
  const end = useCallback(() => dispatch({ type: 'end' }), [])
  const dock = useCallback((id: string) => dispatch({ type: 'dock', id }), [])
  const toggle = useCallback((id: string) => dispatch({ type: 'toggle', id }), [])

  const { pinned, docked } = useMemo(() => {
    const last = state.rooms[state.rooms.length - 1]
    return {
      pinned: last && !last.docked ? last : null,
      docked: state.rooms.filter((r) => r.docked),
    }
  }, [state.rooms])

  return { pinned, docked, begin, onEvent, end, dock, toggle }
}
