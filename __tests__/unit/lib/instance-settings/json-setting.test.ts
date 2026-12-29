/**
 * Unit tests for the shared JSON-setting reader/writer behind the typed
 * instance-setting accessors (`readJsonSetting` / `writeJsonSetting` in
 * `lib/instance-settings/index.ts`, the second only inside `patchJsonSetting`,
 * whose own suite is `patch-json-setting.test.ts`). The helpers are private, so they are
 * exercised through two of the accessors built on them: the contract is the
 * same for every JSON setting, and the setters echo what they stored.
 */

jest.mock('@/lib/logger', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
    child: jest.fn().mockReturnThis(),
  },
}))

jest.mock('@/lib/database/manager', () => ({
  rawQuery: jest.fn(),
}))

jest.mock('@/lib/database/backends/sqlite/client', () => ({
  getRawDatabase: jest.fn(() => (global as Record<string, unknown>).__instanceSettingsDb),
}))

import { rawQuery } from '@/lib/database/manager'
import { logger } from '@/lib/logger'
import {
  getBrahmaConsoleSettings,
  getDataRetentionSettings,
  setBrahmaConsoleSettings,
  setDataRetentionSettings,
} from '@/lib/instance-settings'
import { openInstanceSettingsTable, type InstanceSettingsTable } from '../../../helpers/instance-settings-table'

const mockRawQuery = jest.mocked(rawQuery)

describe('JSON instance settings (shared reader/writer)', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('returns the defaults when the row is absent, without warning', async () => {
    mockRawQuery.mockResolvedValue([] as never)
    await expect(getDataRetentionSettings()).resolves.toEqual({ staleChatDays: 30 })
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('logs a damaged value once, by its key and its bad fields', async () => {
    mockRawQuery.mockResolvedValue([{ value: JSON.stringify({ staleChatDays: 'soon' }) }] as never)
    await expect(getDataRetentionSettings()).rejects.toMatchObject({ code: 'INVALID_ROW', id: 'dataRetention' })
    expect(logger.error).toHaveBeenCalledTimes(1)
    expect(logger.error).toHaveBeenCalledWith(
      '[InstanceSettings] A stored setting is damaged',
      expect.objectContaining({ key: 'dataRetention', badFields: ['staleChatDays'] }),
    )
  })

  describe('the setters', () => {
    let table: InstanceSettingsTable
    beforeEach(() => {
      table = openInstanceSettingsTable()
    })
    afterEach(() => table.close())

    it('return the validated value they stored', async () => {
      await expect(setDataRetentionSettings({ staleChatDays: 45 })).resolves.toEqual({ staleChatDays: 45 })
      await expect(setBrahmaConsoleSettings({ maxAgentTurns: 80 })).resolves.toEqual({ maxAgentTurns: 80 })

      expect(table.text('dataRetention')).toBe(JSON.stringify({ staleChatDays: 45 }))
      expect(table.text('brahmaConsole')).toBe(JSON.stringify({ maxAgentTurns: 80 }))
    })

    it('refuse an invalid value without writing', async () => {
      await expect(setBrahmaConsoleSettings({ maxAgentTurns: 0 })).rejects.toThrow()
      expect(table.text('brahmaConsole')).toBeUndefined()
    })

    it('round-trip through the shared writer and reader', async () => {
      await setBrahmaConsoleSettings({ maxAgentTurns: 120 })
      await expect(getBrahmaConsoleSettings()).resolves.toEqual({ maxAgentTurns: 120 })
    })
  })
})
