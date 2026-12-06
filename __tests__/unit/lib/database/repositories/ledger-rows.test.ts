/**
 * @jest-environment node
 *
 * The chat ledgers' shared read and logging plumbing.
 */

import { logger } from '@/lib/logger'
import { keepValidRows, ledgerLog, readEveryLedgerRow } from '@/lib/database/repositories/ledger-rows'

jest.mock('@/lib/logger', () => ({ logger: { debug: jest.fn(), warn: jest.fn() } }))

const evenOnly = (n: number): number | null => (n % 2 === 0 ? n : null)

beforeEach(() => jest.clearAllMocks())

describe('ledgerLog', () => {
  it('tags every line with the module, without a child logger', () => {
    const log = ledgerLog('held-mail')
    log.debug('read', { rows: 2 })
    log.warn('skipped')
    expect(logger.debug).toHaveBeenCalledWith('read', { module: 'held-mail', rows: 2 })
    expect(logger.warn).toHaveBeenCalledWith('skipped', { module: 'held-mail' })
  })
})

describe('keepValidRows', () => {
  it('keeps the rows the normaliser accepts, in order', () => {
    expect(keepValidRows([1, 2, 3, 4], evenOnly)).toEqual([2, 4])
  })
})

describe('readEveryLedgerRow', () => {
  it('logs the counts and tells the backup how many it skipped', () => {
    const onSkipped = jest.fn()
    const rows = readEveryLedgerRow([1, 2, 3, 4, 6], evenOnly, ledgerLog('t'), 'Read every row', { onSkipped })
    expect(rows).toEqual([2, 4, 6])
    expect(onSkipped).toHaveBeenCalledWith(2)
    expect(logger.debug).toHaveBeenCalledWith('Read every row', { module: 't', rows: 3, skipped: 2 })
  })
})
