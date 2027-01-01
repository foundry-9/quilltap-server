/**
 * The scene tracker reads every line said since its last pass, however many
 * whispers and Staff notes the chat holds. The handler, the transcript reader
 * and the schema are the real ones; the model call is a stand-in.
 */

jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(async () => ({ cheapLLMSettings: { strategy: 'PROVIDER_CHEAPEST', fallbackToLocal: true } })),
}))
jest.mock('@/lib/llm/cheap-llm', () => ({ ...jest.requireActual('@/lib/llm/cheap-llm'), getCheapLLMProvider: jest.fn(() => ({ provider: 'OPENAI', modelName: 'm' })) }))
jest.mock('@/lib/memory/cheap-llm-tasks', () => ({ ...jest.requireActual('@/lib/memory/cheap-llm-tasks'), updateSceneState: jest.fn() }))
jest.mock('@/lib/services/system-events.service', () => ({ createSystemEvent: jest.fn() }))

import { handleSceneStateTracking } from '@/lib/background-jobs/handlers/scene-state-tracking'
import { countsAsVisibleMessage } from '@/lib/chat/chat-activity'
import { updateSceneState } from '@/lib/memory/cheap-llm-tasks'
import { getRepositories } from '@/lib/repositories/factory'

interface Chat { messageCount: number; sceneState: { updatedAtMessageCount: number } | null; [key: string]: unknown }

afterEach(() => jest.useRealTimers())

/**
 * Runs turns of two room lines each, and says which of them the tracker never read.
 * `noise` is what else a turn does to the transcript.
 */
async function unread(turns: number, noise: (turn: number, add: (id: string, extra?: object) => void, sweep: (id: string) => void) => void, standing = 0): Promise<string[]> {
  jest.useFakeTimers()
  let now = Date.parse('2026-01-01T00:00:00.000Z')
  let events: Array<{ id: string }> = []
  const add = (id: string, extra: object = {}) => {
    now += 1000
    events.push({ type: 'message', id, role: 'ASSISTANT', content: id, createdAt: new Date(now).toISOString(), ...extra } as never)
  }
  const chat: Chat = { id: 'chat-1', participants: [], sceneState: null, messageCount: 0, contextSummary: null }
  const read = jest.mocked(updateSceneState)
  read.mockReset().mockResolvedValue({ success: true, result: { location: 'Garden', characters: [] } } as never)
  jest.mocked(getRepositories).mockReturnValue({
    disguiseTimeline: { findByChatId: async () => [] },
    chats: { findById: async () => chat, getMessages: async () => events, update: async (_: string, p: object) => Object.assign(chat, p) },
    characters: { findById: async () => null, findNamesByIds: async () => new Map() },
    connections: { findById: async () => ({ id: 'c', provider: 'OPENAI' }), findAll: async () => [] },
  } as never)

  for (let w = 0; w < standing; w++) add(`whisper-${w}`, { targetParticipantIds: ['p2'] })
  const missed: string[] = []
  for (let turn = 0; turn < turns; turn++) {
    noise(turn, add, (id) => { events = events.filter((e) => e.id !== id) })
    const said = [`line-${turn}-a`, `line-${turn}-b`, `line-${turn}-c`, `line-${turn}-d`]
    for (const id of said) add(id)
    chat.messageCount = events.filter((e) => countsAsVisibleMessage(e as never)).length
    now += 1000
    jest.setSystemTime(now)
    const calls = read.mock.calls.length
    await handleSceneStateTracking({ id: 'j', payload: { chatId: 'chat-1', characterIds: [], connectionProfileId: 'c' } } as never)
    const got = read.mock.calls.length === calls ? [] : read.mock.calls.at(-1)![0].recentMessages.map((m) => m.content)
    missed.push(...said.filter((id) => !got.includes(id)))
  }
  return missed
}

it.each([0, 3, 6, 20])('with %i standing whispers', async (whispers) => {
  expect(await unread(8, () => {}, whispers)).toEqual([])
})

it('with Staff notes posted every turn', async () => {
  expect(await unread(8, (turn, add) => {
    add(`host-${turn}`, { systemSender: 'host', systemKind: 'status:active->silent' })
    add(`aurora-${turn}`, { systemSender: 'aurora', systemKind: 'outfit' })
  })).toEqual([])
})

it('with recall notes that replace one another, so that the count grows by less than was said', async () => {
  expect(await unread(8, (turn, add, sweep) => {
    for (const seat of ['a', 'b', 'c', 'd', 'e']) {
      sweep(`recall-${seat}-${turn - 1}`)
      add(`recall-${seat}-${turn}`, { systemSender: 'commonplaceBook', targetParticipantIds: [seat] })
    }
  })).toEqual([])
})

it('reads the lines that came while the last pass was running', async () => {
  // Judged by the count: the line is older than the time the pass was filed.
  expect(await unread(3, () => {})).toEqual([])
  const chat = await getRepositories().chats.findById('chat-1') as unknown as Chat
  const events = await getRepositories().chats.getMessages('chat-1') as unknown as object[]
  events.push({ type: 'message', id: 'late', role: 'USER', content: 'late', createdAt: '2026-01-01T00:00:01.500Z' })
  chat.messageCount += 1
  jest.mocked(updateSceneState).mockClear()
  await handleSceneStateTracking({ id: 'j', payload: { chatId: 'chat-1', characterIds: [], connectionProfileId: 'c' } } as never)
  expect(jest.mocked(updateSceneState).mock.calls[0][0].recentMessages.map((m) => m.content)).toEqual(['line-2-c', 'line-2-d', 'late'])
})
