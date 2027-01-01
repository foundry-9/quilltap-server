/**
 * The work that follows a storyteller round once, whoever spoke in it: the
 * memories, the summary and the danger check, then the scene and the render.
 * The round and its stream are the real ones; each seat's own turn is given.
 */

import { handleStorytellerRun } from '@/lib/services/chat-message/orchestrator.service'
import {
  triggerAfterTurnsHousekeeping,
  triggerChatDangerClassification,
  triggerContextSummaryCheck,
  triggerTurnMemoryExtraction,
} from '@/lib/services/chat-message/memory-trigger.service'
import { useFakeRepositories } from '../../../../helpers/fake-repositories'

jest.mock('@/lib/services/chat-message/memory-trigger.service', () => ({
  triggerTurnMemoryExtraction: jest.fn(),
  triggerContextSummaryCheck: jest.fn(),
  triggerChatDangerClassification: jest.fn(),
  triggerAfterTurnsHousekeeping: jest.fn(),
}))
jest.mock('@/lib/background-jobs/queue-service', () => ({ ...jest.requireActual('@/lib/background-jobs/queue-service'), releaseHeldAvatarRefreshes: jest.fn() }))
const seatsTurn = jest.fn()
jest.mock('@/lib/services/chat-message/turn-holds.service', () => ({
  ...jest.requireActual('@/lib/services/chat-message/turn-holds.service'),
  qualifiesForFairRotationCheck: () => true,
  maybePauseForUserSeatTurn: (...args: unknown[]) => seatsTurn(...args),
}))

const housekeeping = { connectionProfile: { id: 'profile-1', provider: 'OLLAMA', modelName: 'bench' }, memoryChatSettings: { cheapLLMSettings: {} }, characterIds: ['cA'] }
const spoken = { isMultiCharacter: true, hasContent: true, messageId: 'm1', userParticipantId: 'U', isPaused: false, sceneTrackingContext: housekeeping }
const passed = { isMultiCharacter: true, hasContent: false, skipped: true, messageId: null, userParticipantId: 'U', isPaused: false }
const toolsOnly = { ...spoken, messageId: 'tool-1', sceneTrackingContext: undefined }

const seat = (id: string) => ({ id, type: 'CHARACTER', characterId: `c${id}`, controlledBy: 'llm', status: 'active', isActive: true })
const bid = (id: string) => ({ participantId: id, characterId: `c${id}`, characterName: id, status: 'bid', tier: 'act', statedTier: 'act', tierRaised: false, tools: [], talkativeness: 0.5, silent: false })
const round = { id: 'round-1', chatId: 'x', triggerMessageId: null, status: 'open', bids: [bid('A'), bid('B')] }

async function run(...turns: Array<object | Error>) {
  const repos = useFakeRepositories({
    chats: { findById: async () => ({ id: 'x', chatType: 'salon', turnMode: 'storyteller', participants: [seat('A'), seat('B')], impersonatingParticipantIds: [] }) as never },
    storytellerRounds: {
      findById: async () => round as never,
      markRunning: async () => ({ ...round, status: 'running' }) as never,
      markClosed: async () => ({ ...round, status: 'closed' }) as never,
    },
  })
  for (const turn of turns) {
    seatsTurn.mockImplementationOnce(async () => {
      if (turn instanceof Error) throw turn
      return turn
    })
  }
  const stream = await handleStorytellerRun(repos.container, 'x', 'u', { roundId: 'round-1', participantIds: ['A', 'B'], order: 'sequential', keepOrder: true })
  const frames = await new Response(stream).text()
  expect(seatsTurn).toHaveBeenCalledTimes(turns.length)
  expect(frames).toMatch(/"reason":"user_turn"/)
}

beforeEach(() => jest.clearAllMocks())

it.each<[string, object | Error]>([['passes', passed], ['fails', new Error('The provider did not answer')]])('follows a round whose last speaker %s', async (_name, last) => {
  await run(spoken, last)

  const turnWork = { chatId: 'x', userId: 'u', connectionProfile: housekeeping.connectionProfile, chatSettings: housekeeping.memoryChatSettings }
  expect(jest.mocked(triggerTurnMemoryExtraction).mock.calls).toEqual([[expect.anything(), turnWork]])
  expect(jest.mocked(triggerContextSummaryCheck).mock.calls).toEqual([[expect.anything(), expect.objectContaining(turnWork)]])
  expect(jest.mocked(triggerChatDangerClassification).mock.calls).toEqual([[expect.anything(), turnWork]])
  expect(jest.mocked(triggerAfterTurnsHousekeeping).mock.calls).toEqual([[expect.anything(), { chatId: 'x', userId: 'u', sceneTracking: housekeeping }]])
})

it('renders a round that left only rows with no context for the rest', async () => {
  await run(toolsOnly, passed)
  expect(triggerTurnMemoryExtraction).not.toHaveBeenCalled()
  expect(jest.mocked(triggerAfterTurnsHousekeeping).mock.calls).toEqual([[expect.anything(), { chatId: 'x', userId: 'u', sceneTracking: undefined }]])
})

it('does nothing after a round in which nobody spoke', async () => {
  await run(passed, passed)
  expect(triggerTurnMemoryExtraction).not.toHaveBeenCalled()
  expect(triggerAfterTurnsHousekeeping).not.toHaveBeenCalled()
})
