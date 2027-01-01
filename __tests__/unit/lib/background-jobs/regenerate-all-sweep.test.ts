/**
 * Which profiles "Delete and regenerate all memories" sends the chats to, and
 * that a damaged setting which would choose them stops it before an earlier
 * job is cleared. The settings are read from a real table.
 */

const mockEnqueueSweep = jest.fn()
jest.mock('@/lib/background-jobs/queue-service', () => ({
  enqueueMemoryRegenerateAll: (...args: unknown[]) => mockEnqueueSweep(...args),
}))
jest.mock('@/lib/database/backends/sqlite/client', () => ({
  getRawDatabase: jest.fn(() => (global as Record<string, unknown>).__instanceSettingsDb),
}))

import { startRegenerateAll } from '@/lib/background-jobs/regenerate-all-sweep'
import { openInstanceSettingsTable, type InstanceSettingsTable } from '../../../helpers/instance-settings-table'
import { useFakeRepositories, type FakeRepositories } from '../../../helpers/fake-repositories'

const FIRST = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const DEFAULT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const CHEAP = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const PROFILES = [{ id: FIRST }, { id: DEFAULT, isDefault: true }, { id: CHEAP }]

let table: InstanceSettingsTable
let repos: FakeRepositories

const withProfiles = (profiles: object[]) => repos.mocks.connections.findAllOrThrow.mockResolvedValue(profiles as never)

beforeEach(() => {
  jest.clearAllMocks()
  table = openInstanceSettingsTable()
  repos = useFakeRepositories({ backgroundJobs: { deleteByTypesAndStatuses: async () => 0 } })
  withProfiles(PROFILES)
  mockEnqueueSweep.mockResolvedValue({ jobId: 'job-1', isNew: true })
})
afterEach(() => table.close())

it('runs on the default profile, and not on the first one it reads (L150)', async () => {
  await startRegenerateAll()
  expect(mockEnqueueSweep).toHaveBeenCalledWith({ standardProfileId: DEFAULT, dangerousProfileId: DEFAULT })
})

it('runs on the default cheap profile when one is named', async () => {
  table.store('cheapLLMSettings', { defaultCheapProfileId: CHEAP })
  await startRegenerateAll()
  expect(mockEnqueueSweep).toHaveBeenCalledWith({ standardProfileId: CHEAP, dangerousProfileId: CHEAP })
})

it('takes the default profile when the named cheap one is gone, and the first when none is the default', async () => {
  table.store('cheapLLMSettings', { defaultCheapProfileId: CHEAP })
  withProfiles(PROFILES.slice(0, 2))
  await startRegenerateAll()
  withProfiles([{ id: FIRST }])
  await startRegenerateAll()
  expect(mockEnqueueSweep.mock.calls.map(([sent]) => sent.standardProfileId)).toEqual([DEFAULT, FIRST])
})

it.each([
  ['cheapLLMSettings', { strategy: 'USER_DEFINED', defaultCheapProfileId: 7 }],
  ['conciergeSettings', { enabled: false, autoSwitchAfterRefusals: 'two' }],
])('clears and queues nothing while the stored %s are damaged', async (key, value) => {
  table.store(key, value)
  await expect(startRegenerateAll()).rejects.toMatchObject({ name: 'InvalidSettingError', id: key })
  expect(repos.mocks.backgroundJobs.deleteByTypesAndStatuses).not.toHaveBeenCalled()
  expect(mockEnqueueSweep).not.toHaveBeenCalled()
})

it('clears and queues nothing when the profiles cannot be read', async () => {
  repos.failReads('connections', 'findAllOrThrow')
  await expect(startRegenerateAll()).rejects.toMatchObject({ code: 'READ_FAILED' })
  expect(repos.mocks.backgroundJobs.deleteByTypesAndStatuses).not.toHaveBeenCalled()
  expect(mockEnqueueSweep).not.toHaveBeenCalled()
})
