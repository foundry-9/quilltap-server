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

import { rawQuery } from '@/lib/database/manager'
import {
  getCharacterLogSettings,
  setCharacterLogSettings,
  listPortableInstanceSettings,
} from '@/lib/instance-settings'

const mockRawQuery = jest.mocked(rawQuery)

/** Back `rawQuery` with a tiny in-memory key/value table. */
function useStore(): Map<string, string> {
  const store = new Map<string, string>()
  mockRawQuery.mockImplementation(async (sql: string, params?: unknown[]) => {
    const text = sql.trim()
    if (text.startsWith('SELECT "key", "value"')) {
      return [...store.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, value]) => ({ key, value })) as never
    }
    if (text.startsWith('SELECT')) {
      const value = store.get((params as string[])[0])
      return (value === undefined ? [] : [{ value }]) as never
    }
    store.set((params as string[])[0], (params as string[])[1])
    return { changes: 1 } as never
  })
  return store
}

describe('characterLog instance setting', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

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
      const store = useStore()

      await expect(setCharacterLogSettings({ retentionDays: 365 })).resolves.toEqual({ retentionDays: 365 })
      expect(JSON.parse(store.get('characterLog')!)).toEqual({ retentionDays: 365 })
      await expect(getCharacterLogSettings()).resolves.toEqual({ retentionDays: 365 })
    })

    it('accepts both ends of the range', async () => {
      useStore()
      await expect(setCharacterLogSettings({ retentionDays: 0 })).resolves.toEqual({ retentionDays: 0 })
      await expect(setCharacterLogSettings({ retentionDays: 3650 })).resolves.toEqual({ retentionDays: 3650 })
    })

    it('rejects out-of-range and fractional values without writing', async () => {
      await expect(setCharacterLogSettings({ retentionDays: -1 })).rejects.toThrow()
      await expect(setCharacterLogSettings({ retentionDays: 3651 })).rejects.toThrow()
      await expect(setCharacterLogSettings({ retentionDays: 1.5 })).rejects.toThrow()
      expect(mockRawQuery).not.toHaveBeenCalled()
    })
  })

  it('travels in the instance-settings export', async () => {
    const store = useStore()
    store.set('characterLog', JSON.stringify({ retentionDays: 30 }))
    store.set('highest_app_version', '"4.17.0"')

    const rows = await listPortableInstanceSettings()

    expect(rows).toEqual([{ key: 'characterLog', value: JSON.stringify({ retentionDays: 30 }) }])
  })
})
