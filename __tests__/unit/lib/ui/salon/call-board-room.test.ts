/**
 * `callBoardRoomFor` (`lib/ui/salon/call-board`); `CALL_BOARD_MIN_WIDTH`
 * (`lib/layout/breakpoints`).
 */

import { callBoardRoomFor } from '@/lib/ui/salon/call-board'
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
