/** How each turn action is asked for, and how the answer is laid over the turn state on screen. */

import type { TurnState } from '@/lib/chat/turn-manager/types'
import { applyServerResponse, callTurnAction, type TurnActionResponse } from '@/lib/ui/salon/turn-actions'

const realFetch = global.fetch
const fetcher = jest.fn()

beforeEach(() => {
  fetcher.mockReset().mockResolvedValue({ ok: true, status: 200, json: async () => ({ success: true }) })
  global.fetch = fetcher as unknown as typeof fetch
  jest.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  global.fetch = realFetch
  jest.restoreAllMocks()
})

describe('callTurnAction', () => {
  it.each([
    ['nudge', 'turn-nudge'],
    ['queue', 'turn-queue'],
    ['dequeue', 'turn-dequeue'],
    ['query', 'turn-query'],
    ['skipUserTurn', 'turn-skip-user'],
  ] as const)('sends %s as %s', async (action, name) => {
    await expect(callTurnAction('c1', action, 'p1')).resolves.toEqual({ success: true })
    expect(fetcher).toHaveBeenCalledWith(`/api/v1/chats/c1?action=${name}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"participantId":"p1"}',
    })
  })

  it('sends an empty body with no participant', async () => {
    await callTurnAction('c1', 'query')
    expect(fetcher.mock.calls[0][1].body).toBe('{}')
  })

  it('answers null when the server refuses', async () => {
    fetcher.mockResolvedValue({ ok: false, status: 500, statusText: 'x', json: async () => ({}) })
    await expect(callTurnAction('c1', 'queue', 'p1')).resolves.toBeNull()
  })
})

describe('applyServerResponse', () => {
  const current = { queue: ['old'], cycleOrder: ['x', 'y'], lastSpeakerId: 'p9' } as unknown as TurnState
  const response = (state: TurnActionResponse['state']): TurnActionResponse => ({
    success: true,
    action: 'query',
    turn: {
      nextSpeakerId: 'p2',
      nextSpeakerName: 'Ida',
      nextSpeakerControlledBy: 'llm',
      reason: 'queue',
      explanation: '',
      cycleComplete: true,
      isUsersTurn: false,
    },
    state,
  })
  const apply = (state: TurnActionResponse['state']) => {
    const setState = jest.fn()
    const setResult = jest.fn()
    applyServerResponse(response(state), setState, setResult, current)
    return { state: setState.mock.calls[0][0], result: setResult.mock.calls[0][0] }
  }

  it('takes the server’s queue, rotation and next speaker', () => {
    const out = apply({ queue: ['a'], cycleOrder: ['b'] })
    expect(out.state).toEqual({ queue: ['a'], cycleOrder: ['b'], lastSpeakerId: 'p9' })
    expect(out.result).toEqual({ nextSpeakerId: 'p2', reason: 'queue', cycleComplete: true })
  })

  it('keeps the rotation on screen when the answer carries none', () => {
    expect(apply({ queue: [] }).state.cycleOrder).toEqual(['x', 'y'])
  })

  it('takes an emptied rotation', () => {
    expect(apply({ queue: [], cycleOrder: [] }).state.cycleOrder).toEqual([])
  })
})
