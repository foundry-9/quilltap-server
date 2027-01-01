/**
 * Reads made once a reply is written or saved (refactor 5.1, S1.P20): who
 * speaks next, whether the round is over, whether the chat is in Storyteller
 * mode, what the answer is checked against. A turn reported as failed there is
 * asked for again, and the person gets two replies. So the reply stands and the
 * chain ends.
 *
 * `strictly` makes the finders throw for a failed read, as they all will once
 * S1.P25 has flipped them.
 */

import { withStrictRepositoryFailures as strictly } from '@/lib/database/repositories/strict-failures'
import { maybeConfirmAnswer } from '@/lib/services/chat-message/answer-confirmation.service'
import { triggerTurnMemoryExtraction } from '@/lib/services/chat-message/memory-trigger.service'
import { finalizeScriptedOpener } from '@/lib/services/chat-message/message-finalizer.service'
import { handleSendMessage } from '@/lib/services/chat-message/orchestrator.service'
import { executeTurnChain } from '@/lib/services/chat-message/turn-orchestrator.service'
import { RepositoryReadError } from '@/lib/database/repository-errors'
import { useFakeRepositories } from '../../../../helpers/fake-repositories'

jest.mock('@/lib/services/chat-message/memory-trigger.service', () => ({
  triggerTurnMemoryExtraction: jest.fn(),
  triggerContextSummaryCheck: jest.fn(),
  triggerChatDangerClassification: jest.fn(),
  triggerAfterTurnsHousekeeping: jest.fn(),
}))
jest.mock('@/lib/chat/opening/run', () => ({ waitForOpening: jest.fn(), runOpening: jest.fn() }))
jest.mock('@/lib/services/chat-message/open-before-send', () => ({ openBeforeSend: jest.fn() }))
jest.mock('@/lib/background-jobs/queue-service', () => ({ ...jest.requireActual('@/lib/background-jobs/queue-service'), releaseHeldAvatarRefreshes: jest.fn() }))
// Each turn's own result is given; what the send does after it is under test.
const turnResult = jest.fn()
jest.mock('@/lib/services/chat-message/participant-resolver.service', () => ({
  ...jest.requireActual('@/lib/services/chat-message/participant-resolver.service'),
  resolveOperatorFloor: () => 'operator-seat',
}))
jest.mock('@/lib/services/chat-message/turn-holds.service', () => ({
  ...jest.requireActual('@/lib/services/chat-message/turn-holds.service'),
  leaveFloorWithOperator: (...args: unknown[]) => turnResult(...args),
}))

const housekeeping = { connectionProfile: { id: 'profile-1' }, memoryChatSettings: { cheapLLMSettings: {} }, characterIds: ['cA'] }
const spoken = { isMultiCharacter: true, hasContent: true, messageId: 'm1', userParticipantId: 'U', isPaused: false, closedCycle: true, sceneTrackingContext: housekeeping }
const seat = (id: string, controlledBy = 'llm') => ({ id, type: 'CHARACTER', characterId: `c${id}`, controlledBy, status: 'active', isActive: true })
const cast = ['U', 'A', 'B'].map((n) => ({ id: `c${n}`, name: n, talkativeness: 0.5 }))
const chat = (over: object = {}) => ({
  id: 'x', chatType: 'salon', turnMode: 'rotation', participants: [seat('U', 'user'), seat('A'), seat('B')], turnQueue: '[]',
  spokenThisCycleParticipantIds: '["U","A"]', cycleOrderParticipantIds: '["B"]', impersonatingParticipantIds: [], ...over,
})

function room(over: object = {}) {
  return useFakeRepositories({
    chats: {
      findById: async () => chat(over) as never,
      getMessages: async () => [{ type: 'message', id: 'm1', role: 'ASSISTANT', participantId: 'A', content: 'I left the key at the mill.' }] as never,
      update: async () => chat(over) as never,
      addMessage: async () => undefined as never,
    },
    characters: { findByIds: async () => cast as never, findById: async (id) => cast.find((c) => c.id === id) as never, findByIdRaw: async (id) => cast.find((c) => c.id === id) as never },
  })
}

const sink = () => {
  const frames: string[] = []
  return { frames, controller: { enqueue: (d: Uint8Array) => frames.push(new TextDecoder().decode(d)) } as never }
}

beforeEach(() => jest.clearAllMocks())

it.each(['findById', 'getMessages'] as const)('ends the chain, and still asks for the memories, when chats.%s fails', async (method) => {
  const repos = room()
  repos.failReads('chats', method)
  const { frames, controller } = sink()
  const processChainedMessage = jest.fn()

  const outcome = await strictly(() => executeTurnChain({
    repos: repos.container, chatId: 'x', userId: 'u', initialContinueMode: false, encoder: new TextEncoder(), controller,
    initialResult: spoken as never, processChainedMessage,
  }))

  expect(outcome.spoke).toBe(true)
  expect(processChainedMessage).not.toHaveBeenCalled()
  expect(frames.join('')).toMatch(/"reason":"error"/)
  expect(frames.join('')).toMatch(/"paused":false/)
  expect(triggerTurnMemoryExtraction).toHaveBeenCalledTimes(1)
})

it('closes a saved reply when who speaks next cannot be read', async () => {
  const repos = room()
  repos.failReads('chats', 'getMessages')
  const { frames, controller } = sink()

  const result = await strictly(() => finalizeScriptedOpener({
    repos: repos.container, chatId: 'x', userId: 'u', chat: chat() as never, character: cast[1] as never, characterParticipant: seat('A'),
    userParticipantId: 'U', isMultiCharacter: true, content: 'The kettle is on.', connectionProfile: { id: 'profile-1', provider: 'OLLAMA', modelName: 'bench' } as never,
    chatSettings: null as never, participantCharacters: new Map(), controller, encoder: new TextEncoder(),
  }))

  expect(repos.mocks.chats.addMessage).toHaveBeenCalledTimes(1)
  expect(result).toMatchObject({ hasContent: true })
  expect(frames.join('')).toMatch(/"kind":"done"/)
})

it('keeps a reply unchecked when the transcript it would be checked against cannot be read', async () => {
  const repos = room()
  repos.failReads('chats', 'getMessages')
  const answer = await strictly(() => maybeConfirmAnswer({
    repos: repos.container, chatId: 'x', userId: 'u', chat: chat() as never, character: cast[1] as never, characterParticipant: seat('A') as never,
    reply: 'The mill burned down in March.', messageId: 'm2', toolMessages: [], participantCharacters: new Map(), globalEnabled: true,
    cheapLLMSelection: null, connectionProfile: {} as never, conciergePolicy: {} as never, allProfiles: [], onConfirming: jest.fn(), onAffirming: jest.fn(),
  } as never))
  expect(answer).toEqual({ confirmed: null })
})

it('keeps a reply unchecked when the disguises cannot be read (S1.P8)', async () => {
  const repos = room()
  repos.failReads('disguiseTimeline', 'findByChatId')
  const onConfirming = jest.fn()
  const answer = await maybeConfirmAnswer({
    repos: repos.container, chatId: 'x', userId: 'u', chat: chat() as never, character: cast[1] as never, characterParticipant: seat('A') as never,
    reply: 'The mill burned down in March.', messageId: 'm2', participantCharacters: new Map(), globalEnabled: true,
    toolMessages: [{ toolName: 'doc_read_file', success: true, content: 'The mill stands.' }],
    cheapLLMSelection: null, connectionProfile: {} as never, conciergePolicy: {} as never, allProfiles: [], onConfirming, onAffirming: jest.fn(),
  } as never)
  expect(answer).toEqual({ confirmed: null })
  // No model was asked: it would have read the lines under the wrong names.
  expect(onConfirming).not.toHaveBeenCalled()
})

it('does not read the disguises for an answer with nothing to check (S1.P8)', async () => {
  const repos = room()
  repos.failReads('disguiseTimeline', 'findByChatId')
  const answer = await maybeConfirmAnswer({
    repos: repos.container, chatId: 'x', userId: 'u', chat: chat() as never, character: cast[1] as never, characterParticipant: seat('A') as never,
    reply: 'Good evening.', messageId: 'm2', toolMessages: [], participantCharacters: new Map(), globalEnabled: true,
    cheapLLMSelection: null, connectionProfile: {} as never, conciergePolicy: {} as never, allProfiles: [], onConfirming: jest.fn(), onAffirming: jest.fn(),
  } as never)
  expect(answer).toBeNull()
  expect(repos.mocks.disguiseTimeline.findByChatId).not.toHaveBeenCalled()
})

it('lets the next character speak when the disguises cannot be read, and names nobody (S1.P8)', async () => {
  const repos = room()
  repos.failReads('disguiseTimeline', 'findByChatId')
  const { frames, controller } = sink()
  const processChainedMessage = jest.fn(async () => ({ ...spoken, messageId: 'm2', closedCycle: true }))
  await executeTurnChain({
    repos: repos.container, chatId: 'x', userId: 'u', initialContinueMode: false, encoder: new TextEncoder(), controller,
    initialResult: { ...spoken, closedCycle: false } as never, processChainedMessage: processChainedMessage as never,
  })
  expect(processChainedMessage).toHaveBeenCalled()
  // Seat B's own name is "B"; the frame must not carry it as if it were known.
  expect(frames.join('')).toMatch(/"characterName":"Unknown"/)
  expect(frames.join('')).not.toMatch(/"reason":"error"/)
})

it("tells why a later character's turn failed without the table or the driver's words (S1.P8)", async () => {
  const repos = room()
  repos.mocks.disguiseTimeline.findByChatId.mockResolvedValue([])
  const { frames, controller } = sink()
  await executeTurnChain({
    repos: repos.container, chatId: 'x', userId: 'u', initialContinueMode: false, encoder: new TextEncoder(), controller,
    initialResult: { ...spoken, closedCycle: false } as never,
    processChainedMessage: (async () => { throw new RepositoryReadError('chat_disguise_timeline', 'Error finding rows', { cause: new Error('disk I/O error') }) }) as never,
  })
  expect(frames.join('')).toContain('"reason":"Something this needs could not be read just now. Try again in a moment."')
  expect(frames.join('')).not.toMatch(/chat_disguise_timeline|disk I/)
})

it('hands the floor back in Storyteller mode when the mode cannot be read', async () => {
  const repos = room({ turnMode: 'storyteller' })
  const real = repos.mocks.chats.findById.getMockImplementation()!
  repos.failReads('chats', 'findById')
  const failed = repos.mocks.chats.findById.getMockImplementation()!
  repos.mocks.chats.findById.mockImplementation(real)
  turnResult.mockImplementation(async () => {
    // The next read of the chat fails, and the ones after it do not.
    if (turnResult.mock.calls.length === 1) repos.mocks.chats.findById.mockImplementationOnce(failed)
    return { ...spoken, closedCycle: false }
  })

  const stream = await handleSendMessage(repos.container, 'x', 'u', { continueMode: true, respondingParticipantId: 'A' } as never)
  await new Response(stream).text()

  expect(turnResult).toHaveBeenCalledTimes(1)
})
