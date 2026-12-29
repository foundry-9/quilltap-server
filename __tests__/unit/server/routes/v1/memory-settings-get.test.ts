/**
 * The GET of the five memory settings documents (refactor 5.1, S1.P14). A card
 * opened on defaults after a failed read shows a person a choice that is not
 * theirs, so a failed read is an error; a damaged value opens with its good
 * fields, the ones a save would keep, and says that it was damaged.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})
jest.mock('@/lib/database/backends/sqlite/client', () => ({
  getRawDatabase: jest.fn(() => (global as Record<string, unknown>).__instanceSettingsDb),
}))

// What the memories route brings with it and these cases never reach.
jest.mock('@/lib/memory/recall/search', () => ({}))
jest.mock('@/lib/memory/index-store/backfill', () => ({}))
jest.mock('@/lib/memory/admission', () => ({}))
jest.mock('@/lib/memory/retire', () => ({}))
jest.mock('@/lib/memory/repair', () => ({}))
jest.mock('@/lib/memory/maintenance', () => ({ MAINTENANCE_PHASES: ['fold-near-duplicates'] }))
jest.mock('@/lib/memory/anchor-gate-probe', () => ({}))
jest.mock('@/lib/embedding/embedding-job-scheduler', () => ({}))
jest.mock('@/lib/background-jobs/queue-service', () => ({}))
jest.mock('@/lib/background-jobs/regenerate-all-sweep', () => ({}))

import { INSTANCE_SETTING_KEYS } from '@/lib/instance-settings/keys'
import { getServerSession } from '@/lib/auth/session'
import { GET, POST } from '@/server/routes/v1/memories/route'
import { useFakeRepositories } from '../../../../helpers/fake-repositories'
import { openInstanceSettingsTable, type InstanceSettingsTable } from '../../../../helpers/instance-settings-table'

/** Action, key, a stored value with one bad field, and a good field of it. */
const DOCUMENTS = [
  ['maintenance-config', 'memoryMaintenance', { perCharacterCap: 'lots', enabled: false }, { enabled: false }],
  ['extraction-limits-config', 'memoryExtractionLimits', { maxPerHour: 'plenty', enabled: true }, { enabled: true }],
  ['recall-config', 'memoryRecall', { scopePolicy: 'exclude', expandRelated: 'perhaps' }, { scopePolicy: 'exclude' }],
  ['consolidation-config', 'memoryConsolidation', { enabled: true, watermark: 'soon' }, { enabled: true }],
  ['extraction-mode-config', 'memoryExtractionMode', { otherPass: 'turn', perTurnOtherFloor: 'high' }, { otherPass: 'turn' }],
] as const

let table: InstanceSettingsTable

beforeEach(() => {
  table = openInstanceSettingsTable()
  jest.mocked(getServerSession).mockResolvedValue({ user: { id: 'user-1' }, expires: '2099-01-01T00:00:00.000Z' } as never)
  useFakeRepositories({ users: { findById: async () => ({ id: 'user-1' }) as never } })
})
afterEach(() => table.close())

const url = (action: string) => `http://localhost:3000/api/v1/memories?action=${action}`
const get = (action: string) => GET(new Request(url(action)))
const post = (action: string, body: unknown) => POST(new Request(url(action), { method: 'POST', body: JSON.stringify(body) }))

describe.each(DOCUMENTS)('%s', (action, key, damaged, good) => {
  it('is an error, and not the defaults, when the setting cannot be read', async () => {
    table.failNextReads(1)
    const response = await get(action)
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ code: 'READ_FAILED' })
  })

  it('opens a damaged value with its good fields, the same ones a save keeps', async () => {
    table.store(key, damaged)
    const shown = await (await get(action)).json()
    expect(shown).toMatchObject({ damaged: true, settings: good })
    // The card's "Save as shown" sends no field: the door keeps what it can.
    expect((await (await post(action, {})).json()).settings).toEqual(shown.settings)
    expect(await (await get(action)).json()).toEqual({ success: true, settings: shown.settings })
  })

  it('answers the defaults, with no sign, when nothing was stored', async () => {
    expect(await (await get(action)).json()).toEqual({ success: true, settings: INSTANCE_SETTING_KEYS[key].default })
  })
})
