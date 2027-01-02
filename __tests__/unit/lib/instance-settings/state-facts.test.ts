/**
 * `applyStateFacts` (refactor 5.1, S15.P3): what a wipe, a replace restore and
 * Import as New Data do with every state key, from whose fact the registry says
 * it is. Over a real `instance_settings` table.
 */

import path from 'path'

let mockDb: any
jest.mock('@/lib/database/backends/sqlite/client', () => ({ getRawDatabase: () => mockDb }))

import { applyStateFacts, type DataChange } from '@/lib/instance-settings/state-facts'
import { dataChangeCheck } from '@/lib/instance-settings/data-changes'
import { INSTANCE_SETTING_KEYS, STATE_KEYS, type StateFact } from '@/lib/instance-settings/keys'

// The bare name is mocked in the unit suite; this is the real driver.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'))

const stored = (): Record<string, string> =>
  Object.fromEntries(mockDb.prepare('SELECT "key", "value" FROM "instance_settings"').raw().all())
const put = (key: string, value: string) => mockDb.prepare('INSERT INTO "instance_settings" VALUES (?, ?)').run(key, value)
const facts = (wanted: (fact: StateFact) => boolean) => STATE_KEYS.filter((key) => wanted(INSTANCE_SETTING_KEYS[key].fact))
const all = (value: string) => Object.fromEntries(STATE_KEYS.map((key) => [key, value]))
const rows = (value: string) => STATE_KEYS.map((key) => ({ key, value }))

const WIPE: DataChange = { kind: 'wipe' }
const REPLACE: DataChange = { kind: 'replace' }
/** Every pointer's store arrived, under the id `new-theirs`. */
const MERGE: DataChange = { kind: 'merge', restoredStoreIds: new Set(['new-theirs']), remap: (_key, value) => `new-${value}` }

beforeEach(() => {
  mockDb = new Database(':memory:')
  mockDb.exec('CREATE TABLE "instance_settings" ("key" TEXT PRIMARY KEY, "value" TEXT NOT NULL)')
})
afterEach(() => mockDb.close())

const DATABASE = facts((fact) => fact.owner === 'database')
/** The one key that says something once the data is gone (`whenNone`). */
const SETTLED = { headshoulders_backfill_enqueued_v1: 'true' }
const DATA = facts((fact) => fact.owner === 'data')

it.each([['wipe', WIPE], ['replace', REPLACE]] as const)('with nothing from an archive, a %s leaves the facts of the database and no other', (_kind, change) => {
  for (const key of STATE_KEYS) put(key, 'mine')
  put('taboo', '{"phrases":[]}')
  const result = applyStateFacts(change, [])
  expect(stored()).toEqual({ ...Object.fromEntries(DATABASE.map((key) => [key, 'mine'])), ...SETTLED, taboo: '{"phrases":[]}' })
  expect(result).toEqual({ written: 0, skipped: 0, cleared: DATA.length - 1, failed: [] })
})

it('a replace takes the archive\'s facts of the data, and none of its database', () => {
  for (const key of STATE_KEYS) put(key, 'mine')
  const result = applyStateFacts(REPLACE, rows('theirs'))
  expect(stored()).toEqual({ ...all('mine'), ...Object.fromEntries(DATA.map((key) => [key, 'theirs'])) })
  expect(result).toEqual({ written: DATA.length, skipped: DATABASE.length, cleared: 0, failed: [] })
})

it('a merge moves the pointers, makes the passes due again, and leaves the rest', () => {
  for (const key of STATE_KEYS) put(key, 'mine')
  applyStateFacts(MERGE, rows('theirs'))
  const expected: Record<string, string> = all('mine')
  for (const key of facts((fact) => fact.owner === 'data' && fact.merge === 'follow')) expected[key] = 'new-theirs'
  for (const key of facts((fact) => fact.owner === 'data' && fact.merge === 'reopen')) delete expected[key]
  expect(stored()).toEqual(expected)
})

it.each([
  ['true', { commonplace_mirrors_rewritten_v2: 'true' }],
  ['false', {}],
  [null, {}],
])('a merge makes a pass due again unless the archive says it is done (%s)', (archived, after) => {
  const from = archived === null ? [] : [{ key: 'commonplace_mirrors_rewritten_v2', value: archived }]
  // An archive that says so does not say so for this instance.
  applyStateFacts(MERGE, from)
  expect(stored()).toEqual({})
  put('commonplace_mirrors_rewritten_v2', 'true')
  applyStateFacts(MERGE, from)
  expect(stored()).toEqual(after)
})

it.each([
  ['names a store that did not arrive', 'gone'],
  ['is empty', ''],
])('a merge keeps the pointer when the archive\'s %s', (_what, value) => {
  put('generalMountPointId', 'mine')
  const result = applyStateFacts(MERGE, [{ key: 'generalMountPointId', value }])
  expect(stored()).toEqual({ generalMountPointId: 'mine' })
  expect(result).toMatchObject({ written: 0, skipped: 1 })
})

it.each([['wipe', WIPE], ['replace', REPLACE], ['merge', MERGE]] as const)('the mark of an unfinished restore outlives a %s and never comes from an archive', (_kind, change) => {
  applyStateFacts(change, [{ key: 'restore_unfinished_v1', value: 'theirs' }])
  expect(stored()).not.toHaveProperty('restore_unfinished_v1')
  put('restore_unfinished_v1', 'mine')
  applyStateFacts(change, [{ key: 'restore_unfinished_v1', value: 'theirs' }])
  expect(stored().restore_unfinished_v1).toBe('mine')
})

it('a key that cannot be written is named after a restore, and the rest go on', () => {
  mockDb.exec(`CREATE TRIGGER refused BEFORE INSERT ON "instance_settings" WHEN NEW."key" = 'consoleUploads'
    BEGIN SELECT RAISE(ABORT, 'refused'); END`)
  const result = applyStateFacts(REPLACE, [{ key: 'consoleUploads', value: '{}' }, { key: 'woken_memories_repaired_v1', value: 'true' }])
  expect(result).toMatchObject({ written: 1, skipped: 0, failed: [{ key: 'consoleUploads' }] })
  expect(stored()).toEqual({ woken_memories_repaired_v1: 'true', ...SETTLED })
})

it('a wipe is all or nothing: a key that cannot be deleted stops it', () => {
  put('generalMountPointId', 'mine')
  put('consoleUploads', '{}')
  mockDb.exec(`CREATE TRIGGER refused BEFORE DELETE ON "instance_settings" WHEN OLD."key" = 'consoleUploads'
    BEGIN SELECT RAISE(ABORT, 'refused'); END`)
  expect(() => applyStateFacts(WIPE, [])).toThrow('refused')
  expect(stored()).toEqual({ generalMountPointId: 'mine', consoleUploads: '{}' })
})

it('a pass that began before the change can tell', () => {
  const before = dataChangeCheck()
  expect(before()).toBe(true)
  applyStateFacts(REPLACE, [])
  expect(before()).toBe(false)
  expect(dataChangeCheck()()).toBe(true)
})
