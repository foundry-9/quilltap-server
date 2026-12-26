/**
 * The console upload ledger (`instance_settings['consoleUploads']`, #1055),
 * over a real SQLite table.
 */

import path from 'path'
import { rawQuery } from '@/lib/database/manager'
import {
  InstanceSettingsWriteInChildError,
  forgetConsoleUploads,
  getConsoleUploads,
  isPortableInstanceSettingKey,
  recordConsoleUpload,
} from '@/lib/instance-settings'
import { isJobChild } from '@/lib/process/runtime'

jest.mock('@/lib/process/runtime', () => ({
  ...jest.requireActual('@/lib/process/runtime'),
  isJobChild: jest.fn(() => false),
}))

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'))

const entry = (name: string) => ({
  folder: 'Brahma',
  path: `Brahma/${name}`,
  sha256: `sha-${name}`,
  uploadedAt: '2026-06-01T00:00:00.000Z',
})

let db: any

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(isJobChild).mockReturnValue(false)
  db = new Database(':memory:')
  db.exec('CREATE TABLE "instance_settings" ("key" TEXT PRIMARY KEY, "value" TEXT NOT NULL)')
  jest.mocked(rawQuery).mockImplementation((async (sql: string, params: unknown[] = []) => {
    const statement = db.prepare(sql)
    return statement.reader ? statement.all(...params) : (statement.run(...params), [])
  }) as never)
})

afterEach(() => db.close())

describe('the console upload ledger', () => {
  it('is empty before anything is uploaded', async () => {
    await expect(getConsoleUploads()).resolves.toEqual({})
  })

  it('keeps every mark when several uploads finish at once', async () => {
    await Promise.all([
      recordConsoleUpload('a', entry('a.png')),
      recordConsoleUpload('b', entry('b.png')),
      recordConsoleUpload('c', entry('c.png')),
    ])
    await expect(getConsoleUploads()).resolves.toEqual({ a: entry('a.png'), b: entry('b.png'), c: entry('c.png') })
  })

  it('forgets only the ids it is given', async () => {
    await recordConsoleUpload('a', entry('a.png'))
    await recordConsoleUpload('b', entry('b.png'))
    await forgetConsoleUploads(['a', 'never-there'])
    await expect(getConsoleUploads()).resolves.toEqual({ b: entry('b.png') })
  })

  it('reads an unreadable ledger as empty, so its files are kept', async () => {
    db.prepare('INSERT INTO "instance_settings" VALUES (?, ?)').run('consoleUploads', '{not json')
    await expect(getConsoleUploads()).resolves.toEqual({})
  })

  it('is written by the parent only', async () => {
    jest.mocked(isJobChild).mockReturnValue(true)
    await expect(recordConsoleUpload('a', entry('a.png'))).rejects.toThrow(InstanceSettingsWriteInChildError)
    await expect(forgetConsoleUploads(['a'])).rejects.toThrow(InstanceSettingsWriteInChildError)
  })

  it('stays out of an Instance Settings export', () => {
    expect(isPortableInstanceSettingKey('consoleUploads')).toBe(false)
  })
})
