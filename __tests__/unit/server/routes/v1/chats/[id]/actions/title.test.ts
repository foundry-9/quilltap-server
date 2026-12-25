/**
 * Regenerate Title: the seat's own connection chooses the cheap model, the
 * help chats have their own prompt, the new title goes through `applyAutoTitle`,
 * and a failure leaves the title as it was.
 */

import { applyAutoTitle } from '@/lib/chat/auto-title'
import { getInstanceSettings } from '@/lib/instance-settings'
import { getCheapLLMProvider } from '@/lib/llm/cheap-llm'
import { titleChat, titleHelpChat } from '@/lib/memory/cheap-llm-tasks'
import { handleRegenerateTitle } from '@/server/routes/v1/chats/[id]/actions/title'

jest.mock('@/lib/chat/auto-title', () => ({ applyAutoTitle: jest.fn() }))
jest.mock('@/lib/chat/speaker-names', () => ({ loadSpeakerNames: jest.fn(async () => new Map([['seat-1', 'Wilhelmina']])) }))
jest.mock('@/lib/instance-settings', () => ({ getInstanceSettings: jest.fn() }))
jest.mock('@/lib/llm/cheap-llm', () => ({ getCheapLLMProvider: jest.fn() }))
jest.mock('@/lib/memory/cheap-llm-tasks', () => ({
  ...jest.requireActual('@/lib/memory/cheap-llm-tasks'),
  titleChat: jest.fn(),
  titleHelpChat: jest.fn(),
}))

const LINES = [{ type: 'message', id: 'm-1', role: 'USER', content: 'The ferry leaves at nine.' }]
const profiles = [{ id: 'first' }, { id: 'seated' }]
const repos = { connections: { findAll: jest.fn() }, chats: { getMessages: jest.fn() } }
const ask = (chat: object = {}) =>
  handleRegenerateTitle('chat-1', { chatType: 'salon', participants: [{ type: 'CHARACTER', connectionProfileId: 'seated' }], ...chat } as never, { user: { id: 'u1' }, repos } as never)

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getInstanceSettings).mockResolvedValue({ cheapLLMSettings: { strategy: 'PROVIDER_CHEAPEST', fallbackToLocal: true } } as never)
  jest.mocked(getCheapLLMProvider).mockReturnValue({ provider: 'OPENAI', modelName: 'small' } as never)
  repos.connections.findAll.mockResolvedValue(profiles)
  repos.chats.getMessages.mockResolvedValue(LINES)
  jest.mocked(titleChat).mockResolvedValue({ success: true, result: 'The Nine O’Clock Ferry' } as never)
  jest.mocked(titleHelpChat).mockResolvedValue({ success: true, result: 'Ferries Explained' } as never)
})

it('titles the chat on the seat’s own connection, over a title given by hand', async () => {
  expect(await (await ask()).json()).toEqual({ success: true, title: 'The Nine O’Clock Ferry' })
  expect(jest.mocked(getCheapLLMProvider).mock.calls[0][0]).toBe(profiles[1])
  expect(applyAutoTitle).toHaveBeenCalledWith(expect.objectContaining({ chatId: 'chat-1', title: 'The Nine O’Clock Ferry', clearManualRename: true, source: 'regenerate' }))
  expect(titleHelpChat).not.toHaveBeenCalled()
})

it('uses the help prompt for a help chat', async () => {
  expect((await (await ask({ chatType: 'help', participants: [] })).json()).title).toBe('Ferries Explained')
  expect(jest.mocked(getCheapLLMProvider).mock.calls[0][0]).toBe(profiles[0])
  expect(titleChat).not.toHaveBeenCalled()
})

it('changes nothing when there is nothing to read, no connection, or no answer', async () => {
  repos.chats.getMessages.mockResolvedValueOnce([])
  expect((await ask()).status).toBe(400)
  repos.connections.findAll.mockResolvedValueOnce([])
  expect((await ask()).status).toBe(400)
  expect(titleChat).not.toHaveBeenCalled()
  jest.mocked(titleChat).mockResolvedValueOnce({ success: false, error: 'The model declined' } as never)
  expect((await ask()).status).toBe(500)
  expect(applyAutoTitle).not.toHaveBeenCalled()
})

describe('whispers stay out of the title, which everyone sees', () => {
  const WHISPER = { type: 'message', id: 'm-2', role: 'ASSISTANT', content: 'The strongbox is under the ferry’s third bench.', targetParticipantIds: ['seat-1'] }

  it.each([
    ['a chat', titleChat, {}],
    ['a help chat', titleHelpChat, { chatType: 'help' }],
  ])('sends the title model only what the whole room heard, in %s', async (_name, model, chat) => {
    repos.chats.getMessages.mockResolvedValueOnce([...LINES, WHISPER])
    expect((await ask(chat)).status).toBe(200)
    expect(jest.mocked(model).mock.calls[0][0].map((line) => line.content)).toEqual(['The ferry leaves at nine.'])
  })

  it('leaves the title alone when there is nothing but whispers', async () => {
    repos.chats.getMessages.mockResolvedValueOnce([WHISPER])
    expect((await ask()).status).toBe(400)
    expect(titleChat).not.toHaveBeenCalled()
    expect(applyAutoTitle).not.toHaveBeenCalled()
  })
})
