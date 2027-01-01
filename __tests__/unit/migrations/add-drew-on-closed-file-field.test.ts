/**
 * add-drew-on-closed-file-field-v1 — adds `chat_messages.drewOnClosedFile`,
 * idempotently, touching no rows.
 */

const columns = new Set<string>()
const ddl = new Map<string, string>()

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() },
}))

jest.mock('../../../migrations/lib/database-utils', () => ({
  isSQLiteBackend: () => true,
  sqliteTableExists: (name: string) => name === 'chat_messages',
  sqliteColumnExists: (_table: string, column: string) => columns.has(column),
  addColumnIfMissing: (_table: string, column: string, def: string) => {
    if (columns.has(column)) return false
    columns.add(column)
    ddl.set(column, def)
    return true
  },
}))

import { addDrewOnClosedFileFieldMigration } from '../../../migrations/scripts/add-drew-on-closed-file-field-v1'
import { migrations } from '../../../migrations/scripts'
import { prettify, humanize } from '@/lib/startup/prettify'

beforeEach(() => {
  columns.clear()
  ddl.clear()
  columns.add('id')
  columns.add('isSilentMessage')
})

describe('add-drew-on-closed-file-field-v1', () => {
  it('is registered and labelled', () => {
    expect(addDrewOnClosedFileFieldMigration.id).toBe('add-drew-on-closed-file-field-v1')
    expect(migrations).toContain(addDrewOnClosedFileFieldMigration)
    expect(prettify('add-drew-on-closed-file-field-v1')).not.toBe(humanize('add-drew-on-closed-file-field-v1'))
  })

  it('adds the nullable INTEGER column, then has nothing left to do', async () => {
    expect(await addDrewOnClosedFileFieldMigration.shouldRun()).toBe(true)
    const result = await addDrewOnClosedFileFieldMigration.run()
    expect(result).toMatchObject({ success: true, itemsAffected: 1 })
    expect(ddl.get('drewOnClosedFile')).toBe('INTEGER DEFAULT NULL')
    expect(await addDrewOnClosedFileFieldMigration.shouldRun()).toBe(false)
  })

  it('is idempotent: a second run adds nothing', async () => {
    await addDrewOnClosedFileFieldMigration.run()
    const again = await addDrewOnClosedFileFieldMigration.run()
    expect(again).toMatchObject({ success: true, itemsAffected: 0 })
  })
})
