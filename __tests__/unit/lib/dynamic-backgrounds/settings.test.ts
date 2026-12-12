/**
 * @jest-environment node
 *
 * The dynamic-backgrounds settings: schema defaults and bounds, and the one
 * server-side reader (lib/dynamic-backgrounds/settings.ts).
 */

import {
  InstanceSettingsSchema,
  DynamicBackgroundsSettingsSchema,
  DYNAMIC_BACKGROUND_REFRESH_DEFAULT,
  DYNAMIC_BACKGROUND_REFRESH_MAX,
  DYNAMIC_BACKGROUND_REFRESH_MIN,
} from '@/lib/schemas/settings.types'
import { resolveDynamicBackgroundSettings } from '@/lib/dynamic-backgrounds/settings'
import { defaultChatSettings } from '@/lib/database/repositories/chat-settings.repository'
import { getInstanceSettings, defaultInstanceSettings } from '@/lib/instance-settings'

jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(),
}))

describe('DynamicBackgroundsSettingsSchema', () => {
  it('defaults to off, uncensored kept out, three minutes', () => {
    expect(DynamicBackgroundsSettingsSchema.parse({})).toEqual({
      enabled: false,
      allowUncensored: false,
      refreshMinutes: DYNAMIC_BACKGROUND_REFRESH_DEFAULT,
    })
    expect(DYNAMIC_BACKGROUND_REFRESH_DEFAULT).toBe(3)
  })

  it('holds the interval to whole minutes inside the bounds', () => {
    expect(DynamicBackgroundsSettingsSchema.safeParse({ refreshMinutes: DYNAMIC_BACKGROUND_REFRESH_MIN - 1 }).success).toBe(false)
    expect(DynamicBackgroundsSettingsSchema.safeParse({ refreshMinutes: DYNAMIC_BACKGROUND_REFRESH_MAX + 1 }).success).toBe(false)
    expect(DynamicBackgroundsSettingsSchema.safeParse({ refreshMinutes: 2.5 }).success).toBe(false)
    expect(DynamicBackgroundsSettingsSchema.safeParse({ refreshMinutes: DYNAMIC_BACKGROUND_REFRESH_MAX }).success).toBe(true)
  })

  it('is filled in on a chat-settings row that lacks it', () => {
    const shape = InstanceSettingsSchema.shape.dynamicBackgrounds
    expect(shape.parse(undefined)).toEqual({ enabled: false, allowUncensored: false, refreshMinutes: 3 })
  })

  it('agrees with the repository default for a fresh user', () => {
    expect(defaultChatSettings('u').dynamicBackgrounds).toEqual(DynamicBackgroundsSettingsSchema.parse({}))
  })
})

describe('resolveDynamicBackgroundSettings', () => {
  const repos = (row: unknown) => {
    jest.mocked(getInstanceSettings).mockResolvedValue((row ?? defaultInstanceSettings()) as never)
  }

  it('reads the instance settings', async () => {
    repos({ dynamicBackgrounds: { enabled: true, allowUncensored: true, refreshMinutes: 7 } })
    await expect(resolveDynamicBackgroundSettings()).resolves.toEqual({ enabled: true, allowUncensored: true, refreshMinutes: 7 })
    expect(getInstanceSettings).toHaveBeenCalled()
  })

  it('falls back to the defaults for no row or a malformed field', async () => {
    repos(null)
    await expect(resolveDynamicBackgroundSettings()).resolves.toEqual({ enabled: false, allowUncensored: false, refreshMinutes: 3 })
    repos({ dynamicBackgrounds: { enabled: true, refreshMinutes: 0 } })
    await expect(resolveDynamicBackgroundSettings()).resolves.toEqual({ enabled: false, allowUncensored: false, refreshMinutes: 3 })
  })
})
