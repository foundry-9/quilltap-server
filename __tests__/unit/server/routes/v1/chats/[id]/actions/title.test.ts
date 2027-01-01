/**
 * Regenerate Title: the first present model seat's own connection anchors the
 * background model, an Unmoderated chat is titled on the uncensored desk, the
 * help chats have their own prompt, the new title goes through
 * `applyAutoTitle`, and a failure leaves the title as it was.
 */

import { applyAutoTitle } from '@/lib/chat/auto-title'
import { defaultInstanceSettings, getInstanceSettings } from '@/lib/instance-settings'
import { titleChat, titleHelpChat } from '@/lib/memory/cheap-llm-tasks'
import { InvalidSettingError } from '@/lib/instance-settings/errors'
import { handleRegenerateTitle } from '@/server/routes/v1/chats/[id]/actions/title'
import { useFakeRepositories, type FakeRepositories } from '@/__tests__/helpers/fake-repositories'

jest.mock('@/lib/chat/auto-title', () => ({ applyAutoTitle: jest.fn() }))
jest.mock('@/lib/chat/speaker-names', () => ({ loadSpeakerNames: jest.fn(async () => new Map([['seat-1', 'Wilhelmina']])) }))
jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(),
}))
jest.mock('@/lib/memory/cheap-llm-tasks', () => ({
  ...jest.requireActual('@/lib/memory/cheap-llm-tasks'),
  titleChat: jest.fn(),
  titleHelpChat: jest.fn(),
}))

const LINES = [{ type: 'message', id: 'm-1', role: 'USER', content: 'The ferry leaves at nine.' }]
const profile = (id: string, over: object = {}) => ({ id, provider: 'OPENAI', modelName: `${id}-model`, parameters: {}, ...over })
const PROFILES = [profile('first'), profile('seated'), profile('desk', { isDangerousCompatible: true })]
const seat = (over: object = {}) => ({ id: 'seat-1', type: 'CHARACTER', controlledBy: 'llm', status: 'active', connectionProfileId: 'seated', ...over })

let fake: FakeRepositories
const withProfiles = (profiles: object[]) => {
  fake.mocks.connections.findAll.mockResolvedValue(profiles as never)
  fake.mocks.connections.findAllOrThrow.mockResolvedValue(profiles as never)
}
const ask = (chat: object = {}) =>
  handleRegenerateTitle('chat-1', { id: 'chat-1', chatType: 'salon', participants: [seat()], ...chat } as never, { user: { id: 'u1' }, repos: fake.container } as never)
/** The connection profile the title was asked of. */
const askedOf = (model: typeof titleChat | typeof titleHelpChat = titleChat) => jest.mocked(model).mock.calls[0][2].connectionProfileId

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getInstanceSettings).mockResolvedValue(defaultInstanceSettings())
  fake = useFakeRepositories({ chats: { getMessages: async () => LINES as never } })
  withProfiles(PROFILES)
  jest.mocked(titleChat).mockResolvedValue({ success: true, result: 'The Nine O’Clock Ferry' } as never)
  jest.mocked(titleHelpChat).mockResolvedValue({ success: true, result: 'Ferries Explained' } as never)
})

it('titles the chat on the seat’s own connection, over a title given by hand', async () => {
  expect(await (await ask()).json()).toEqual({ success: true, title: 'The Nine O’Clock Ferry' })
  expect(askedOf()).toBe('seated')
  expect(applyAutoTitle).toHaveBeenCalledWith(expect.objectContaining({ chatId: 'chat-1', title: 'The Nine O’Clock Ferry', clearManualRename: true, source: 'regenerate' }))
  expect(titleHelpChat).not.toHaveBeenCalled()
})

it('titles an Unmoderated chat on the uncensored desk (L125)', async () => {
  expect((await ask({ conciergeMode: 'unmoderated' })).status).toBe(200)
  expect(askedOf()).toBe('desk')
})

it.each(['moderated', 'locked'])('titles a %s chat on the seat’s own connection', async (conciergeMode) => {
  await ask({ conciergeMode })
  expect(askedOf()).toBe('seated')
})

it('uses the help prompt for a help chat', async () => {
  expect((await (await ask({ chatType: 'help', participants: [] })).json()).title).toBe('Ferries Explained')
  expect(askedOf(titleHelpChat)).toBe('first')
  expect(titleChat).not.toHaveBeenCalled()
})

it('changes nothing when there is nothing to read, no connection, or no answer', async () => {
  fake.mocks.chats.getMessages.mockResolvedValueOnce([])
  expect((await ask()).status).toBe(400)
  withProfiles([])
  expect((await ask()).status).toBe(400)
  expect(titleChat).not.toHaveBeenCalled()
  withProfiles(PROFILES)
  jest.mocked(titleChat).mockResolvedValueOnce({ success: false, error: 'The model declined' } as never)
  expect((await ask()).status).toBe(500)
  expect(applyAutoTitle).not.toHaveBeenCalled()
})

it('does not say there is no connection when the profiles cannot be read', async () => {
  fake.failReads('connections', 'findAll', 'findAllOrThrow')
  expect((await ask()).status).toBe(500)
  expect(titleChat).not.toHaveBeenCalled()
})

it('asks no model while the settings that choose it are damaged', async () => {
  jest.mocked(getInstanceSettings).mockRejectedValue(new InvalidSettingError('conciergeSettings', 40, ['enabled']))
  expect((await ask()).status).toBe(500)
  expect(jest.mocked(getInstanceSettings)).toHaveBeenCalledWith({ require: ['cheapLLMSettings', 'conciergeSettings'] })
  expect(titleChat).not.toHaveBeenCalled()
})

describe('whispers stay out of the title, which everyone sees', () => {
  const WHISPER = { type: 'message', id: 'm-2', role: 'ASSISTANT', content: 'The strongbox is under the ferry’s third bench.', targetParticipantIds: ['seat-1'] }

  it.each([
    ['a chat', titleChat, {}],
    ['a help chat', titleHelpChat, { chatType: 'help' }],
  ])('sends the title model only what the whole room heard, in %s', async (_name, model, chat) => {
    fake.mocks.chats.getMessages.mockResolvedValueOnce([...LINES, WHISPER] as never)
    expect((await ask(chat)).status).toBe(200)
    expect(jest.mocked(model).mock.calls[0][0].map((line) => line.content)).toEqual(['The ferry leaves at nine.'])
  })

  it('leaves the title alone when there is nothing but whispers', async () => {
    fake.mocks.chats.getMessages.mockResolvedValueOnce([WHISPER] as never)
    expect((await ask()).status).toBe(400)
    expect(titleChat).not.toHaveBeenCalled()
    expect(applyAutoTitle).not.toHaveBeenCalled()
  })
})
