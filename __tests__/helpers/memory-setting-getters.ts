/**
 * The readers of the five memory settings, for a suite that mocks
 * `@/lib/instance-settings`. Each answers its default:
 *
 * ```ts
 * jest.mock('@/lib/instance-settings', () => ({
 *   ...jest.requireActual('<path>/helpers/memory-setting-getters').memorySettingGetters(),
 * }))
 * ```
 *
 * and {@link damageMemorySetting} makes the next read of one fail as the real
 * reader does over a damaged value.
 */

import { InvalidSettingError } from '@/lib/instance-settings/errors'
import { INSTANCE_SETTING_KEYS } from '@/lib/instance-settings/keys'

/** Each memory setting's key, its reader, and a field to damage. */
const MEMORY_SETTING_READERS = [
  ['memoryExtractionLimits', 'getMemoryExtractionLimits', 'maxPerHour'],
  ['memoryExtractionMode', 'getMemoryExtractionModeSettings', 'otherPass'],
  ['memoryRecall', 'getMemoryRecallSettings', 'scopePolicy'],
  ['memoryConsolidation', 'getMemoryConsolidationSettings', 'watermark'],
  ['memoryMaintenance', 'getMemoryMaintenanceSettings', 'perCharacterCap'],
] as const

type MemorySettingReader = (typeof MEMORY_SETTING_READERS)[number]

/** The five settings, for `it.each`. */
export const MEMORY_SETTING_NAMES = MEMORY_SETTING_READERS.map(([key]) => key)

export function memorySettingGetters(): Record<MemorySettingReader[1], jest.Mock> {
  return Object.fromEntries(
    MEMORY_SETTING_READERS.map(([key, getter]) => [getter, jest.fn(async () => INSTANCE_SETTING_KEYS[key].default)]),
  ) as unknown as Record<MemorySettingReader[1], jest.Mock>
}

/** The next read of the setting meets a damaged value. The suite must mock the readers. */
export function damageMemorySetting(name: MemorySettingReader[0]): void {
  const [key, getter, field] = MEMORY_SETTING_READERS.find(([known]) => known === name)!
  // Asked for here: the suite's own factory for the module loads this file.
  const instanceSettings = jest.requireMock<typeof import('@/lib/instance-settings')>('@/lib/instance-settings')
  jest.mocked(instanceSettings[getter]).mockRejectedValueOnce(new InvalidSettingError(key, 40, [field]))
}
