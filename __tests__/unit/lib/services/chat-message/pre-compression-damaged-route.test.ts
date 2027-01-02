/**
 * Which model is sent a conversation once its reply is saved (refactor 5.1,
 * S1.P15). The summary for the next turn is background work: it reads the
 * preferences that choose its model by itself, and while one of them is damaged
 * it sends the conversation to nobody. The finalizer, the cache and the settings
 * are the real ones; the call to the model is not made.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})
jest.mock('@/lib/memory/cheap-llm-tasks', () => ({ compressConversationHistory: jest.fn(), compressSystemPrompt: jest.fn() }))
jest.mock('@/lib/pascal/trigger-runner', () => ({ runTriggeredCustomTools: jest.fn(async () => []) }))
jest.mock('@/lib/post-office/mailbox', () => ({ markMailAlertsDelivered: jest.fn() }))
jest.mock('@/lib/services/chat-message/tool-execution.service', () => ({ saveToolMessages: jest.fn(async () => ({ firstToolMessageId: null })) }))
jest.mock('@/lib/services/chat-message/streaming.service', () => ({ encodeDoneEvent: jest.fn(), safeEnqueue: jest.fn() }))
jest.mock('@/lib/services/chat-message/memory-trigger.service', () => ({
  triggerTurnMemoryExtraction: jest.fn(async () => undefined),
  triggerContextSummaryCheck: jest.fn(async () => undefined),
  triggerChatDangerClassification: jest.fn(async () => undefined),
}))
jest.mock('@/lib/services/cost-estimation.service', () => ({ estimateMessageCost: jest.fn(async () => ({ cost: 0, source: 'none' })) }))
jest.mock('@/lib/chat/turn-manager', () => ({
  ...jest.requireActual('@/lib/chat/turn-manager/utils'),
  calculateTurnStateFromHistory: jest.fn(() => ({ lastSpeakerId: 'seat-1', queue: [] })),
  selectNextSpeaker: jest.fn(() => ({ nextSpeakerId: null, reason: 'user_turn', cycleComplete: true })),
  loadRoomCharacters: jest.fn(async () => new Map()),
  isAllLLMChat: jest.fn(() => false),
  isUsersTurn: jest.fn(() => true),
  resolveCycleOrder: jest.fn(async () => []),
}))

import { clearCompressionCache, getCachedCompression } from '@/lib/services/chat-message/compression-cache.service'
import { finalizeMessageResponse } from '@/lib/services/chat-message/message-finalizer.service'
import { selectTurnCheapLLM } from '@/lib/services/chat-message/turn-preparation.service'
import { resolveConciergeSettings } from '@/lib/concierge/resolver'
import { getInstanceSettings } from '@/lib/instance-settings'
import { compressConversationHistory } from '@/lib/memory/cheap-llm-tasks'
import { logger } from '@/lib/logger'
import { openInstanceSettingsTable, type InstanceSettingsTable } from '../../../../helpers/instance-settings-table'
import { useFakeRepositories, type FakeRepositories } from '../../../../helpers/fake-repositories'

const CHAT = '11111111-1111-4111-8111-111111111111'
const CHOSEN_ID = '22222222-2222-4222-8222-222222222222'
const profile = (id: string, modelName: string) => ({ id, name: id, provider: 'OPENAI', modelName, isDefault: id === 'talker', isCheap: id === 'cheapest' }) as never
const TALKER = profile('talker', 'big-model')
const PROFILES = [TALKER, profile('cheapest', 'cheap-model'), profile(CHOSEN_ID, 'chosen-model')]
const CHOSEN = { strategy: 'USER_DEFINED', userDefinedProfileId: CHOSEN_ID }
const DESK = { enabled: true, uncensoredTextProfileId: CHOSEN_ID }
/** The same choices, each with one bad field beside it. */
const DAMAGED = [
  ['cheapLLMSettings', { ...CHOSEN, fallbackToLocal: 'perhaps' }],
  ['conciergeSettings', { enabled: false, autoSwitchAfterRefusals: 'two' }],
] as const

let table: InstanceSettingsTable
let repos: FakeRepositories

beforeEach(() => {
  jest.clearAllMocks()
  clearCompressionCache()
  table = openInstanceSettingsTable()
  table.store('cheapLLMSettings', CHOSEN)
  repos = useFakeRepositories({
    disguiseTimeline: { findByChatId: async () => [] },
    chats: {
      findById: async () => ({ id: CHAT, participants: [], compressionCache: null, spokenThisCycleParticipantIds: '[]' }) as never,
      getMessages: async () => [],
      addMessage: async () => undefined as never,
      update: async () => null,
    },
    connections: { findAll: async () => PROFILES },
  })
  jest.mocked(compressConversationHistory).mockResolvedValue({
    success: true, result: { compressedText: 'They wrote letters.', originalTokens: 900, compressedTokens: 9 },
  } as never)
})
afterEach(() => table.close())

/** The end of a Salon turn, with the copies the orchestrator makes at its start. `meanwhile` runs during the reply. */
async function reply(lines = 12, meanwhile: () => void = () => {}): Promise<void> {
  const chat = { id: CHAT, participants: [], conciergeMode: null } as never
  const chatSettings = await getInstanceSettings()
  const { cheapLLMSelection, allProfiles } = await selectTurnCheapLLM({ repos: repos.container, userId: 'user-1', chatSettings, connectionProfile: TALKER })
  const conciergePolicy = resolveConciergeSettings(chatSettings, chat)
  meanwhile()
  await finalizeMessageResponse({
    repos: repos.container, chatId: CHAT, userId: 'user-1', chat,
    character: { id: 'char-1', name: 'Alice', aliases: [], pronouns: null } as never,
    characterParticipant: { id: 'seat-1', status: 'active' } as never,
    userParticipantId: null, isMultiCharacter: false, isContinueMode: false,
    generatedImagePaths: [], toolMessages: [], preGeneratedAssistantMessageId: 'reply-1',
    connectionProfile: TALKER, controller: { enqueue: jest.fn() } as never, encoder: new TextEncoder(),
    streaming: {
      fullResponse: 'A letter came.', effectiveProfile: TALKER, effectiveApiKey: 'key', usage: null, cacheUsage: null,
      attachmentResults: null, rawResponse: null, hasStartedStreaming: true, routeFailures: [], routeVia: 'primary',
    } as never,
    compression: {
      seatConversation: { messages: Array.from({ length: lines }, (_, i) => line(i)), scope: '1:all' } as never,
      content: 'Go on.',
      builtContext: { originalSystemPrompt: 'You are Alice.', informRowIds: [] } as never,
      compressionEnabled: true, cheapLLMSelection, allProfiles,
      contextCompressionSettings: chatSettings.contextCompressionSettings,
    },
    triggers: { conciergePolicy, chatSettings, participantCharacters: new Map(), resolvedIdentity: { name: 'User', description: '', characterId: null } } as never,
  })
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve))
}

const sentTo = () => jest.mocked(compressConversationHistory).mock.calls.map((call) => (call[4] as { modelName: string }).modelName)
const line = (i: number) => ({ role: i % 2 ? 'assistant' as const : 'user' as const, content: `Line ${i}` })
const cached = (count: number) => getCachedCompression(CHAT, Array.from({ length: count }, (_, i) => line(i)), '1:all')

describe.each(DAMAGED)('while %s is damaged', (key, value) => {
  it('a saved reply sends the conversation to no model, and the log says why', async () => {
    table.store(key, value)
    await reply()
    expect(sentTo()).toEqual([])
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('[CompressionCache]'), expect.objectContaining({ chatId: CHAT }), expect.objectContaining({ name: 'InvalidSettingError', id: key }))
  })

  it('the summary made before stays in use, and the next reply after the repair makes a new one', async () => {
    await reply(12)
    table.store(key, value)
    await reply(24)
    expect(sentTo()).toEqual(['chosen-model'])
    expect(await cached(26)).toMatchObject({ cachedMessageCount: 14, result: { compressionApplied: true } })

    table.store(key, key === 'cheapLLMSettings' ? CHOSEN : { enabled: false })
    await reply(24)
    expect(sentTo()).toEqual(['chosen-model', 'chosen-model'])
    expect(await cached(26)).toMatchObject({ cachedMessageCount: 26 })
  })
})

it('a failed read sends the conversation to no model', async () => {
  await reply(12, () => table.failNextReads(1))
  expect(sentTo()).toEqual([])
  expect(await cached(14)).toBeUndefined()
})

it('uses the model and the Concierge that are chosen when the reply is saved, not the copies the turn began with', async () => {
  table.store('conciergeSettings', DESK)
  await reply(12, () => {
    table.store('cheapLLMSettings', { strategy: 'PROVIDER_CHEAPEST' })
    table.store('conciergeSettings', { ...DESK, enabled: false })
  })
  expect(sentTo()).toHaveLength(1)
  expect(sentTo()).not.toContain('chosen-model')
  expect(jest.mocked(compressConversationHistory).mock.calls[0][6]).toMatchObject({ conciergePolicy: { failoverAllowed: false } })
})
