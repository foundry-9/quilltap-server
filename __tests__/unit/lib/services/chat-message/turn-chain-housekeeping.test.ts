/**
 * The work that follows a chain once, whoever spoke in it and however it ended:
 * the turn's memories, the scene, and the render. The selection, the chain and
 * the finalizer's next-speaker read are the real ones.
 */

import { executeTurnChain } from '@/lib/services/chat-message/turn-orchestrator.service'
import { calculateNextSpeaker } from '@/lib/services/chat-message/message-finalizer.service'
import { triggerAfterTurnsHousekeeping, triggerTurnMemoryExtraction } from '@/lib/services/chat-message/memory-trigger.service'
import { handleSendMessage } from '@/lib/services/chat-message/orchestrator.service'
import { getRepositories } from '@/lib/repositories/factory'
import { runWithTurnControl, stopActiveTurns } from '@/lib/chat/turn-control'

jest.mock('@/lib/services/chat-message/memory-trigger.service', () => ({
  triggerTurnMemoryExtraction: jest.fn(),
  triggerContextSummaryCheck: jest.fn(),
  triggerChatDangerClassification: jest.fn(),
  triggerAfterTurnsHousekeeping: jest.fn(),
}))
jest.mock('@/lib/chat/speaker-names', () => ({ ...jest.requireActual('@/lib/chat/speaker-names'), nameOfSeatNow: async () => 'Basil' }))
jest.mock('@/lib/chat/opening/run', () => ({ waitForOpening: jest.fn(), runOpening: jest.fn() }))
jest.mock('@/lib/services/chat-message/open-before-send', () => ({ openBeforeSend: jest.fn() }))
jest.mock('@/lib/background-jobs/queue-service', () => ({ ...jest.requireActual('@/lib/background-jobs/queue-service'), releaseHeldAvatarRefreshes: jest.fn() }))
// Each turn's own result is given; what the send does around it is under test.
const turnResult = jest.fn()
jest.mock('@/lib/services/chat-message/participant-resolver.service', () => ({
  ...jest.requireActual('@/lib/services/chat-message/participant-resolver.service'),
  resolveOperatorFloor: () => 'operator-seat',
}))
jest.mock('@/lib/services/chat-message/turn-holds.service', () => ({
  ...jest.requireActual('@/lib/services/chat-message/turn-holds.service'),
  leaveFloorWithOperator: (...args: unknown[]) => turnResult(...args),
}))

const extraction = jest.mocked(triggerTurnMemoryExtraction)
const housekeeping = { connectionProfile: { id: 'profile-1' }, memoryChatSettings: { cheapLLMSettings: {} }, characterIds: ['cA'] }
const seat = (id: string, controlledBy = 'llm') => ({ id, type: 'CHARACTER', characterId: `c${id}`, controlledBy, status: 'active', isActive: true })
const cast = ['U', 'A', 'B'].map((n) => ({ id: `c${n}`, name: n, talkativeness: 0.5 }))
const spoken = { isMultiCharacter: true, hasContent: true, messageId: 'm2', userParticipantId: 'U', isPaused: false, closedCycle: false, sceneTrackingContext: housekeeping }
const passed = { isMultiCharacter: true, hasContent: false, skipped: true, messageId: null, userParticipantId: 'U', isPaused: false, closedCycle: true }

/** Ada has spoken; Basil is next in the round, and the operator after him. */
function room() {
  const messages: object[] = [
    { type: 'message', id: 'm1', role: 'USER', participantId: 'U', content: 'Good evening.' },
    { type: 'message', id: 'm2', role: 'ASSISTANT', participantId: 'A', content: 'I left the key at the mill.' },
  ]
  const chat: Record<string, unknown> = {
    id: 'x', turnMode: 'rotation', participants: [seat('U', 'user'), seat('A'), seat('B')], turnQueue: '[]',
    spokenThisCycleParticipantIds: '["U","A"]', cycleOrderParticipantIds: '["B"]', impersonatingParticipantIds: [],
  }
  const repos = {
    chats: { findById: async () => ({ ...chat }), getMessages: async () => messages, update: async (_: string, u: object) => Object.assign(chat, u) },
    characters: { findByIds: async () => cast, findById: async (id: string) => cast.find((c) => c.id === id) },
  }
  jest.mocked(getRepositories).mockReturnValue(repos as never)
  const pass = async () => {
    messages.push({ type: 'message', id: 'pass', role: 'ASSISTANT', systemSender: 'host', systemKind: 'turn-pass', hostEvent: { participantId: 'B', kind: 'turn-pass' }, content: 'Basil passes.' })
    Object.assign(chat, { spokenThisCycleParticipantIds: '["B"]', cycleOrderParticipantIds: '["U","A"]' })
    return passed as never
  }
  return { repos, chat, pass }
}

type Chain = Parameters<typeof executeTurnChain>[0]
async function chain(over: Partial<Chain>) {
  const { repos, pass } = room()
  const frames: string[] = []
  const outcome = await executeTurnChain({
    repos: repos as never, chatId: 'x', userId: 'u', initialContinueMode: false, encoder: new TextEncoder(),
    controller: { enqueue: (d: Uint8Array) => frames.push(new TextDecoder().decode(d)) } as never,
    initialResult: spoken as never,
    processChainedMessage: pass,
    ...over,
  })
  return { outcome, frames: frames.join('') }
}

beforeEach(() => jest.clearAllMocks())

describe('the turn’s memories', () => {
  it('are asked for when the line was thought not to be the last, and a pass follows it', async () => {
    const { repos, chat } = room()
    // The finalizer sees Basil next, so it leaves the turn open.
    expect(await calculateNextSpeaker(repos as never, 'x', chat as never, cast[1] as never, { id: 'A' }, 'U')).toMatchObject({ nextSpeakerId: 'B', isUsersTurn: false })
    const { frames } = await chain({})
    expect(frames).toContain('user_turn')
    expect(extraction).toHaveBeenCalledTimes(1)
    expect(extraction).toHaveBeenCalledWith(expect.anything(), { chatId: 'x', userId: 'u', connectionProfile: housekeeping.connectionProfile, chatSettings: housekeeping.memoryChatSettings })
  })

  const next = async () => ({ chain: true, participantId: 'B', characterName: 'Basil', reason: 'continue' } as const)
  const ENDINGS: Array<[string, Partial<Chain>]> = [
    ['a yield', { processChainedMessage: async () => ({ ...passed, skipped: false, yielded: true }) as never }],
    ['an error in the next turn', { processChainedMessage: async () => { throw new Error('unreachable') } }],
    ['an empty reply in the next turn', { processChainedMessage: async () => ({ ...passed, skipped: false }) as never }],
    ['the cap on a chain', { decideNextTurn: async () => ({ chain: false, reason: 'max_depth' }) }],
    ['a room that is paused', { initialResult: { ...spoken, isPaused: true } as never }],
    ['a single turn', { singleTurn: true }],
  ]
  it.each(ENDINGS)('are asked for at %s', async (_name, over) => {
    await chain({ decideNextTurn: next, ...over })
    expect(extraction).toHaveBeenCalledTimes(1)
  })

  it('are asked for at a Stop', async () => {
    await runWithTurnControl('x', async () => {
      void stopActiveTurns('x')
      await chain({})
    })
    expect(extraction).toHaveBeenCalledTimes(1)
  })

  it('are not asked for twice when the finalizer has queued them, nor when nobody spoke', async () => {
    await chain({ initialResult: { ...spoken, memoryExtractionQueued: true } as never })
    await chain({ initialResult: passed as never })
    expect(extraction).not.toHaveBeenCalled()
  })
})

describe('the scene and the render', () => {
  const send = async (...turns: object[]) => {
    const { repos, chat } = room()
    for (const turn of turns) turnResult.mockResolvedValueOnce(turn)
    // Whoever is asked last spends the round, so the floor goes back to the operator.
    turnResult.mockImplementation(async () => {
      Object.assign(chat, { isPaused: true })
      return passed
    })
    const stream = await handleSendMessage(repos as never, 'x', 'u', { continueMode: true, respondingParticipantId: 'A' } as never)
    await new Response(stream).text()
  }

  it('follow a chain whose first speaker passed and whose second spoke', async () => {
    await send(passed, spoken)
    expect(triggerAfterTurnsHousekeeping).toHaveBeenCalledTimes(1)
    expect(triggerAfterTurnsHousekeeping).toHaveBeenCalledWith(expect.anything(), { chatId: 'x', userId: 'u', sceneTracking: housekeeping })
  })

  it('do not follow a chain in which nobody spoke', async () => {
    await send(passed)
    expect(triggerAfterTurnsHousekeeping).not.toHaveBeenCalled()
  })
})
