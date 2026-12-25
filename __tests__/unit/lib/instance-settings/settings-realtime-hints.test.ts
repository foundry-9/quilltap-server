/**
 * #1064: a settings write tells every open window to read its settings again.
 *
 * A settings card saves a nested object whole, from what it has cached, so a
 * window that never heard of another's change wrote the old object back over
 * it. The hint is published by the writers, once the write has gone through,
 * so an ordinary save, an import and a restore are all covered; a `state` key
 * (a stamp, a marker) publishes nothing.
 */

import path from 'path'

const mockPublishRealtime = jest.fn()
jest.mock('@/lib/realtime/bus', () => ({
  publishRealtime: (...args: unknown[]) => mockPublishRealtime(...args),
}))

jest.mock('@/lib/database/backends/sqlite/client', () => ({
  getRawDatabase: jest.fn(() => (global as Record<string, unknown>).__settingsHintsDb),
}))

import { rawQuery } from '@/lib/database/manager'
import {
  setLastMaintenanceSweepAt,
  setMaxConcurrentJobs,
  setMemoryRecallSettings,
  setTabooSettings,
  updateInstanceSettings,
  writeImportedInstanceSetting,
} from '@/lib/instance-settings'
import { deleteInstancePreferences, restoreInstanceSettingRows } from '@/lib/instance-settings/restore-rows'

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'))

let db: any

beforeEach(() => {
  jest.clearAllMocks()
  db = new Database(':memory:')
  db.exec('CREATE TABLE "instance_settings" ("key" TEXT PRIMARY KEY, "value" TEXT NOT NULL)')
  ;(global as Record<string, unknown>).__settingsHintsDb = db
  jest.mocked(rawQuery).mockImplementation((async (sql: string, params: unknown[] = []) => {
    const statement = db.prepare(sql)
    return statement.reader ? statement.all(...params) : (statement.run(...params), [])
  }) as never)
})

afterEach(() => {
  if (db.open) db.close()
})

const hints = () => mockPublishRealtime.mock.calls

describe('settings realtime hints (#1064)', () => {
  it('publishes when a preference is saved', async () => {
    // The row is written before the hint goes out: a window that reads at once sees it.
    let storedAtHint: unknown
    mockPublishRealtime.mockImplementationOnce(() => {
      storedAtHint = db.prepare('SELECT "value" FROM "instance_settings" WHERE "key" = ?').get('timezone')
    })

    await updateInstanceSettings({ timezone: 'America/Chicago' })

    expect(hints()).toEqual([['settings']])
    expect(storedAtHint).toEqual({ value: '"America/Chicago"' })
  })

  it('publishes nothing for an empty patch', async () => {
    await updateInstanceSettings({})
    expect(hints()).toEqual([])
  })

  it.each([
    ['the taboo list', () => setTabooSettings({ phrases: ['weight-bearing'] })],
    ['a memory document', () => setMemoryRecallSettings({ scopePolicy: 'exclude' } as never)],
    ['the job cap', () => setMaxConcurrentJobs(6)],
    ['an imported preference', () => writeImportedInstanceSetting('timezone', 'Asia/Tokyo')],
    ['an imported setting', () => writeImportedInstanceSetting('taboo', { phrases: [] })],
  ])('publishes when %s is written', async (_what, write) => {
    await write()
    expect(hints()).toEqual([['settings']])
  })

  it('publishes nothing for a state key', async () => {
    await setLastMaintenanceSweepAt()
    expect(db.prepare('SELECT COUNT(*) AS n FROM "instance_settings"').get()).toEqual({ n: 1 })
    expect(hints()).toEqual([])
  })

  it('publishes nothing when the write fails or is refused', async () => {
    await expect(updateInstanceSettings({ composerEmoji: 'sometimes' } as never)).rejects.toThrow()
    db.close()
    await expect(updateInstanceSettings({ timezone: 'Asia/Tokyo' })).rejects.toThrow()
    await expect(setTabooSettings({ phrases: [] })).rejects.toThrow()
    expect(hints()).toEqual([])
  })

  it('publishes for a restore that wrote or cleared a setting, and not for state keys alone', async () => {
    await restoreInstanceSettingRows([{ key: 'lastMaintenanceSweepAt', value: '2026-08-01T00:00:00.000Z' }], { mode: 'replace' })
    await deleteInstancePreferences()
    expect(hints()).toEqual([])

    await restoreInstanceSettingRows([{ key: 'timezone', value: '"Asia/Tokyo"' }], { mode: 'replace' })
    expect(hints()).toEqual([['settings']])

    await deleteInstancePreferences()
    expect(hints()).toEqual([['settings'], ['settings']])
  })

  it('publishes nothing when a restore kept the instance’s own preference', async () => {
    await updateInstanceSettings({ timezone: 'America/Chicago' })
    mockPublishRealtime.mockClear()
    await restoreInstanceSettingRows([{ key: 'timezone', value: '"Asia/Tokyo"' }], { mode: 'new-account' })
    expect(hints()).toEqual([])
  })
})
