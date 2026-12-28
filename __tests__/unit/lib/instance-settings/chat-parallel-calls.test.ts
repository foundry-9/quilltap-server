/**
 * Unit tests for the chat parallel-calls instance setting accessors
 * (`instance_settings['chatParallelCalls']`). A response's tool batch, a
 * memory extraction and the work after a summary fold read their cap through
 * these, so the defaulting here decides how many calls a chat makes at once.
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
  getChatParallelCallsSettings,
  setChatParallelCallsSettings,
  getCharacterGenerationSettings,
  isPortableInstanceSettingKey,
} from '@/lib/instance-settings'
import { openInstanceSettingsTable, type InstanceSettingsTable } from '../../../helpers/instance-settings-table'

const mockRawQuery = jest.mocked(rawQuery)

describe('chatParallelCalls instance setting', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('defaults to 4 parallel calls when the setting is unset', async () => {
    mockRawQuery.mockResolvedValue([] as never)
    await expect(getChatParallelCallsSettings()).resolves.toEqual({ maxParallelCalls: 4 })
  })

  it('returns the stored value', async () => {
    mockRawQuery.mockResolvedValue([{ value: JSON.stringify({ maxParallelCalls: 1 }) }] as never)
    await expect(getChatParallelCallsSettings()).resolves.toEqual({ maxParallelCalls: 1 })
  })

  it.each([0, 17, 2.5, 'four'])('falls back to the default on an invalid stored value (%p)', async (bad) => {
    mockRawQuery.mockResolvedValue([{ value: JSON.stringify({ maxParallelCalls: bad }) }] as never)
    await expect(getChatParallelCallsSettings()).resolves.toEqual({ maxParallelCalls: 4 })
  })

  it('falls back to the default when the read throws', async () => {
    mockRawQuery.mockRejectedValue(new Error('db down'))
    await expect(getChatParallelCallsSettings()).resolves.toEqual({ maxParallelCalls: 4 })
  })

  describe('setChatParallelCallsSettings', () => {
    let table: InstanceSettingsTable
    beforeEach(() => {
      table = openInstanceSettingsTable()
    })
    afterEach(() => table.close())

    it('writes the validated value under the chatParallelCalls key and echoes it', async () => {
      await expect(setChatParallelCallsSettings({ maxParallelCalls: 8 })).resolves.toEqual({ maxParallelCalls: 8 })
      expect(table.text('chatParallelCalls')).toBe('{"maxParallelCalls":8}')
    })

    it('refuses an out-of-range value without writing', async () => {
      await expect(setChatParallelCallsSettings({ maxParallelCalls: 99 })).rejects.toThrow()
      expect(table.text('chatParallelCalls')).toBeUndefined()
    })
  })

  it('is its own dial: it reads its own key, never the character generators\'', async () => {
    mockRawQuery.mockImplementation((async (_sql: string, params: unknown[]) =>
      params[0] === 'chatParallelCalls'
        ? [{ value: JSON.stringify({ maxParallelCalls: 2 }) }]
        : [{ value: JSON.stringify({ maxParallelCalls: 9 }) }]) as never)
    await expect(getChatParallelCallsSettings()).resolves.toEqual({ maxParallelCalls: 2 })
    await expect(getCharacterGenerationSettings()).resolves.toEqual({ maxParallelCalls: 9 })
  })

  it('is portable: it travels with an instance-settings export', () => {
    expect(isPortableInstanceSettingKey('chatParallelCalls')).toBe(true)
  })
})
