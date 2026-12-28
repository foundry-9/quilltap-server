/**
 * The one reader and the one writer of the instance-wide preferences
 * (`getInstanceSettings` / `updateInstanceSettings`, refactor 4.17 spec 6
 * §5.2), over the 25 preference keys of `instance_settings` in a real SQLite
 * table; and the retired row's one picking rule and its fold into keys
 * (`lib/instance-settings/legacy-row.ts`).
 */

import path from 'path'
import { rawQuery } from '@/lib/database/manager'
import {
  InstanceSettingsWriteInChildError,
  defaultInstanceSettings,
  getInstanceSettings,
  getInstanceSettingsOrThrow,
  updateInstanceSettings,
} from '@/lib/instance-settings'
import { legacyRowToKeys, pickInstanceRow, repairLegacyRow } from '@/lib/instance-settings/legacy-row'
import { PREFERENCE_KEYS } from '@/lib/instance-settings/keys'
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id'

jest.mock('@/lib/database/backends/sqlite/client', () => ({
  getRawDatabase: jest.fn(() => (global as Record<string, unknown>).__readerWriterDb),
}))

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'))

const ROW_ID = '33333333-3333-4333-8333-333333333333'

function storedRow(overrides: Record<string, unknown> = {}) {
  return {
    ...defaultInstanceSettings(),
    id: ROW_ID,
    userId: SINGLE_USER_ID,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
    ...overrides,
  }
}

let db: any

const store = (key: string, value: unknown) =>
  db.prepare('INSERT OR REPLACE INTO "instance_settings" ("key", "value") VALUES (?, ?)').run(key, JSON.stringify(value))
const stored = (key: string) => {
  const row = db.prepare('SELECT "value" FROM "instance_settings" WHERE "key" = ?').get(key)
  return row ? JSON.parse(row.value) : undefined
}

beforeEach(() => {
  jest.clearAllMocks()
  db = new Database(':memory:')
  db.exec('CREATE TABLE "instance_settings" ("key" TEXT PRIMARY KEY, "value" TEXT NOT NULL)')
  ;(global as Record<string, unknown>).__readerWriterDb = db
  jest.mocked(rawQuery).mockImplementation((async (sql: string, params: unknown[] = []) => {
    const statement = db.prepare(sql)
    return statement.reader ? statement.all(...params) : (statement.run(...params), [])
  }) as never)
})

afterEach(() => {
  db.close()
})

describe('getInstanceSettings', () => {
  it('answers the defaults, never null, before anything is saved', async () => {
    await expect(getInstanceSettings()).resolves.toEqual(defaultInstanceSettings())
  })

  it('answers the stored keys, groups spread into their fields, with no identity fields', async () => {
    store('timezone', 'America/Chicago')
    store('composer', { composerEmoji: false })
    store('memoryRecall', { expandRelated: false })

    const settings = await getInstanceSettings()

    expect(settings).toEqual({ ...defaultInstanceSettings(), timezone: 'America/Chicago', composerEmoji: false })
    for (const field of ['id', 'userId', 'createdAt', 'updatedAt', 'composer', 'memoryRecall']) {
      expect(settings).not.toHaveProperty(field)
    }
  })

  it('reads a stored value its schema refuses as that default, field by field in a group', async () => {
    store('autoLockSettings', { enabled: true, idleMinutes: 0 })
    store('pascal', { customTools: false, autoDetectRng: 'sometimes' })
    db.prepare('INSERT INTO "instance_settings" ("key", "value") VALUES (?, ?)').run('timezone', '{not json')

    const settings = await getInstanceSettings()

    expect(settings.autoLockSettings).toEqual(defaultInstanceSettings().autoLockSettings)
    expect(settings.customTools).toBe(false)
    expect(settings.autoDetectRng).toBe(true)
    expect(settings.timezone).toBeNull()
  })

  it('answers the defaults when the read fails', async () => {
    jest.mocked(rawQuery).mockRejectedValueOnce(new Error('no database'))
    await expect(getInstanceSettings()).resolves.toEqual(defaultInstanceSettings())
  })

  it('reads afresh on every call', async () => {
    store('timezone', 'Asia/Tokyo')
    expect((await getInstanceSettings()).timezone).toBe('Asia/Tokyo')
    store('timezone', 'Europe/Paris')
    expect((await getInstanceSettings()).timezone).toBe('Europe/Paris')
  })
})

describe('getInstanceSettingsOrThrow', () => {
  const REQUIRE = { require: ['autonomousRoomSettings', 'customTools'] } as const
  const storeRaw = (key: string, value: string) =>
    db.prepare('INSERT INTO "instance_settings" ("key", "value") VALUES (?, ?)').run(key, value)

  it('answers what getInstanceSettings answers, before and after anything is saved', async () => {
    await expect(getInstanceSettingsOrThrow(REQUIRE)).resolves.toEqual(defaultInstanceSettings())
    store('autonomousRoomSettings', { ...defaultInstanceSettings().autonomousRoomSettings, dailyTokenBudget: 500 })
    store('pascal', { customTools: false })

    const settings = await getInstanceSettingsOrThrow(REQUIRE)

    expect(settings).toEqual(await getInstanceSettings())
    expect(settings.autonomousRoomSettings.dailyTokenBudget).toBe(500)
    expect(settings.customTools).toBe(false)
  })

  it('throws when the read fails', async () => {
    jest.mocked(rawQuery).mockRejectedValueOnce(new Error('no database'))
    await expect(getInstanceSettingsOrThrow()).rejects.toThrow('no database')
  })

  it.each([
    ['a value that is not JSON', 'autonomousRoomSettings', '{not json'],
    ['a value its schema refuses', 'autonomousRoomSettings', '{"dailyTokenBudget":"lots"}'],
    ['a group that is not an object', 'pascal', '[]'],
    ['a group field its schema refuses', 'pascal', '{"customTools":"sometimes"}'],
  ])('throws on %s, only for a field it requires', async (_label, key, value) => {
    storeRaw(key, value)
    await expect(getInstanceSettingsOrThrow(REQUIRE)).rejects.toThrow('damaged')
    await expect(getInstanceSettingsOrThrow({ require: ['timezone'] })).resolves.toEqual(defaultInstanceSettings())
  })

  it('does not take an unset value, or another field of the group, for damage', async () => {
    storeRaw('autonomousRoomSettings', 'null')
    storeRaw('pascal', '{"autoDetectRng":"sometimes"}')
    await expect(getInstanceSettingsOrThrow(REQUIRE)).resolves.toEqual(defaultInstanceSettings())
  })
})

describe('updateInstanceSettings', () => {
  const savedChildFlag = process.env.QUILLTAP_JOB_CHILD

  afterEach(() => {
    if (savedChildFlag === undefined) delete process.env.QUILLTAP_JOB_CHILD
    else process.env.QUILLTAP_JOB_CHILD = savedChildFlag
  })

  it('writes each touched key and answers the new settings', async () => {
    const settings = await updateInstanceSettings({ timezone: 'America/Chicago', customTools: false })

    expect(stored('timezone')).toBe('America/Chicago')
    expect(stored('pascal')).toEqual({ customTools: false })
    expect(settings).toEqual({ ...defaultInstanceSettings(), timezone: 'America/Chicago', customTools: false })
  })

  it('replaces a one-column value whole and merges a group field by field', async () => {
    store('conciergeSettings', { ...defaultInstanceSettings().conciergeSettings, enabled: false })
    store('composer', { composerEmoji: false, composerSpellcheck: false })

    await updateInstanceSettings({ composerUnicode: false, autoLockSettings: { enabled: true, idleMinutes: 30 } })

    expect(stored('composer')).toEqual({ composerEmoji: false, composerSpellcheck: false, composerUnicode: false })
    expect(stored('autoLockSettings')).toEqual({ enabled: true, idleMinutes: 30 })
    expect(stored('conciergeSettings').enabled).toBe(false)
  })

  it('refuses a value its schema refuses, before writing', async () => {
    await expect(
      updateInstanceSettings({ autoLockSettings: { enabled: true, idleMinutes: 0 } }),
    ).rejects.toThrow()
    expect(stored('autoLockSettings')).toBeUndefined()
  })

  it('refuses in the job child before touching the database', async () => {
    process.env.QUILLTAP_JOB_CHILD = '1'

    await expect(updateInstanceSettings({ customTools: false })).rejects.toBeInstanceOf(
      InstanceSettingsWriteInChildError,
    )
    expect(stored('pascal')).toBeUndefined()
  })

  it('reads as usual in the job child', async () => {
    process.env.QUILLTAP_JOB_CHILD = '1'
    store('pascal', { customTools: false })
    expect((await getInstanceSettings()).customTools).toBe(false)
  })

  it('serializes concurrent writes so neither loses the other\'s group field', async () => {
    await Promise.all([
      updateInstanceSettings({ composerEmoji: false }),
      updateInstanceSettings({ composerUnicode: false }),
    ])
    expect(stored('composer')).toEqual({ composerEmoji: false, composerUnicode: false })
  })
})

describe('pickInstanceRow', () => {
  it('takes the newest row that passes the schema', () => {
    const older = storedRow({ id: '11111111-1111-4111-8111-111111111111', updatedAt: '2026-01-01T00:00:00.000Z', timezone: 'Asia/Tokyo' })
    const newer = storedRow({ updatedAt: '2026-06-01T00:00:00.000Z', timezone: 'Europe/Paris' })
    expect(pickInstanceRow([older, newer])?.timezone).toBe('Europe/Paris')
  })

  it('passes over a newer refused row for an older valid one', () => {
    const olderValid = storedRow({ id: '11111111-1111-4111-8111-111111111111', updatedAt: '2026-01-01T00:00:00.000Z', timezone: 'Asia/Tokyo' })
    const newerRefused = storedRow({ updatedAt: '2026-06-01T00:00:00.000Z', autoLockSettings: { enabled: true, idleMinutes: 0 } })
    expect(pickInstanceRow([newerRefused, olderValid])?.timezone).toBe('Asia/Tokyo')
  })

  it('repairs the newest row field by field when none passes', () => {
    const refused = storedRow({ autoLockSettings: { enabled: true, idleMinutes: 0 }, timezone: 'Europe/Paris' })
    const picked = pickInstanceRow([refused])
    expect(picked?.autoLockSettings).toEqual({ enabled: false, idleMinutes: 15 })
    expect(picked?.timezone).toBe('Europe/Paris')
  })

  it('answers null for no rows, and for a row refused on an identity field', () => {
    expect(pickInstanceRow([])).toBeNull()
    expect(repairLegacyRow(storedRow({ id: 'not-a-uuid' }))).toBeNull()
  })
})

describe('legacyRowToKeys', () => {
  it('folds a row into the 25 preference keys, groups keeping their column names', () => {
    const row = pickInstanceRow([storedRow({ timezone: 'Europe/Paris', composerEmoji: false, customTools: false })])!
    const keys = legacyRowToKeys(row)

    expect(Object.keys(keys).sort()).toEqual([...PREFERENCE_KEYS].sort())
    expect(keys.timezone).toBe('Europe/Paris')
    expect(keys.composer).toMatchObject({ composerEmoji: false, impersonationVoiceMode: 'off' })
    expect(keys.pascal).toMatchObject({ customTools: false, autoDetectRng: true })
    expect(keys.display).toEqual({ avatarDisplayMode: 'ALWAYS', avatarDisplayStyle: 'CIRCULAR', autoScrollOnResponseComplete: false })
    expect(keys).not.toHaveProperty('id')
    expect(keys).not.toHaveProperty('userId')
  })

  it('answers a key the row leaves unset with its default', () => {
    const row = pickInstanceRow([{ ...storedRow(), timezone: undefined, wardrobeImageSettings: undefined }])!
    const keys = legacyRowToKeys(row)
    expect(keys.timezone).toBeNull()
    expect(keys.wardrobeImageSettings).toEqual({ imageProfileId: null, generateFromTools: false })
  })
})
