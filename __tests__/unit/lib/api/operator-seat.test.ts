/**
 * @jest-environment node
 *
 * The seatless-chat guard (#671): in an ordinary chat where the operator plays
 * nobody, a post in their voice is refused with 409 OPERATOR_SEAT_REQUIRED. A
 * taken-over seat counts as a seat; an autonomous room is not an ordinary chat;
 * removed and absent seats never count.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  logger.child = () => logger
  return { logger }
})

import { OPERATOR_SEAT_REQUIRED, refuseSeatlessOperatorPost } from '@/lib/api/operator-seat'
import { isSeatlessOrdinaryChat, operatorHasSeat } from '@/lib/schemas/chat.types'

const llm = (id: string, status = 'active') => ({ id, controlledBy: 'llm' as const, status: status as never })
const played = (id: string, status = 'active') => ({ id, controlledBy: 'user' as const, status: status as never })

describe('operatorHasSeat', () => {
  it('is true for a present played seat', () => {
    expect(operatorHasSeat({ participants: [llm('a'), played('b')] })).toBe(true)
  })

  it('is true for a taken-over seat', () => {
    expect(operatorHasSeat({ participants: [llm('a'), llm('b')], impersonatingParticipantIds: ['b'] })).toBe(true)
  })

  it('is false when the only played seat is removed or absent', () => {
    expect(operatorHasSeat({ participants: [llm('a'), played('b', 'removed')] })).toBe(false)
    expect(operatorHasSeat({ participants: [llm('a'), played('b', 'absent')] })).toBe(false)
  })

  it('is false when nobody is played', () => {
    expect(operatorHasSeat({ participants: [llm('a'), llm('b')] })).toBe(false)
  })
})

describe('isSeatlessOrdinaryChat', () => {
  const nobody = { participants: [llm('a'), llm('b')] }

  it('is true for an ordinary chat with nobody played, typed or not', () => {
    expect(isSeatlessOrdinaryChat({ ...nobody, chatType: 'salon' })).toBe(true)
    expect(isSeatlessOrdinaryChat({ ...nobody, chatType: null })).toBe(true)
  })

  it('is false for an autonomous room and for the help-like chats', () => {
    for (const chatType of ['autonomous', 'help', 'brahma', 'calliope']) {
      expect(isSeatlessOrdinaryChat({ ...nobody, chatType })).toBe(false)
    }
  })
})

describe('refuseSeatlessOperatorPost', () => {
  it('refuses with 409 and the stable code in a seatless ordinary chat', async () => {
    const res = refuseSeatlessOperatorPost({ id: 'c1', chatType: 'salon', participants: [llm('a')] }, 'message')
    expect(res?.status).toBe(409)
    const body = await res!.json()
    expect(body.code).toBe(OPERATOR_SEAT_REQUIRED)
    expect(body.error).toMatch(/Take over a character or add one you play/)
  })

  it('lets a post through when the operator has a seat, or in an autonomous room', () => {
    expect(refuseSeatlessOperatorPost({ id: 'c1', chatType: 'salon', participants: [llm('a'), played('b')] }, 'inform')).toBeNull()
    expect(refuseSeatlessOperatorPost({ id: 'c2', chatType: 'autonomous', participants: [llm('a'), llm('b')] }, 'inform')).toBeNull()
  })
})
