/** The model that drafts a history is chosen from what could be read, never around what could not. */

import { withStrictRepositoryFailures as asAfterTheFlip } from '@/lib/database/repositories/strict-failures'
import { resolveHistoryRoute } from '@/lib/history/route'
import { getHistorySettings, getInstanceSettings } from '@/lib/instance-settings'
import { useFakeRepositories, type FakeRepositories } from '../../../helpers/fake-repositories'

jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getHistorySettings: jest.fn(),
  getInstanceSettings: jest.fn(),
}))

const profile = { id: 'own', provider: 'OPENAI', modelName: 'model', parameters: {} } as never
const chat = { id: 'chat-1', participants: [], conciergeMode: null } as never
let repos: FakeRepositories

beforeEach(() => {
  jest.mocked(getHistorySettings).mockResolvedValue({ profileId: 'own' } as never)
  jest.mocked(getInstanceSettings).mockResolvedValue({} as never)
  repos = useFakeRepositories({ connections: { findAllOrThrow: async () => [profile] } })
})

it('drafts nothing when the profiles an Unmoderated chat may go to cannot be read', async () => {
  repos.failReads('connections', 'findAllOrThrow')
  await expect(asAfterTheFlip(() => resolveHistoryRoute(chat))).rejects.toMatchObject({ code: 'READ_FAILED' })
})

it('drafts with the chosen profile when they can', async () => {
  await expect(resolveHistoryRoute(chat)).resolves.toMatchObject({ profile: { id: 'own' }, uncensoredFallback: { availableProfiles: [profile] } })
  expect(repos.mocks.connections.findAllOrThrow).toHaveBeenCalledTimes(1)
})

describe('with no drafting profile of its own', () => {
  const named = (id: string, over: object = {}) => ({ id, provider: 'OPENAI', modelName: 'model', parameters: {}, ...over })
  const seat = (connectionProfileId: string, status = 'active') => ({ id: connectionProfileId, type: 'CHARACTER', controlledBy: 'llm', status, connectionProfileId })
  const draftsOn = async (...participants: object[]) =>
    (await resolveHistoryRoute({ id: 'chat-1', participants, conciergeMode: null } as never))?.profile.id ?? null

  beforeEach(() => {
    jest.mocked(getHistorySettings).mockResolvedValue({ profileId: null } as never)
    const all = [named('first'), named('default', { isDefault: true }), named('second')] as never
    repos.mocks.connections.findAllOrThrow.mockResolvedValue(all)
  })

  it('passes over a seat that was removed or whose profile is gone, and then takes the default', async () => {
    await expect(draftsOn(seat('first', 'removed'), seat('gone'), seat('second'))).resolves.toBe('second')
    await expect(draftsOn(seat('gone'))).resolves.toBe('default')
  })

  it('drafts nothing when the profiles cannot be read, and takes none for gone', async () => {
    repos.failReads('connections', 'findAllOrThrow')
    await expect(draftsOn(seat('second'))).rejects.toMatchObject({ code: 'READ_FAILED' })
  })
})
