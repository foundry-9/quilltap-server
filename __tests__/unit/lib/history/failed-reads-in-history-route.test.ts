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
  repos = useFakeRepositories({ connections: { findById: async () => profile, findAll: async () => [profile] } })
})

it('drafts nothing when the profiles an Unmoderated chat may go to cannot be read', async () => {
  repos.failReads('connections', 'findAll')
  await expect(asAfterTheFlip(() => resolveHistoryRoute(chat))).rejects.toMatchObject({ code: 'READ_FAILED' })
})

it('drafts with the chosen profile when they can', async () => {
  await expect(resolveHistoryRoute(chat)).resolves.toMatchObject({ profile: { id: 'own' }, uncensoredFallback: expect.any(Object) })
})
