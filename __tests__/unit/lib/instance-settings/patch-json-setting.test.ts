/**
 * A change to part of a setting changes that part and nothing else (refactor
 * 5.1 S2.P1, L037): the setters, the settings PUT and the memory and theme
 * routes, over a real table.
 *
 * A read that failed is never the start of a write, and a stored value with
 * one bad field keeps the good ones.
 */

jest.mock('@/lib/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() },
}))

jest.mock('@/lib/database/backends/sqlite/client', () => ({
  getRawDatabase: jest.fn(() => (global as Record<string, unknown>).__instanceSettingsDb),
}))

jest.mock('@/lib/process/runtime', () => ({
  ...jest.requireActual('@/lib/process/runtime'),
  isJobChild: jest.fn(() => false),
}))

jest.mock('@/lib/api/middleware', () => ({
  createContextHandler: (handler: (req: any, ctx: any) => Promise<any>) => async (req: any) =>
    handler(req, { user: { id: 'user-1' }, repos: {} }),
  dispatchAction: jest.requireActual('@/lib/api/middleware/actions').dispatchAction,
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

import {
  InstanceSettingsWriteInChildError,
  forgetConsoleUploads,
  recordConsoleUpload,
  setHistorySettings,
  setMemoryMaintenanceSettings,
  setTabooSettings,
} from '@/lib/instance-settings'
import { isJobChild } from '@/lib/process/runtime'
import { logger } from '@/lib/logger'
import { PUT as putHistory } from '@/server/routes/v1/settings/history/route'
import { PUT as putWebSearch } from '@/server/routes/v1/settings/web-search/route'
import { POST as postMemories } from '@/server/routes/v1/memories/route'
import { PUT as putProfile } from '@/server/routes/v1/user/profile/route'
import { openInstanceSettingsTable, type InstanceSettingsTable } from '../../../helpers/instance-settings-table'

const ELOWEN = '11111111-1111-4111-8111-111111111111'
const TOBIAS = '22222222-2222-4222-8222-222222222222'
const PROFILE = '66666666-6666-4666-8666-666666666666'

const MAINTENANCE = {
  enabled: false,
  perCharacterCap: 5000,
  perCharacterCapOverrides: { [ELOWEN]: 9000 },
  phases: { foldNearDuplicates: false, demote: true, retire: false },
}
const HISTORY = { profileId: PROFILE, standingFactsCapWords: 2500, recentEntries: 8 }

let table: InstanceSettingsTable

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(isJobChild).mockReturnValue(false)
  table = openInstanceSettingsTable()
})

afterEach(() => table.close())

const request = (path: string, method: string, body: unknown): any => ({
  url: `http://localhost${path}`,
  method,
  json: async () => body,
})
const history = (body: unknown) => putHistory(request('/api/v1/settings/history', 'PUT', body))
const memories = (action: string, body: unknown) =>
  postMemories(request(`/api/v1/memories?action=${action}`, 'POST', body))
const theme = (body: unknown) => putProfile(request('/api/v1/user/profile?action=theme-preference', 'PUT', body))

describe('one character’s memory cap (S2.P25, L365)', () => {
  it('is saved beside the caps of other characters', async () => {
    table.store('memoryMaintenance', MAINTENANCE)
    const response = await memories('maintenance-config', { perCharacterCapOverrides: { [TOBIAS]: 700 } })
    expect(response.status).toBe(200)
    expect(table.stored('memoryMaintenance')).toEqual({
      ...MAINTENANCE,
      perCharacterCapOverrides: { [ELOWEN]: 9000, [TOBIAS]: 700 },
    })
  })

  it('is taken away by null, and no other with it', async () => {
    const both = { ...MAINTENANCE, perCharacterCapOverrides: { [ELOWEN]: 9000, [TOBIAS]: 700 } }
    table.store('memoryMaintenance', both)
    const response = await memories('maintenance-config', { perCharacterCapOverrides: { [ELOWEN]: null } })
    expect(response.status).toBe(200)
    expect(table.stored('memoryMaintenance')).toEqual({ ...MAINTENANCE, perCharacterCapOverrides: { [TOBIAS]: 700 } })
  })

  it('is refused out of bounds, and nothing is written', async () => {
    table.store('memoryMaintenance', MAINTENANCE)
    const response = await memories('maintenance-config', { perCharacterCapOverrides: { [TOBIAS]: 5 } })
    expect(response.status).toBe(400)
    expect(table.stored('memoryMaintenance')).toEqual(MAINTENANCE)
  })
})

describe('a read that failed', () => {
  it('refuses a change to one maintenance field and leaves the row as it was', async () => {
    table.store('memoryMaintenance', MAINTENANCE)
    table.failNextReads(1)

    await expect(setMemoryMaintenanceSettings({ enabled: true })).rejects.toThrow('disk I/O error')

    expect(table.stored('memoryMaintenance')).toEqual(MAINTENANCE)
  })

  it('makes a settings PUT of one field a 500 and leaves the row as it was', async () => {
    table.store('history', HISTORY)
    table.failNextReads(1)

    const res = await history({ recentEntries: 3 })

    expect(res.status).toBe(500)
    await expect(res.json()).resolves.toEqual({ error: 'Failed to update history settings' })
    expect(table.stored('history')).toEqual(HISTORY)
  })

  it.each([
    ['maintenance-config', 'memoryMaintenance', { enabled: true }, MAINTENANCE],
    ['maintenance-config', 'memoryMaintenance', { phases: { retire: true } }, MAINTENANCE],
    [
      'extraction-limits-config',
      'memoryExtractionLimits',
      { maxPerHour: 40 },
      { enabled: true, maxPerHour: 12, softStartFraction: 0.5, softFloor: 0.9 },
    ],
    [
      'recall-config',
      'memoryRecall',
      { expandRelated: false },
      { scopePolicy: 'exclude', expandRelated: true, perTurnConversationSummaries: true },
    ],
    ['consolidation-config', 'memoryConsolidation', { watermark: 200 }, { enabled: true, coldRetentionDays: 90 }],
    ['extraction-mode-config', 'memoryExtractionMode', { perTurnOtherFloor: 0.6 }, { otherPass: 'fold' }],
  ])('refuses ?action=%s (%s) and leaves the row as it was', async (action, key, body, before) => {
    table.store(key, before)
    table.failNextReads(1)

    await expect(memories(action, body)).rejects.toThrow('disk I/O error')

    expect(table.stored(key)).toEqual(before)
  })

  it('refuses a change of colour mode and leaves the theme as it was', async () => {
    const before = { activeThemeId: 'verdigris', colorMode: 'dark', customOverrides: { '--qt-accent': 'teal' } }
    table.store('themePreference', before)
    table.failNextReads(1)

    await expect(theme({ colorMode: 'light' })).rejects.toThrow('disk I/O error')

    expect(table.stored('themePreference')).toEqual(before)
  })

  it('leaves the console upload ledger as it was', async () => {
    const entry = { folder: 'Brahma', path: 'Brahma/a.png', sha256: 'sha-a', uploadedAt: '2026-06-01T00:00:00.000Z' }
    table.store('consoleUploads', { a: entry, b: entry })

    table.failNextReads(1)
    await expect(recordConsoleUpload('c', entry)).rejects.toThrow('disk I/O error')
    table.failNextReads(1)
    await expect(forgetConsoleUploads(['a'])).rejects.toThrow('disk I/O error')

    expect(table.stored('consoleUploads')).toEqual({ a: entry, b: entry })
  })
})

describe('a stored value with a bad field', () => {
  it('keeps the good cap overrides, and every other field, when one override is bad', async () => {
    table.store('memoryMaintenance', { ...MAINTENANCE, perCharacterCapOverrides: { [ELOWEN]: 9000, [TOBIAS]: -1 } })

    const saved = await setMemoryMaintenanceSettings({ enabled: true })

    expect(saved).toEqual({ ...MAINTENANCE, enabled: true })
    expect(table.stored('memoryMaintenance')).toEqual({ ...MAINTENANCE, enabled: true })
  })

  it('keeps the good fields through a settings PUT', async () => {
    table.store('history', { ...HISTORY, recentEntries: 500 })

    const res = await history({ standingFactsCapWords: 3000 })

    expect(res.status).toBe(200)
    expect(table.stored('history')).toEqual({ profileId: PROFILE, standingFactsCapWords: 3000, recentEntries: 5 })
  })

  it('is mended by a PUT of the bad field itself', async () => {
    table.store('history', { ...HISTORY, recentEntries: 500 })

    expect((await history({ recentEntries: 10 })).status).toBe(200)

    expect(table.stored('history')).toEqual({ ...HISTORY, recentEntries: 10 })
  })

  it('keeps the chosen theme when another part of the preference is bad', async () => {
    table.store('themePreference', { activeThemeId: 'verdigris', colorMode: 'dark', customOverrides: { '--qt-accent': 7 } })

    expect((await theme({ colorMode: 'light' })).status).toBe(200)

    expect(table.stored('themePreference')).toMatchObject({ activeThemeId: 'verdigris', colorMode: 'light' })
  })

  it('names the bad field in the log, and never its contents', async () => {
    table.store('history', { ...HISTORY, profileId: 'a private word' })

    await setHistorySettings({ recentEntries: 1 })

    const warnings = jest.mocked(logger.warn).mock.calls
    expect(warnings).toEqual([
      [expect.any(String), expect.objectContaining({ key: 'history', badFields: ['profileId'], storedLength: expect.any(Number) })],
    ])
    expect(JSON.stringify(warnings)).not.toContain('private word')
  })
})

describe('an ordinary change', () => {
  it('starts from the defaults when the setting was never written', async () => {
    const res = await history({ recentEntries: 2 })

    await expect(res.json()).resolves.toEqual({ standingFactsCapWords: 1000, recentEntries: 2 })
    expect(table.stored('history')).toEqual({ standingFactsCapWords: 1000, recentEntries: 2 })
  })

  it('keeps both when two saves name different fields at once', async () => {
    table.store('history', HISTORY)

    await Promise.all([history({ recentEntries: 1 }), history({ standingFactsCapWords: 400 }), history({ profileId: null })])

    expect(table.stored('history')).toEqual({ profileId: null, standingFactsCapWords: 400, recentEntries: 1 })
  })

  it('merges one phase toggle over the stored ones', async () => {
    table.store('memoryMaintenance', MAINTENANCE)

    const res = await memories('maintenance-config', { phases: { retire: true } })

    await expect(res.json()).resolves.toEqual({
      success: true,
      settings: { ...MAINTENANCE, phases: { foldNearDuplicates: false, demote: true, retire: true } },
    })
  })

  it('takes a field passed as undefined for one that was not sent', async () => {
    table.store('history', HISTORY)
    await setHistorySettings({ recentEntries: 0, standingFactsCapWords: undefined })
    expect(table.stored('history')).toEqual({ ...HISTORY, recentEntries: 0 })
  })

  it('answers 400 to a value the schema refuses, and writes nothing', async () => {
    table.store('history', HISTORY)

    const res = await history({ recentEntries: 11 })

    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('Validation error')
    expect(table.stored('history')).toEqual(HISTORY)
  })

  it('refuses a web search provider nobody installed, and still clears one that was removed', async () => {
    table.store('webSearch', { providerName: 'GONE' })
    const put = (body: unknown) => putWebSearch(request('/api/v1/settings/web-search', 'PUT', body))

    expect((await put({ providerName: 'NOBODY' })).status).toBe(400)
    expect(table.stored('webSearch')).toEqual({ providerName: 'GONE' })

    expect((await put({ providerName: null })).status).toBe(200)
    expect(table.stored('webSearch')).toEqual({ providerName: null })
  })

  it('keeps the taboo list when the change does not name it', async () => {
    table.store('taboo', { phrases: ['weight-bearing'] })
    await expect(setTabooSettings({})).resolves.toEqual({ phrases: ['weight-bearing'] })
    expect(table.stored('taboo')).toEqual({ phrases: ['weight-bearing'] })
  })

  it('is refused in the job child before anything is read', async () => {
    jest.mocked(isJobChild).mockReturnValue(true)
    table.store('history', HISTORY)

    await expect(setHistorySettings({ recentEntries: 1 })).rejects.toBeInstanceOf(InstanceSettingsWriteInChildError)

    expect(table.stored('history')).toEqual(HISTORY)
  })
})
