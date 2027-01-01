/**
 * Resume pressed while a character is still writing in a paused room. Whether
 * the chain goes on is asked of the chat as it is when the turn closes, never
 * of the chat read before the model spoke. The chain and every way a turn
 * closes are the real ones.
 */

import { finalizeScriptedOpener } from '@/lib/services/chat-message/message-finalizer.service'
import { executeTurnChain } from '@/lib/services/chat-message/turn-orchestrator.service'
import { settleTurn, type SettleTurnParams } from '@/lib/services/chat-message/turn-outcome.service'
import { withStrictRepositoryFailures as strictly } from '@/lib/database/repositories/strict-failures'
import { useFakeRepositories } from '../../../../helpers/fake-repositories'

jest.mock('@/lib/services/chat-message/memory-trigger.service', () => ({
  triggerTurnMemoryExtraction: jest.fn(),
  triggerContextSummaryCheck: jest.fn(),
  triggerChatDangerClassification: jest.fn(),
}))
jest.mock('@/lib/chat/speaker-names', () => ({ ...jest.requireActual('@/lib/chat/speaker-names'), nameOfSeatNow: async () => 'Basil' }))
jest.mock('@/lib/post-office/mailbox', () => ({ markMailAlertsDelivered: jest.fn() }))
jest.mock('@/lib/wardrobe/outfit-change-effects', () => ({ flushPendingWardrobeAnnouncements: jest.fn() }))
jest.mock('@/lib/inventory/equip-effects', () => ({ flushPendingInventoryAnnouncements: jest.fn() }))
jest.mock('@/lib/services/chat-message/tool-execution.service', () => ({
  ...jest.requireActual('@/lib/services/chat-message/tool-execution.service'),
  saveToolMessages: async () => ({ firstToolMessageId: 'tool-1' }),
}))
jest.mock('@/lib/services/host-notifications/writer', () => ({
  postHostTurnPassAnnouncement: async () => null,
  postHostTurnYieldAnnouncement: async () => null,
}))

const seat = (id: string, controlledBy = 'llm') => ({ id, type: 'CHARACTER', characterId: `c${id}`, controlledBy, status: 'active', isActive: true })
const cast = ['U', 'A', 'B'].map((n) => ({ id: `c${n}`, name: n, talkativeness: 0.5 }))
const PROFILE = { id: 'profile-1', provider: 'OLLAMA', modelName: 'bench' }

/** The operator (U), Ada (A), who was nudged, and Basil (B), who is next. */
function room(pausedAtStart: boolean) {
  const row: Record<string, unknown> = {
    id: 'x', chatType: 'salon', turnMode: 'rotation', isPaused: pausedAtStart, participants: [seat('U', 'user'), seat('A'), seat('B')],
    turnQueue: '[]', spokenThisCycleParticipantIds: '["U","A"]', cycleOrderParticipantIds: '["B"]', impersonatingParticipantIds: [],
  }
  const repos = useFakeRepositories({
    chats: {
      findById: async () => ({ ...row }) as never,
      getMessages: async () => [
        { type: 'message', id: 'm1', role: 'USER', participantId: 'U', content: 'Good evening.' },
        { type: 'message', id: 'm2', role: 'ASSISTANT', participantId: 'A', content: 'The kettle is on.' },
      ] as never,
      update: async (_id, change) => Object.assign(row, change) as never,
      addMessage: async () => undefined as never,
    },
    characters: { findByIds: async () => cast as never, findById: async (id) => cast.find((c) => c.id === id) as never, findByIdRaw: async (id) => cast.find((c) => c.id === id) as never },
    disguiseTimeline: { findByChatId: async () => [] },
  })
  const frames: string[] = []
  const turn = {
    repos: repos.container, chatId: 'x', userId: 'u', chat: { ...row } as never, character: cast[1] as never, characterParticipant: seat('A'),
    userParticipantId: 'U', isMultiCharacter: true, encoder: new TextEncoder(),
    controller: { enqueue: (d: Uint8Array) => frames.push(new TextDecoder().decode(d)) } as never,
  }
  return { row, repos, frames, turn }
}

const reply = ({ turn }: ReturnType<typeof room>) => finalizeScriptedOpener({
  ...turn, content: 'The kettle is on.', connectionProfile: PROFILE as never, chatSettings: null as never, participantCharacters: new Map(),
})

async function chainAfter(r: ReturnType<typeof room>, initialResult: Awaited<ReturnType<typeof reply>>) {
  // Whoever is asked next pauses the room again, so the chain ends there.
  const processChainedMessage = jest.fn(async (_options: { respondingParticipantId: string }) => {
    r.row.isPaused = true
    return { ...initialResult, messageId: 'm3' }
  })
  await executeTurnChain({ ...r.turn, initialContinueMode: true, initialResult, processChainedMessage })
  return processChainedMessage
}

it('goes on to the next speaker when the chat was unpaused during the reply', async () => {
  const r = room(true)
  r.repos.mocks.chats.addMessage.mockImplementation(async () => { r.row.isPaused = false; return undefined as never })

  const next = await chainAfter(r, await reply(r))

  expect(next).toHaveBeenCalledTimes(1)
  expect(next).toHaveBeenCalledWith(expect.objectContaining({ respondingParticipantId: 'B' }))
})

it.each([['stayed paused', true], ['was paused during the reply', false]])('stops, and says it is paused, when the chat %s', async (_name, atStart) => {
  const r = room(atStart)
  r.repos.mocks.chats.addMessage.mockImplementation(async () => { r.row.isPaused = true; return undefined as never })

  const next = await chainAfter(r, await reply(r))

  expect(next).not.toHaveBeenCalled()
  expect(r.frames.join('')).toMatch(/"reason":"paused".*"paused":true/)
})

it('keeps the reply, and the pause it began with, when the chat cannot be read', async () => {
  const r = room(true)
  r.repos.failReads('chats', 'findById')
  expect(await strictly(() => reply(r))).toMatchObject({ hasContent: true, isPaused: true })
})

const CLOSES: Array<[string, Partial<SettleTurnParams>]> = [
  ['a pass', { streaming: { fullResponse: '[NOTHING TO ADD]', effectiveProfile: PROFILE } as never, turnSkip: { offerSkip: true } as never }],
  ['tools alone', { toolMessages: [{ toolName: 'search' }] as never }],
  ['a bare yield', { streaming: { fullResponse: '[YIELD]', effectiveProfile: PROFILE } as never, offerYield: true }],
  ['an empty answer', {}],
]
it.each(CLOSES)('answers the pause as it stands after %s', async (_name, over) => {
  const r = room(true)
  const params = {
    ...r.turn, operatorName: 'You', offerYield: false, streaming: { fullResponse: '', effectiveProfile: PROFILE }, toolMessages: [],
    generatedImagePaths: [], toolContext: {}, mailAlertsOwed: null, recovery: { chainAttempts: [] }, contentWasFlaggedDangerous: false,
    conciergePolicy: {}, finalizeReply: jest.fn(), ...over,
  } as unknown as SettleTurnParams
  r.row.isPaused = false

  expect((await settleTurn(params)).isPaused).toBe(false)
  expect(params.finalizeReply).not.toHaveBeenCalled()
})
