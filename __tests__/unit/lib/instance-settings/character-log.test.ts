/**
 * Unit tests for the characters' Log retention accessors
 * (`instance_settings['characterLog']`). The daily cleanup scheduler reads
 * this to decide whether, and on how many days, the Log is pruned; the
 * default keeps every line.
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
import {
  getCharacterLogSettings,
  setCharacterLogSettings,
  listPortableInstanceSettings,
} from '@/lib/instance-settings'
import { openInstanceSettingsTable, type InstanceSettingsTable } from '../../../helpers/instance-settings-table'

const mockRawQuery = jest.mocked(rawQuery)

describe('characterLog instance setting', () => {
  let table: InstanceSettingsTable
  beforeEach(() => {
    jest.clearAllMocks()
    table = openInstanceSettingsTable()
  })
  afterEach(() => table.close())

  describe('getCharacterLogSettings', () => {
    it('keeps every line (0) when the setting is unset', async () => {
      mockRawQuery.mockResolvedValue([] as never)
      await expect(getCharacterLogSettings()).resolves.toEqual({ retentionDays: 0 })
    })

    it('returns the stored value', async () => {
      mockRawQuery.mockResolvedValue([{ value: JSON.stringify({ retentionDays: 90 }) }] as never)
      await expect(getCharacterLogSettings()).resolves.toEqual({ retentionDays: 90 })
    })

    it('falls back to keeping every line on unparseable JSON', async () => {
      mockRawQuery.mockResolvedValue([{ value: 'not json' }] as never)
      await expect(getCharacterLogSettings()).resolves.toEqual({ retentionDays: 0 })
    })

    it('falls back to keeping every line on an out-of-range value', async () => {
      mockRawQuery.mockResolvedValue([{ value: JSON.stringify({ retentionDays: 5000 }) }] as never)
      await expect(getCharacterLogSettings()).resolves.toEqual({ retentionDays: 0 })
    })

    it('falls back to keeping every line when the read throws', async () => {
      mockRawQuery.mockRejectedValue(new Error('db down'))
      await expect(getCharacterLogSettings()).resolves.toEqual({ retentionDays: 0 })
    })
  })

  describe('setCharacterLogSettings', () => {
    it('round-trips under the characterLog key and echoes what it stored', async () => {
      await expect(setCharacterLogSettings({ retentionDays: 365 })).resolves.toEqual({ retentionDays: 365 })
      expect(table.stored('characterLog')).toEqual({ retentionDays: 365 })
      await expect(getCharacterLogSettings()).resolves.toEqual({ retentionDays: 365 })
    })

    it('accepts both ends of the range', async () => {
      await expect(setCharacterLogSettings({ retentionDays: 0 })).resolves.toEqual({ retentionDays: 0 })
      await expect(setCharacterLogSettings({ retentionDays: 3650 })).resolves.toEqual({ retentionDays: 3650 })
    })

    it('rejects out-of-range and fractional values without writing', async () => {
      await expect(setCharacterLogSettings({ retentionDays: -1 })).rejects.toThrow()
      await expect(setCharacterLogSettings({ retentionDays: 3651 })).rejects.toThrow()
      await expect(setCharacterLogSettings({ retentionDays: 1.5 })).rejects.toThrow()
      expect(table.text('characterLog')).toBeUndefined()
    })
  })

  it('travels in the instance-settings export', async () => {
    table.store('characterLog', { retentionDays: 30 })
    table.storeText('highest_app_version', '"4.17.0"')

    const rows = await listPortableInstanceSettings()

    expect(rows).toEqual([{ key: 'characterLog', value: JSON.stringify({ retentionDays: 30 }) }])
  })
})
