/**
 * Unit tests for the Brahma Console instance setting accessors
 * (`instance_settings['brahmaConsole']`). Both the streaming orchestrator and
 * the one-shot `@Brahma` path resolve their agent-turn budget through these, so
 * defaulting/validation behaviour here decides how long a Console query may run.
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
import { getBrahmaConsoleSettings, setBrahmaConsoleSettings } from '@/lib/instance-settings'
import { openInstanceSettingsTable, type InstanceSettingsTable } from '../../../helpers/instance-settings-table'

const mockRawQuery = jest.mocked(rawQuery)

describe('brahmaConsole instance setting', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  describe('getBrahmaConsoleSettings', () => {
    it('returns the 10-turn default when the setting is unset', async () => {
      mockRawQuery.mockResolvedValue([] as never)
      await expect(getBrahmaConsoleSettings()).resolves.toEqual({ maxAgentTurns: 10 })
    })

    it('returns the stored value', async () => {
      mockRawQuery.mockResolvedValue([{ value: JSON.stringify({ maxAgentTurns: 120 }) }] as never)
      await expect(getBrahmaConsoleSettings()).resolves.toEqual({ maxAgentTurns: 120 })
    })

    it('falls back to defaults on unparseable JSON', async () => {
      mockRawQuery.mockResolvedValue([{ value: 'not json' }] as never)
      await expect(getBrahmaConsoleSettings()).resolves.toEqual({ maxAgentTurns: 10 })
    })

    it('returns a stored budget above the old 200 cap', async () => {
      mockRawQuery.mockResolvedValue([{ value: JSON.stringify({ maxAgentTurns: 1000 }) }] as never)
      await expect(getBrahmaConsoleSettings()).resolves.toEqual({ maxAgentTurns: 1000 })
    })

    it('falls back to defaults on out-of-range values', async () => {
      mockRawQuery.mockResolvedValue([{ value: JSON.stringify({ maxAgentTurns: 0 }) }] as never)
      await expect(getBrahmaConsoleSettings()).resolves.toEqual({ maxAgentTurns: 10 })
    })

    it('returns defaults when the read throws', async () => {
      mockRawQuery.mockRejectedValue(new Error('db down'))
      await expect(getBrahmaConsoleSettings()).resolves.toEqual({ maxAgentTurns: 10 })
    })
  })

  describe('setBrahmaConsoleSettings', () => {
    let table: InstanceSettingsTable
    beforeEach(() => {
      table = openInstanceSettingsTable()
    })
    afterEach(() => table.close())

    it('round-trips: what set writes, get reads back', async () => {
      await setBrahmaConsoleSettings({ maxAgentTurns: 75 })
      await expect(getBrahmaConsoleSettings()).resolves.toEqual({ maxAgentTurns: 75 })
    })

    it('rejects out-of-range values without writing', async () => {
      table.store('brahmaConsole', { maxAgentTurns: 40 })
      await expect(setBrahmaConsoleSettings({ maxAgentTurns: 0 })).rejects.toThrow()
      await expect(setBrahmaConsoleSettings({ maxAgentTurns: -3 })).rejects.toThrow()
      expect(table.stored('brahmaConsole')).toEqual({ maxAgentTurns: 40 })
    })
  })
})
