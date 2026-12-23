'use client'

import { useCallback, useMemo, useState } from 'react'
import { booleanCodec, usePersistentState } from '@/hooks/usePersistentState'
import type { Message } from '@/components/chat/types'
import {
  CALL_BOARD_COLLAPSED_KEY,
  MODE_SWITCH_FRAMES,
  findMessageRow,
  firstVisibleMessageId,
  keepFirstVisibleRowInPlace,
  keepInPlace,
  virtualRowOf,
} from '@/lib/ui/salon/call-board'
import { useCallBoardRoom } from './useCallBoardRoom'

export { CALL_BOARD_COLLAPSED_KEY, firstVisibleMessageId, keepInPlace }

export interface CallBoardController {
  /** Give to the messages viewport (`.qt-chat-messages-viewport`): it is what is measured. */
  viewportRef: (node: HTMLElement | null) => void
  /** The chat is wide enough: the Call Board is in use (displayed or folded). */
  boardMode: boolean
  /** Folded to a thin strip. Remembered across chats and visits. */
  collapsed: boolean
  /** The one open entry, or null. */
  openNoticeId: string | null
  /** Anchor item ids whose stacks show every notice. */
  uncapped: ReadonlySet<string>
  /** Open a closed entry (closing the open one) or close the open one; the pressed header stays put. */
  toggleNotice: (noticeId: string, header: HTMLElement) => void
  /** Show a capped stack in full, or cap it again; the stack's row stays put. */
  toggleUncapped: (anchorId: string, control: HTMLElement) => void
  /** Fold the Call Board away or show it again; the row under the eye stays put. */
  toggleCollapsed: () => void
  /** A pip was pressed: display the Call Board, keeping that row where it is. */
  showBoardAt: (control: HTMLElement) => void
  /** A reveal (search, `?msg=`) of a notice: display the board, uncap its stack, open it. */
  revealNotice: (noticeId: string, anchorId: string) => void
}

/**
 * The Call Board's state: whether there is room for it, whether it is folded,
 * which entry is open and which stacks are uncapped. Every change that moves
 * rows holds the pressed control (or the row under the eye) in place through
 * {@link keepInPlace}.
 */
export function useCallBoard({
  scrollerRef,
  messages,
}: {
  /** The scrolling `.qt-chat-messages`. */
  scrollerRef: React.RefObject<HTMLDivElement | null>
  /** The messages on the page; an open entry whose message is gone reads as closed. */
  messages: Message[]
}): CallBoardController {
  const onBeforeRoomChange = useCallback(() => {
    // Hold the row under the eye across the switch between inline and board
    // mode: the render-items, their keys and their heights all change.
    const scroller = scrollerRef.current
    const messageId = scroller ? firstVisibleMessageId(scroller) : null
    if (!scroller || !messageId) return
    keepInPlace(scroller, () => findMessageRow(scroller, messageId), () => {}, MODE_SWITCH_FRAMES)
  }, [scrollerRef])
  const { ref: viewportRef, room } = useCallBoardRoom(onBeforeRoomChange)
  const [collapsed, setCollapsed] = usePersistentState(CALL_BOARD_COLLAPSED_KEY, false, booleanCodec)
  const [openNoticeIdState, setOpenNoticeId] = useState<string | null>(null)
  const [uncapped, setUncapped] = useState<ReadonlySet<string>>(() => new Set())

  // Deleting the open notice closes it: an id no longer on the page is no open entry.
  const openNoticeId = useMemo(
    () => (openNoticeIdState && messages.some(m => m.id === openNoticeIdState) ? openNoticeIdState : null),
    [openNoticeIdState, messages],
  )

  const toggleNotice = useCallback((noticeId: string, header: HTMLElement) => {
    keepInPlace(scrollerRef.current, () => (header.isConnected ? header : null), () => {
      setOpenNoticeId(prev => (prev === noticeId ? null : noticeId))
    })
  }, [scrollerRef])

  const toggleUncapped = useCallback((anchorId: string, control: HTMLElement) => {
    const row = virtualRowOf(control)
    keepInPlace(scrollerRef.current, () => (row.isConnected ? row : null), () => {
      setUncapped(prev => {
        const next = new Set(prev)
        if (next.has(anchorId)) next.delete(anchorId)
        else next.add(anchorId)
        return next
      })
    })
  }, [scrollerRef])

  const toggleCollapsed = useCallback(() => {
    keepFirstVisibleRowInPlace(scrollerRef.current, () => setCollapsed(prev => !prev))
  }, [scrollerRef, setCollapsed])

  const showBoardAt = useCallback((control: HTMLElement) => {
    const row = virtualRowOf(control)
    keepInPlace(scrollerRef.current, () => (row.isConnected ? row : null), () => setCollapsed(false))
  }, [scrollerRef, setCollapsed])

  const revealNotice = useCallback((noticeId: string, anchorId: string) => {
    setCollapsed(false)
    setUncapped(prev => (prev.has(anchorId) ? prev : new Set(prev).add(anchorId)))
    setOpenNoticeId(noticeId)
  }, [setCollapsed])

  return {
    viewportRef,
    boardMode: room,
    collapsed,
    openNoticeId,
    uncapped,
    toggleNotice,
    toggleUncapped,
    toggleCollapsed,
    showBoardAt,
    revealNotice,
  }
}
