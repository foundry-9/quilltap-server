/**
 * A restore's settings rows are one transaction: a row SQLite refuses is
 * reported and the rest go on, but when SQLite ends the transaction itself (a
 * full disk, played here by a trigger that rolls back) nothing after it may be
 * saved on its own.
 */

import path from 'path'

jest.mock('@/lib/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() },
}))

let mockDb: any
jest.mock('@/lib/database/backends/sqlite/client', () => ({ getRawDatabase: () => mockDb }))

import { restoreInstanceSettingRows } from '@/lib/instance-settings/restore-rows'

// The bare name is mocked in the unit suite; this is the real driver.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'))

const ROWS = [
  { key: 'timezone', value: '"Asia/Tokyo"' },
  { key: 'taboo', value: '"bad"' },
  { key: 'webSearch', value: '{}' },
]
const keys = (): string[] => mockDb.prepare('SELECT "key" FROM "instance_settings" ORDER BY "key"').pluck().all()
const refuse = (how: 'ABORT' | 'ROLLBACK'): void => {
  mockDb.exec(`CREATE TRIGGER refused BEFORE INSERT ON "instance_settings" WHEN NEW."key" = 'taboo'
    BEGIN SELECT RAISE(${how}, 'refused'); END`)
}

beforeEach(() => {
  mockDb = new Database(':memory:')
  mockDb.exec('CREATE TABLE "instance_settings" ("key" TEXT PRIMARY KEY, "value" TEXT NOT NULL)')
})
afterEach(() => mockDb.close())

it('reports a refused row and restores the others', async () => {
  refuse('ABORT')
  const result = await restoreInstanceSettingRows(ROWS, { mode: 'replace' })
  expect(result).toMatchObject({ written: 2, failed: [{ key: 'taboo' }] })
  // A replace writes the one marker that may not be missing, too.
  expect(keys()).toEqual(['headshoulders_backfill_enqueued_v1', 'timezone', 'webSearch'])
})

it('saves nothing when SQLite ended the transaction itself', async () => {
  refuse('ROLLBACK')
  const outcome = await restoreInstanceSettingRows(ROWS, { mode: 'replace' }).catch((error: unknown) => error)
  expect(keys()).toEqual([])
  expect(String(outcome)).toContain('refused')
})
