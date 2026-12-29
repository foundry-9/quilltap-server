/**
 * The chat ledgers' shared logging.
 */

import { logger } from '@/lib/logger'
import { ledgerLog } from '@/lib/database/repositories/ledger-rows'

jest.mock('@/lib/logger', () => ({ logger: { debug: jest.fn(), warn: jest.fn() } }))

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
