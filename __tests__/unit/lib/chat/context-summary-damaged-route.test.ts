/**
 * Which model folds a chat after a turn (refactor 5.1, S1.P15). A turn goes on
 * with the defaults of a damaged preference, and hands its own copy of the
 * settings to the check that may start a fold. The fold is background work: it
 * reads the preferences that choose its model by itself, and while one of them
 * is damaged it sends the chat to nobody. The settings are read from a real
 * table; the repositories are fakes.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})
jest.mock('@/lib/memory/cheap-llm-tasks', () => ({
  foldChatSummary: jest.fn(),
  generateTitleFromSummary: jest.fn(),
  generateHelpChatTitleFromSummary: jest.fn(),
}))
jest.mock('@/lib/background-jobs/queue-service', () => ({ enqueueTitleUpdate: jest.fn(async () => 'job-1') }))

import { checkAndGenerateSummaryIfNeeded, isContextSummaryFoldInFlight, whenContextSummaryFoldsSettled } from '@/lib/chat/context-summary'
import { triggerContextSummaryCheck } from '@/lib/services/chat-message/memory-trigger.service'
import { defaultInstanceSettings } from '@/lib/instance-settings/keys'
import { foldChatSummary } from '@/lib/memory/cheap-llm-tasks'
import { logger } from '@/lib/logger'
import { openInstanceSettingsTable, type InstanceSettingsTable } from '../../../helpers/instance-settings-table'
import { useFakeRepositories, type FakeRepositories } from '../../../helpers/fake-repositories'

const CHAT = '11111111-1111-4111-8111-111111111111'
const profile = (id: string, modelName: string) => ({ id, name: id, provider: 'OPENAI', modelName, isDefault: id === 'talker', isCheap: id === 'cheapest' }) as never
const TALKER = profile('talker', 'big-model')
const CHOSEN_ID = '22222222-2222-4222-8222-222222222222'
const PROFILES = [TALKER, profile('cheapest', 'cheap-model'), profile(CHOSEN_ID, 'chosen-model')]
/** The person's choice, and the same with one bad field beside it. */
const CHOSEN = { strategy: 'USER_DEFINED', userDefinedProfileId: CHOSEN_ID }

let table: InstanceSettingsTable
let repos: FakeRepositories

beforeEach(() => {
  jest.clearAllMocks()
  table = openInstanceSettingsTable()
  const messages = Array.from({ length: 12 }, (_, i) => [
    { type: 'message', id: `u${i}`, role: 'USER', content: `u ${i}`, createdAt: '2026-09-23T04:00:00.000Z' },
    { type: 'message', id: `a${i}`, role: 'ASSISTANT', content: `a ${i}`, participantId: 'p-1', createdAt: '2026-09-23T04:00:01.000Z' },
  ]).flat()
  repos = useFakeRepositories({
    disguiseTimeline: { findByChatId: async () => [] },
    chats: {
      findById: async () => ({ id: CHAT, title: 'The Letters', chatType: 'salon', participants: [], conciergeMode: null, contextSummary: null, lastSummaryTurn: 0 }) as never,
      getMessages: async () => messages as never,
    },
    chatSceneCloses: { findByChatId: async () => [] },
    connections: { findAll: async () => PROFILES },
  })
  // The call itself fails, so nothing after it is needed.
  jest.mocked(foldChatSummary).mockResolvedValue({ success: false, error: 'no answer' } as never)
})
afterEach(() => table.close())

/** As the Salon, the help chat, the consoles and the Courier do: the turn's settings, and nobody waits. */
async function afterReply(): Promise<void> {
  await triggerContextSummaryCheck(repos.container, {
    chatId: CHAT, provider: 'OPENAI', modelName: 'big-model', userId: 'user-1', connectionProfile: TALKER,
    chatSettings: { cheapLLMSettings: defaultInstanceSettings().cheapLLMSettings },
  })
  for (let i = 0; i < 50; i++) {
    await new Promise((resolve) => setImmediate(resolve))
    if (isContextSummaryFoldInFlight(CHAT)) await whenContextSummaryFoldsSettled(CHAT)
  }
}

/** As an autonomous room does, which waits. */
const afterRoomTurn = () => checkAndGenerateSummaryIfNeeded(
  CHAT, 'OPENAI' as never, 'big-model', 'user-1', TALKER, PROFILES, { awaitFold: true },
)

describe.each([
  ['cheapLLMSettings', { ...CHOSEN, fallbackToLocal: 'perhaps' }],
  ['conciergeSettings', { enabled: false, autoSwitchAfterRefusals: 'two' }],
])('while %s is damaged', (key, value) => {
  beforeEach(() => table.store(key, value))

  it('a reply is followed by no fold, and the log says why', async () => {
    await afterReply()
    expect(foldChatSummary).not.toHaveBeenCalled()
    expect(repos.mocks.chats.update).not.toHaveBeenCalled()
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('[Context Summary]'), {}, expect.objectContaining({ name: 'InvalidSettingError', id: key }))
  })

  it("a room's fold fails, and asks no model", async () => {
    await expect(afterRoomTurn()).rejects.toMatchObject({ name: 'InvalidSettingError', id: key })
    expect(foldChatSummary).not.toHaveBeenCalled()
  })
})

it('folds on the model that is chosen now, not on the copy the turn began with', async () => {
  table.store('cheapLLMSettings', CHOSEN)
  await afterReply()
  expect(jest.mocked(foldChatSummary).mock.calls.map((call) => call[1])).toEqual([
    expect.objectContaining({ modelName: 'chosen-model' }),
  ])
})
