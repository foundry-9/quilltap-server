/**
 * add-chat-settings-timezone-v1 — regression for #378. `ChatSettings.timezone`
 * was in the settings schema but `chat_settings` had no column for it, so the
 * first save from the Time Zone card failed with "no such column: timezone".
 *
 * `database-utils` is replaced by an in-memory column list that understands the
 * one ALTER the migration issues.
 */

let tableExists = true
let columns: string[] = []
const mockExec = jest.fn((sql: string) => {
  const match = /ADD COLUMN "(\w+)"/.exec(sql)
  if (!match) throw new Error('unexpected SQL: ' + sql)
  if (columns.includes(match[1])) throw new Error('duplicate column name: ' + match[1])
  columns.push(match[1])
})

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() },
}))

jest.mock('../../../migrations/lib/database-utils', () => ({
  isSQLiteBackend: () => true,
  sqliteTableExists: (name: string) => name === 'chat_settings' && tableExists,
  getSQLiteTableColumns: () => columns.map((name) => ({ name })),
  getSQLiteDatabase: () => ({ exec: (sql: string) => mockExec(sql) }),
}))

import { addChatSettingsTimezoneMigration as migration } from '../../../migrations/scripts/add-chat-settings-timezone-v1'
import { migrations } from '../../../migrations/scripts'

beforeEach(() => {
  tableExists = true
  columns = ['id', 'userId', 'themePreference']
  mockExec.mockClear()
})

describe('add-chat-settings-timezone-v1 (#378)', () => {
  it('is registered with the runner', () => {
    expect(migrations.map((m) => m.id)).toContain('add-chat-settings-timezone-v1')
  })

  it('runs when chat_settings lacks the timezone column', async () => {
    await expect(migration.shouldRun()).resolves.toBe(true)
  })

  it('adds a nullable TEXT timezone column', async () => {
    const result = await migration.run()
    expect(result.success).toBe(true)
    expect(result.itemsAffected).toBe(1)
    expect(columns).toContain('timezone')
    expect(mockExec).toHaveBeenCalledWith('ALTER TABLE "chat_settings" ADD COLUMN "timezone" TEXT DEFAULT NULL')
    await expect(migration.shouldRun()).resolves.toBe(false)
  })

  it('is a no-op once the column exists', async () => {
    columns.push('timezone')
    await expect(migration.shouldRun()).resolves.toBe(false)
    const result = await migration.run()
    expect(result.success).toBe(true)
    expect(result.itemsAffected).toBe(0)
    expect(mockExec).not.toHaveBeenCalled()
  })

  it('stands down when chat_settings does not exist', async () => {
    tableExists = false
    await expect(migration.shouldRun()).resolves.toBe(false)
  })

  it('reports failure rather than throwing when the ALTER fails', async () => {
    mockExec.mockImplementationOnce(() => { throw new Error('disk I/O error') })
    const result = await migration.run()
    expect(result.success).toBe(false)
    expect(result.error).toBe('disk I/O error')
  })
})
