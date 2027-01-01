/**
 * The one resolver for the model of background work on a chat: which profile
 * the work is anchored on, which purposes go to the uncensored desk, and that
 * neither a failed read nor a damaged setting is taken for an answer. The
 * settings are read from a real table.
 */

jest.mock('@/lib/database/backends/sqlite/client', () => ({
  getRawDatabase: jest.fn(() => (global as Record<string, unknown>).__instanceSettingsDb),
}))

import { resolveChatBackgroundModel, type ChatJobPurpose } from '@/lib/llm/chat-background-model'
import { openInstanceSettingsTable, type InstanceSettingsTable } from '../../../helpers/instance-settings-table'
import { useFakeRepositories, type FakeRepositories } from '../../../helpers/fake-repositories'

const profile = (id: string, over: object = {}) => ({ id, provider: 'OPENAI', modelName: `${id}-model`, parameters: {}, ...over })
const seat = (connectionProfileId: string | null, over: object = {}) =>
  ({ id: `seat-${connectionProfileId}`, type: 'CHARACTER', controlledBy: 'llm', status: 'active', connectionProfileId, ...over })
const PROFILES = [profile('first'), profile('seated'), profile('default', { isDefault: true }), profile('desk', { isDangerousCompatible: true })]

let table: InstanceSettingsTable
let repos: FakeRepositories

const resolve = (chat: object, purpose: ChatJobPurpose = 'title', options?: { preferredProfileId?: string | null }) =>
  resolveChatBackgroundModel({ participants: [], ...chat } as never, purpose, options)
const anchorOf = async (...participants: object[]) => {
  const model = await resolve({ participants })
  return model.ok ? model.anchor.id : model.code
}

beforeEach(() => {
  table = openInstanceSettingsTable()
  repos = useFakeRepositories({ connections: { findAllOrThrow: async () => PROFILES as never } })
})
afterEach(() => table.close())

describe('the anchor', () => {
  it('is the first present model seat whose profile exists, in seat order', async () => {
    await expect(anchorOf(
      seat('first', { status: 'removed' }),
      seat('first', { status: 'absent' }),
      seat('first', { controlledBy: 'user' }),
      seat('first', { type: 'USER' }),
      seat(null),
      seat('gone'),
      seat('seated', { status: 'silent' }),
      seat('first'),
    )).resolves.toBe('seated')
  })

  it('is the default profile when no present seat has a live one, and the first when none is the default', async () => {
    await expect(anchorOf(seat('gone'))).resolves.toBe('default')
    repos.mocks.connections.findAllOrThrow.mockResolvedValue([profile('first'), profile('seated')] as never)
    await expect(anchorOf(seat('gone'))).resolves.toBe('first')
  })

  it('is the profile a job was given while it exists, and then the seats’', async () => {
    const chat = { participants: [seat('seated')] }
    await expect(resolve(chat, 'title', { preferredProfileId: 'first' })).resolves.toMatchObject({ anchor: { id: 'first' } })
    await expect(resolve(chat, 'title', { preferredProfileId: 'gone' })).resolves.toMatchObject({ anchor: { id: 'seated' } })
  })

  it('is missing only when there is no profile', async () => {
    repos.mocks.connections.findAllOrThrow.mockResolvedValue([])
    await expect(resolve({ participants: [seat('gone')] })).resolves.toEqual({
      ok: false, code: 'NO_PROFILE', message: 'No connection profiles available',
    })
  })
})

describe('the model', () => {
  it('is what the Cheap LLM settings choose', async () => {
    table.store('cheapLLMSettings', { defaultCheapProfileId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' })
    repos.mocks.connections.findAllOrThrow.mockResolvedValue([...PROFILES, profile('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')] as never)
    await expect(resolve({ participants: [seat('seated')] })).resolves.toMatchObject({
      anchor: { id: 'seated' }, selection: { connectionProfileId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }, uncensored: false,
    })
  })

  it.each<[ChatJobPurpose, string]>([
    ['title', 'desk'], ['summary', 'desk'], ['extraction', 'desk'], ['recall-replay', 'desk'], ['danger-classification', 'seated'],
  ])('of an Unmoderated chat, for %s, is asked of %s', async (purpose, asked) => {
    await expect(resolve({ participants: [seat('seated')], conciergeMode: 'unmoderated' }, purpose)).resolves.toMatchObject({
      anchor: { id: 'seated' }, selection: { connectionProfileId: asked }, uncensored: asked === 'desk',
    })
  })

  it.each([
    ['a Moderated chat', { conciergeMode: 'moderated' }],
    ['a Locked chat', { conciergeMode: 'locked' }],
    ['a help chat', { conciergeMode: 'unmoderated', chatType: 'help' }],
  ])('of %s is never asked of the desk', async (_what, chat) => {
    await expect(resolve({ participants: [seat('seated')], ...chat })).resolves.toMatchObject({
      selection: { connectionProfileId: 'seated' }, uncensored: false,
    })
  })

  it('of an Unmoderated chat is not asked of the desk while the Concierge is off duty', async () => {
    table.store('conciergeSettings', { enabled: false })
    await expect(resolve({ participants: [seat('seated')], conciergeMode: 'unmoderated' })).resolves.toMatchObject({
      selection: { connectionProfileId: 'seated' }, uncensored: false,
    })
  })
})

describe('what could not be read', () => {
  it('is no answer, for the profiles', async () => {
    repos.failReads('connections', 'findAllOrThrow')
    await expect(resolve({})).rejects.toMatchObject({ code: 'READ_FAILED' })
  })

  it('is no answer, for the settings', async () => {
    table.failNextReads(1)
    await expect(resolve({})).rejects.toMatchObject({ code: 'READ_FAILED' })
  })

  it.each([
    ['cheapLLMSettings', { strategy: 'USER_DEFINED', defaultCheapProfileId: 7 }],
    ['conciergeSettings', { enabled: false, autoSwitchAfterRefusals: 'two' }],
  ])('is no default, for damaged %s', async (key, value) => {
    table.store(key, value)
    await expect(resolve({})).rejects.toMatchObject({ name: 'InvalidSettingError', id: key })
  })
})
