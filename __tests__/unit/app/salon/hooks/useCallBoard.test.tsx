/**
 * The Call Board's room and state (#780): board mode from the messages
 * viewport's width (960 and up, a hidden tab's 0 ignored), and the fold
 * remembered across chats.
 */

import React from 'react'
import { act, render, renderHook } from '@testing-library/react'

import { callBoardRoomFor, useCallBoardRoom } from '@/app/salon/[id]/hooks/useCallBoardRoom'
import { CALL_BOARD_COLLAPSED_KEY, useCallBoard } from '@/app/salon/[id]/hooks/useCallBoard'
import { CALL_BOARD_MIN_WIDTH } from '@/lib/layout/breakpoints'

describe('callBoardRoomFor', () => {
  it('is on at the minimum width and off below it', () => {
    expect(CALL_BOARD_MIN_WIDTH).toBe(960)
    expect(callBoardRoomFor(960, false)).toBe(true)
    expect(callBoardRoomFor(959, true)).toBe(false)
  })

  it('ignores a width of 0 and keeps its last answer', () => {
    expect(callBoardRoomFor(0, true)).toBe(true)
    expect(callBoardRoomFor(0, false)).toBe(false)
  })
})

describe('useCallBoardRoom', () => {
  let observed: ((width: number) => void) | null = null
  const RealResizeObserver = globalThis.ResizeObserver

  beforeEach(() => {
    observed = null
    globalThis.ResizeObserver = class {
      private cb: ResizeObserverCallback
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb
      }
      observe() {
        observed = (width: number) =>
          this.cb([{ contentRect: { width } } as ResizeObserverEntry], this as unknown as ResizeObserver)
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
  })
  afterEach(() => {
    globalThis.ResizeObserver = RealResizeObserver
  })

  function Probe({ onRoom }: { onRoom: (room: boolean) => void }) {
    const { ref, room } = useCallBoardRoom()
    onRoom(room)
    return <div ref={ref} />
  }

  it('answers from the measured width, and holds through a hidden tab', () => {
    const seen: boolean[] = []
    render(<Probe onRoom={room => seen.push(room)} />)
    expect(seen.at(-1)).toBe(false)
    act(() => observed!(1200))
    expect(seen.at(-1)).toBe(true)
    act(() => observed!(0))
    expect(seen.at(-1)).toBe(true)
    act(() => observed!(700))
    expect(seen.at(-1)).toBe(false)
  })
})

describe('useCallBoard', () => {
  beforeEach(() => window.localStorage.clear())

  it('stores the fold for every chat', () => {
    const scrollerRef = { current: null }
    const { result } = renderHook(() => useCallBoard({ scrollerRef, messages: [] }))
    expect(result.current.collapsed).toBe(false)
    act(() => result.current.toggleCollapsed())
    expect(result.current.collapsed).toBe(true)
    expect(window.localStorage.getItem(CALL_BOARD_COLLAPSED_KEY)).toBe('true')
  })

  it('reads an open entry whose message is gone as closed', () => {
    const scrollerRef = { current: null }
    const message = { id: 'n1', role: 'ASSISTANT', content: '', createdAt: '', systemSender: 'host' } as never
    const { result, rerender } = renderHook(
      ({ messages }) => useCallBoard({ scrollerRef, messages }),
      { initialProps: { messages: [message] } },
    )
    act(() => result.current.revealNotice('n1', 'm2'))
    expect(result.current.openNoticeId).toBe('n1')
    expect(result.current.uncapped.has('m2')).toBe(true)
    rerender({ messages: [] })
    expect(result.current.openNoticeId).toBeNull()
  })
})
