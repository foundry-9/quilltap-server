'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { CALL_BOARD_MIN_WIDTH } from '@/lib/layout/breakpoints'

/**
 * The answer to "is there room for the Call Board?" for a measured width.
 *
 * A width of 0 (or less) is ignored and the previous answer kept: a
 * kept-alive workspace tab that is hidden measures 0, and must not fall back
 * to inline mode and lose its place.
 */
export function callBoardRoomFor(width: number, previous: boolean, minWidth = CALL_BOARD_MIN_WIDTH): boolean {
  if (!(width > 0)) return previous
  return width >= minWidth
}

/**
 * Whether the Salon's messages viewport is wide enough for the Call Board
 * (`CALL_BOARD_MIN_WIDTH`). Measures the element given to `ref` — the
 * `.qt-chat-messages-viewport` — with a `ResizeObserver`, so Document Mode's
 * split, a terminal split, a split workspace pane and a wide sidebar all
 * answer with one rule. The first answer (server and hydrating render) is
 * `false`, so nothing mismatches.
 *
 * `onBeforeChange` runs just before the answer flips, while the old layout is
 * still on screen: the caller records what to hold in place across the switch.
 */
export function useCallBoardRoom(onBeforeChange?: (next: boolean) => void): {
  ref: (node: HTMLElement | null) => void
  room: boolean
} {
  const [room, setRoom] = useState(false)
  const roomRef = useRef(false)
  const observerRef = useRef<ResizeObserver | null>(null)
  const onBeforeChangeRef = useRef(onBeforeChange)
  useEffect(() => {
    onBeforeChangeRef.current = onBeforeChange
  }, [onBeforeChange])

  const judge = useCallback((width: number) => {
    const next = callBoardRoomFor(width, roomRef.current)
    if (next === roomRef.current) return
    onBeforeChangeRef.current?.(next)
    roomRef.current = next
    setRoom(next)
  }, [])

  const ref = useCallback((node: HTMLElement | null) => {
    observerRef.current?.disconnect()
    observerRef.current = null
    if (!node) return
    if (typeof ResizeObserver === 'undefined') {
      judge(node.getBoundingClientRect().width)
      return
    }
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) judge(entry.contentRect.width)
    })
    observer.observe(node)
    observerRef.current = observer
    judge(node.getBoundingClientRect().width)
  }, [judge])

  useEffect(() => () => observerRef.current?.disconnect(), [])

  return { ref, room }
}
