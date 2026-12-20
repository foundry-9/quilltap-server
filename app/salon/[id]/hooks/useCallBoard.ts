'use client'

import { useCallback, useMemo, useState } from 'react'
import { booleanCodec, usePersistentState } from '@/hooks/usePersistentState'
import type { Message } from '@/components/chat/types'
import { useCallBoardRoom } from './useCallBoardRoom'

/** Where the folded / displayed choice is kept: one setting for every chat. */
export const CALL_BOARD_COLLAPSED_KEY = 'quilltap.salon-call-board.collapsed'

/** How many frames the scroll correction keeps checking after a change. */
const KEEP_IN_PLACE_FRAMES = 6

/**
 * The switch between inline and board mode comes with a resize that reflows
 * every mounted row, and the virtualizer re-measures them over many frames:
 * hold the row under the eye for longer (about half a second).
 */
const MODE_SWITCH_FRAMES = 30

/**
 * Hold an element where it is on screen across a change that moves what is
 * above it (an entry opening or closing, the Call Board folding, the switch
 * between board and inline mode). Records the element's top, makes the change,
 * then — once React has committed and the virtualizer has re-measured the rows
 * — adds the drift to the scroller's `scrollTop`. It keeps checking for a few
 * frames, because rows are measured on a microtask and through a
 * `ResizeObserver`, not in the same frame.
 *
 * `find` is asked again on every frame, so the element may be replaced (a row
 * re-keyed by a mode switch) as long as `find` can name its successor.
 *
 * This never scrolls to the bottom and never counts as new content: the
 * auto-scroll hook sees only an ordinary scroll, so a reader still at the
 * bottom goes on following a stream and one who is not stops, as for a
 * manual scroll.
 */
export function keepInPlace(
  scroller: HTMLElement | null,
  find: () => HTMLElement | null,
  change: () => void,
  frames: number = KEEP_IN_PLACE_FRAMES,
): void {
  const before = scroller ? find() : null
  if (!scroller || !before) {
    change()
    return
  }
  const top = before.getBoundingClientRect().top
  change()
  if (typeof requestAnimationFrame === 'undefined') return
  let frame = 0
  const settle = () => {
    const element = find()
    if (element?.isConnected) {
      const drift = element.getBoundingClientRect().top - top
      if (Math.abs(drift) > 0.5) scroller.scrollTop += drift
    }
    if (++frame < frames) requestAnimationFrame(settle)
  }
  requestAnimationFrame(settle)
}

/** A message row in the chat column (not a notice on the Call Board, not a chip). */
function isChatColumnRow(element: Element): boolean {
  return !element.closest('.qt-call-board-cell, .qt-chat-announcement-group')
}

/**
 * The id of the first message row in the chat column whose bottom is below
 * the scroller's top edge: what the reader's eye is on.
 */
export function firstVisibleMessageId(scroller: HTMLElement): string | null {
  const top = scroller.getBoundingClientRect().top
  for (const element of scroller.querySelectorAll<HTMLElement>('[data-message-id]')) {
    if (!isChatColumnRow(element)) continue
    if (element.getBoundingClientRect().bottom > top) return element.dataset.messageId ?? null
  }
  return null
}

/** Find the chat-column row for a message id. */
function findMessageRow(scroller: HTMLElement, messageId: string): HTMLElement | null {
  for (const element of scroller.querySelectorAll<HTMLElement>(`[data-message-id="${CSS.escape(messageId)}"]`)) {
    if (isChatColumnRow(element)) return element
  }
  return null
}

/** Hold the first visible message row in place across `change`. */
function keepFirstVisibleRowInPlace(scroller: HTMLElement | null, change: () => void): void {
  const messageId = scroller ? firstVisibleMessageId(scroller) : null
  if (!scroller || !messageId) {
    change()
    return
  }
  keepInPlace(scroller, () => findMessageRow(scroller, messageId), change)
}

/** The virtual row an element is drawn in (it keeps its node while its item keeps its key). */
function virtualRowOf(element: HTMLElement): HTMLElement {
  return element.closest<HTMLElement>('[data-index]') ?? element
}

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
