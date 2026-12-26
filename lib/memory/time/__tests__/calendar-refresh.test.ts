/**
 * Bug 212 — the instance timezone (`InstanceSettings.timezone`) feeds the memory
 * calendar, cached for the synchronous resolvers, and a failed read falls back.
 */

jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(),
}))
jest.mock('@/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn().mockReturnThis() },
}))

import { defaultInstanceSettings, getInstanceSettings } from '@/lib/instance-settings'
import { refreshMemoryTimeZone } from '../calendar-refresh'
import { getMemoryTimeZone, resetMemoryTimeZoneCacheForTests } from '../calendar'

const mockedSettings = jest.mocked(getInstanceSettings)

describe('refreshMemoryTimeZone', () => {
  const savedEnv = process.env.QUILLTAP_TIMEZONE
  beforeEach(() => {
    resetMemoryTimeZoneCacheForTests()
    process.env.QUILLTAP_TIMEZONE = 'Europe/London'
  })
  afterEach(() => {
    resetMemoryTimeZoneCacheForTests()
    if (savedEnv === undefined) delete process.env.QUILLTAP_TIMEZONE
    else process.env.QUILLTAP_TIMEZONE = savedEnv
  })

  it('reads the instance timezone and caches it', async () => {
    mockedSettings.mockResolvedValue({ timezone: 'America/Chicago' } as never)
    expect(await refreshMemoryTimeZone(1_000)).toBe('America/Chicago')
    expect(getMemoryTimeZone()).toBe('America/Chicago')
    // Within the TTL no second read.
    await refreshMemoryTimeZone(2_000)
    expect(mockedSettings).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['its row names no zone', { timezone: null }],
    ['its row names a zone that does not exist', { timezone: 'Mars/Olympus_Mons' }],
    ['it has saved no settings yet', null],
  ])('falls back to QUILLTAP_TIMEZONE when %s', async (_case, settings) => {
    mockedSettings.mockResolvedValue((settings ?? defaultInstanceSettings()) as never)
    expect(await refreshMemoryTimeZone(1_000)).toBe('Europe/London')
  })

  it('never throws when the read fails', async () => {
    mockedSettings.mockRejectedValue(new Error('no database'))
    await expect(refreshMemoryTimeZone(1_000)).resolves.toBe('Europe/London')
  })
})
