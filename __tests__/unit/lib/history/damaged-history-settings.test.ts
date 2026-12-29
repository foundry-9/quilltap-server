/**
 * The Running Histories setting while it is damaged (refactor 5.1, S1.P14).
 *
 * It names the model that drafts, which can be a model on the operator's own
 * machine. A damaged value does not say which, so nothing is drafted on
 * another model in its place, and the refusal names the card that mends it.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})
jest.mock('@/lib/database/backends/sqlite/client', () => ({
  getRawDatabase: jest.fn(() => (global as Record<string, unknown>).__instanceSettingsDb),
}))
jest.mock('@/lib/memory/cheap-llm-tasks/core-execution', () => ({ executeCheapLLMTask: jest.fn() }))
jest.mock('@/lib/history/store', () => ({
  ...jest.requireActual('@/lib/history/store'),
  resolveHistoryOwnerStore: jest.fn(async () => null),
}))
jest.mock('@/lib/background-jobs/queue-service', () => ({
  enqueueHistorySweep: jest.fn(),
  isHistorySweepInFlight: jest.fn(async () => false),
}))
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }))

import { enqueueHistorySweep } from '@/lib/background-jobs/queue-service'
import { handleHistorySweepNow } from '@/lib/history/routes/owner-history-actions'
import { resolveHistoryRoute } from '@/lib/history/route'
import { executeCheapLLMTask } from '@/lib/memory/cheap-llm-tasks/core-execution'
import { handleSceneCloseStanding } from '@/lib/scene-close/routes/scene-close-actions'
import { useFakeRepositories, type FakeRepositories } from '../../../helpers/fake-repositories'
import { openInstanceSettingsTable, type InstanceSettingsTable } from '../../../helpers/instance-settings-table'

const PROJECT = '11111111-1111-4111-8111-111111111111'
const PROFILE = '66666666-6666-4666-8666-666666666666'
const DAMAGED = { profileId: PROFILE, standingFactsCapWords: 'plenty', recentEntries: 5 }

let table: InstanceSettingsTable
let repos: FakeRepositories

beforeEach(() => {
  jest.clearAllMocks()
  table = openInstanceSettingsTable()
  repos = useFakeRepositories({
    chats: { findById: async () => ({ id: 'chat-1', participants: [] }) as never },
    histories: { findByOwner: async () => ({ id: 'history-1' }) as never },
    connections: { findById: async () => null, findDefault: async () => ({ id: 'another', provider: 'OPENAI', modelName: 'm' }) as never },
  })
})
afterEach(() => table.close())

it('names the card, and drafts on no other model', async () => {
  table.store('history', DAMAGED)
  await expect(resolveHistoryRoute(null)).rejects.toMatchObject({
    name: 'HistorySettingsDamagedError',
    message: expect.stringContaining('Running Histories'),
  })
  expect(repos.mocks.connections.findDefault).not.toHaveBeenCalled()
})

it('drafts nothing for a chat while the Concierge settings are damaged, on whichever model', async () => {
  table.store('conciergeSettings', { enabled: false, autoSwitchAfterRefusals: 'two' })
  repos.mocks.connections.findAll.mockResolvedValue([])
  await expect(resolveHistoryRoute({ id: 'chat-1', participants: [], conciergeMode: 'unmoderated' } as never))
    .rejects.toMatchObject({ name: 'InvalidSettingError', id: 'conciergeSettings' })
})

it('is still a failed read, to be tried again, when the setting cannot be read', async () => {
  table.failNextReads(1)
  await expect(resolveHistoryRoute(null)).rejects.toMatchObject({ code: 'READ_FAILED' })
})

it('a scene close is told why its standing facts cannot be proposed', async () => {
  table.store('history', DAMAGED)
  const item = { lead: 'The bridge', text: 'It fell.', witnessCharacterIds: [], scopes: [{ kind: 'general' }], worldChange: 'The bridge is down.' }
  const res = await handleSceneCloseStanding(
    new Request('http://localhost/api/v1/chats/chat-1?action=scene-close-standing', { method: 'POST', body: JSON.stringify({ items: [item] }) }),
    'chat-1',
  )
  expect(res.status).toBe(409)
  expect((await res.json()).error).toContain('Running Histories')
  expect(executeCheapLLMTask).not.toHaveBeenCalled()
})

it('Sweep now is refused, and queues no job that must fail', async () => {
  table.store('history', DAMAGED)
  const res = await handleHistorySweepNow('project', PROJECT)
  expect(res.status).toBe(409)
  expect((await res.json()).error).toContain('Running Histories')
  expect(enqueueHistorySweep).not.toHaveBeenCalled()
})

it('Sweep now queues a sweep while the setting is well', async () => {
  table.store('history', { ...DAMAGED, standingFactsCapWords: 900 })
  expect((await handleHistorySweepNow('project', PROJECT)).status).toBe(200)
  expect(enqueueHistorySweep).toHaveBeenCalledWith({ historyId: 'history-1', ignoreWait: true })
})
