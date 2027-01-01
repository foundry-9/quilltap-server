/**
 * `resolveChatExtractionProfileId` is the connection profile a by-hand
 * extraction of one chat runs on (queue-memories, reextract-memories, an edited
 * Salon line's "regenerate on save"): the anchor every by-hand job on a chat
 * has. Null only when there is no profile; the callers then retire nothing.
 * `pickExtractionConnectionProfileId` is what the seats name, live or not.
 */

jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(),
}))

import { defaultInstanceSettings, getInstanceSettings } from '@/lib/instance-settings'
import { pickExtractionConnectionProfileId, resolveChatExtractionProfileId } from '@/lib/memory/extraction'
import { useFakeRepositories, type FakeRepositories } from '../../../../helpers/fake-repositories'

const seat = (connectionProfileId: string | null, over: object = {}) =>
  ({ type: 'CHARACTER', controlledBy: 'llm', status: 'active', connectionProfileId, ...over })
const chat = (...participants: object[]) => ({ participants }) as never
const profiles = (...rows: object[]) => rows.map((row) => ({ provider: 'OPENAI', modelName: 'small', parameters: {}, ...row })) as never

let repos: FakeRepositories

beforeEach(() => {
  jest.mocked(getInstanceSettings).mockResolvedValue(defaultInstanceSettings())
  repos = useFakeRepositories({
    connections: { findAllOrThrow: async () => profiles({ id: 'p-first' }, { id: 'p-llm' }, { id: 'p-user' }, { id: 'p-default', isDefault: true }) },
  })
})

it('prefers the profile of a present model seat', async () => {
  await expect(resolveChatExtractionProfileId(chat(seat('p-user', { controlledBy: 'user' }), seat('p-llm')))).resolves.toBe('p-llm')
})

it('passes over a profile that is gone, and then takes the default one', async () => {
  await expect(resolveChatExtractionProfileId(chat(seat('p-gone'), seat('p-llm')))).resolves.toBe('p-llm')
  await expect(resolveChatExtractionProfileId(chat(seat('p-gone')))).resolves.toBe('p-default')
  await expect(resolveChatExtractionProfileId(chat())).resolves.toBe('p-default')
})

it('is null when there is no profile, and throws when they cannot be read', async () => {
  repos.mocks.connections.findAllOrThrow.mockResolvedValue([])
  await expect(resolveChatExtractionProfileId(chat(seat('p-llm')))).resolves.toBeNull()
  repos.failReads('connections', 'findAllOrThrow')
  await expect(resolveChatExtractionProfileId(chat(seat('p-llm')))).rejects.toMatchObject({ code: 'READ_FAILED' })
})

describe('pickExtractionConnectionProfileId', () => {
  it('prefers a model seat, else any seat with a profile', () => {
    expect(pickExtractionConnectionProfileId(chat(seat('p-user', { controlledBy: 'user' }), seat('p-llm')))).toBe('p-llm')
    expect(pickExtractionConnectionProfileId(chat(seat('p-user', { controlledBy: 'user' })))).toBe('p-user')
    expect(pickExtractionConnectionProfileId(chat(seat(null)))).toBeNull()
  })

  it('skips a removed seat', () => {
    expect(pickExtractionConnectionProfileId(chat(seat('p-first', { status: 'removed' }), seat('p-llm')))).toBe('p-llm')
    expect(pickExtractionConnectionProfileId(chat(seat('p-first', { status: 'removed' })))).toBeNull()
  })
})
