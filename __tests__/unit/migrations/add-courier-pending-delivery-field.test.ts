/**
 * add-courier-pending-delivery-field-v1 — adds `chat_messages.pendingExternalDelivery`,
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

import { addCourierPendingDeliveryFieldMigration } from '../../../migrations/scripts/add-courier-pending-delivery-field-v1'
import { migrations } from '../../../migrations/scripts'
import { prettify, humanize } from '@/lib/startup/prettify'

beforeEach(() => {
  columns.clear()
  ddl.clear()
  columns.add('id')
  columns.add('isSilentMessage')
})

describe('add-courier-pending-delivery-field-v1', () => {
  it('is registered and labelled', () => {
    expect(addCourierPendingDeliveryFieldMigration.id).toBe('add-courier-pending-delivery-field-v1')
    expect(migrations).toContain(addCourierPendingDeliveryFieldMigration)
    expect(prettify('add-courier-pending-delivery-field-v1')).not.toBe(humanize('add-courier-pending-delivery-field-v1'))
  })

  it('adds the nullable TEXT column, then has nothing left to do', async () => {
    expect(await addCourierPendingDeliveryFieldMigration.shouldRun()).toBe(true)
    const result = await addCourierPendingDeliveryFieldMigration.run()
    expect(result).toMatchObject({ success: true, itemsAffected: 1 })
    expect(ddl.get('pendingExternalDelivery')).toBe('TEXT DEFAULT NULL')
    expect(await addCourierPendingDeliveryFieldMigration.shouldRun()).toBe(false)
  })

  it('is idempotent: a second run adds nothing', async () => {
    await addCourierPendingDeliveryFieldMigration.run()
    const again = await addCourierPendingDeliveryFieldMigration.run()
    expect(again).toMatchObject({ success: true, itemsAffected: 0 })
  })
})
