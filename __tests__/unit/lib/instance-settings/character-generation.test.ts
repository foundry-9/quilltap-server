/**
 * Unit tests for the character-generation instance setting accessors
 * (`instance_settings['characterGeneration']`). Refine from Memories and
 * Instructions and Summon From Lore read the parallel-call cap through these,
 * so the defaulting here decides how many model calls a run makes at once.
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
  getCharacterGenerationSettings,
  setCharacterGenerationSettings,
  isPortableInstanceSettingKey,
} from '@/lib/instance-settings'

const mockRawQuery = jest.mocked(rawQuery)

describe('characterGeneration instance setting', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('defaults to 4 parallel calls when the setting is unset', async () => {
    mockRawQuery.mockResolvedValue([] as never)
    await expect(getCharacterGenerationSettings()).resolves.toEqual({ maxParallelCalls: 4 })
  })

  it('returns the stored value', async () => {
    mockRawQuery.mockResolvedValue([{ value: JSON.stringify({ maxParallelCalls: 1 }) }] as never)
    await expect(getCharacterGenerationSettings()).resolves.toEqual({ maxParallelCalls: 1 })
  })

  it.each([0, 17, 2.5, 'four'])('falls back to the default on an invalid stored value (%p)', async (bad) => {
    mockRawQuery.mockResolvedValue([{ value: JSON.stringify({ maxParallelCalls: bad }) }] as never)
    await expect(getCharacterGenerationSettings()).resolves.toEqual({ maxParallelCalls: 4 })
  })

  it('falls back to the default when the read throws', async () => {
    mockRawQuery.mockRejectedValue(new Error('db down'))
    await expect(getCharacterGenerationSettings()).resolves.toEqual({ maxParallelCalls: 4 })
  })

  it('writes the validated value under the characterGeneration key and echoes it', async () => {
    mockRawQuery.mockResolvedValue([] as never)
    await expect(setCharacterGenerationSettings({ maxParallelCalls: 8 })).resolves.toEqual({ maxParallelCalls: 8 })
    expect(mockRawQuery).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO "instance_settings"'), [
      'characterGeneration',
      '{"maxParallelCalls":8}',
    ])
  })

  it('refuses an out-of-range value without writing', async () => {
    await expect(setCharacterGenerationSettings({ maxParallelCalls: 99 })).rejects.toThrow()
    expect(mockRawQuery).not.toHaveBeenCalled()
  })

  it('is portable: it travels with an instance-settings export', () => {
    expect(isPortableInstanceSettingKey('characterGeneration')).toBe(true)
  })
})
