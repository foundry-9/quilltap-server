/**
 * POST /api/v1/memories?action=regenerate-all clears the queued extraction
 * jobs and enqueues the sweep that covers their turns again. A refusal, or a
 * read that fails, must come before the clearing: those jobs are the only
 * record that the turns still wait to be read.
 */

import { getServerSession } from '@/lib/auth/session'
import { useFakeRepositories, type FakeRepositories } from '../../helpers/fake-repositories'

const mockEnqueueSweep = jest.fn()
jest.mock('@/lib/background-jobs/queue-service', () => ({
  enqueueMemoryRegenerateAll: (...args: unknown[]) => mockEnqueueSweep(...args),
}))
// Two mocks, because the two fail differently: the lenient read never rejects.
const mockLenientSettings = jest.fn()
const mockStrictSettings = jest.fn()
jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('../../helpers/memory-setting-getters').memorySettingGetters(),
  getInstanceSettings: () => mockLenientSettings(),
  getInstanceSettingsOrThrow: () => mockStrictSettings(),
}))

import { UNFINISHED } from '@/lib/schemas/job-status-sets'
import { defaultInstanceSettings } from '@/lib/instance-settings/keys'
import { damageMemorySetting, MEMORY_SETTING_NAMES } from '../../helpers/memory-setting-getters'
import { POST } from '@/server/routes/v1/memories/route'

const profile = (id: string, over: Record<string, unknown> = {}) =>
  ({ id, name: id, isCheap: false, isDangerousCompatible: false, ...over })

let repos: FakeRepositories
/** What happened, in order. */
let steps: string[]

const press = () => POST(new Request('http://localhost:3000/api/v1/memories?action=regenerate-all', { method: 'POST', body: '{}' }))

function withProfiles(profiles: unknown[]) {
  repos.mocks.connections.findAll.mockResolvedValue(profiles as never)
  repos.mocks.connections.findAllOrThrow.mockResolvedValue(profiles as never)
}

beforeEach(() => {
  jest.clearAllMocks()
  steps = []
  jest.mocked(getServerSession).mockResolvedValue({ user: { id: 'user-1' } } as never)
  repos = useFakeRepositories({
    users: { findById: async () => ({ id: 'user-1' }) as never },
    backgroundJobs: { deleteByTypesAndStatuses: async () => { steps.push('clear'); return 3 } },
  })
  withProfiles([profile('first'), profile('cheap', { isCheap: true })])
  const settings = { ...defaultInstanceSettings(), cheapLLMSettings: { defaultCheapProfileId: 'cheap' } }
  mockLenientSettings.mockResolvedValue(settings)
  mockStrictSettings.mockResolvedValue(settings)
  mockEnqueueSweep.mockImplementation(async () => { steps.push('enqueue'); return { jobId: 'job-1', isNew: true } })
})

it('refuses with a 400 and clears nothing when there is no connection profile', async () => {
  withProfiles([])
  const res = await press()
  expect(res.status).toBe(400)
  expect((await res.json()).error).toContain('No connection profiles found')
  expect(steps).toEqual([])
})

it('clears nothing when the connection profiles cannot be read, and does not say there are none', async () => {
  repos.failReads('connections', 'findAll', 'findAllOrThrow')
  const res = await press()
  expect(res.status).toBe(503)
  expect(await res.json()).toMatchObject({ code: 'READ_FAILED' })
  expect(steps).toEqual([])
})

it('clears nothing when the settings that choose the profile cannot be read', async () => {
  // What a failed read really looks like from each: the lenient one answers the
  // defaults, which name no cheap profile, so the sweep would take the first.
  mockLenientSettings.mockResolvedValue(defaultInstanceSettings())
  mockStrictSettings.mockRejectedValue(new Error('disk I/O error'))
  const res = await press()
  expect(steps).toEqual([])
  expect(mockEnqueueSweep).not.toHaveBeenCalled()
  expect(res.status).toBe(500)
})

// Every job of the sweep reads the five together, so any one of them stops it.
it.each(MEMORY_SETTING_NAMES)('refuses, clearing nothing, while %s is damaged, and names the cards', async (setting) => {
  damageMemorySetting(setting)
  const res = await press()
  expect(steps).toEqual([])
  expect(res.status).toBe(409)
  expect((await res.json()).error).toContain('Context & Memory')
})

it('clears the earlier jobs, a closed scene\'s excepted, and then enqueues the sweep', async () => {
  const res = await press()
  expect(res.status).toBe(200)
  expect(steps).toEqual(['clear', 'enqueue'])
  expect(repos.mocks.backgroundJobs.deleteByTypesAndStatuses).toHaveBeenCalledWith(
    ['MEMORY_REGENERATE_ALL', 'MEMORY_REGENERATE_CHAT', 'MEMORY_EXTRACTION'],
    UNFINISHED,
    { exceptPass: 'scene-close' },
  )
  expect(mockEnqueueSweep).toHaveBeenCalledWith({ standardProfileId: 'cheap', dangerousProfileId: 'cheap' })
  expect(await res.json()).toMatchObject({ success: true, jobId: 'job-1', isNew: true, cleared: 3 })
})

it('a second press clears the first sweep and starts over', async () => {
  await press()
  await press()
  expect(steps).toEqual(['clear', 'enqueue', 'clear', 'enqueue'])
})
