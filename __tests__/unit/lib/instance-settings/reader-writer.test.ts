/**
 * @jest-environment node
 *
 * The one reader and the one writer of the instance-wide preferences
 * (`getInstanceSettings` / `updateInstanceSettings`, refactor 4.17 spec 6
 * §5.2), backed in this phase by the single user's `chat_settings` row; and
 * the row's one picking rule (`lib/instance-settings/legacy-row.ts`).
 */

import { getRepositories } from '@/lib/repositories/factory'
import {
  InstanceSettingsWriteInChildError,
  defaultInstanceSettings,
  getInstanceSettings,
  updateInstanceSettings,
} from '@/lib/instance-settings'
import { legacyRowToKeys, pickInstanceRow, repairLegacyRow } from '@/lib/instance-settings/legacy-row'
import { PREFERENCE_KEYS } from '@/lib/instance-settings/keys'
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id'

const ROW_ID = '33333333-3333-4333-8333-333333333333'

function storedRow(overrides: Record<string, unknown> = {}) {
  return {
    ...defaultInstanceSettings(),
    id: ROW_ID,
    userId: SINGLE_USER_ID,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
    ...overrides,
  }
}

let chatSettings: { findForInstance: jest.Mock; updateForUser: jest.Mock }

beforeEach(() => {
  jest.clearAllMocks()
  chatSettings = { findForInstance: jest.fn(), updateForUser: jest.fn() }
  jest.mocked(getRepositories).mockReturnValue({ chatSettings } as never)
})

describe('getInstanceSettings', () => {
  it('answers the defaults, never null, before anything is saved', async () => {
    chatSettings.findForInstance.mockResolvedValue(null)
    await expect(getInstanceSettings()).resolves.toEqual(defaultInstanceSettings())
  })

  it("answers the instance row's settings without its identity fields", async () => {
    chatSettings.findForInstance.mockResolvedValue(storedRow({ timezone: 'America/Chicago' }))

    const settings = await getInstanceSettings()

    expect(settings.timezone).toBe('America/Chicago')
    for (const field of ['id', 'userId', 'createdAt', 'updatedAt']) {
      expect(settings).not.toHaveProperty(field)
    }
  })

  it('reads afresh on every call', async () => {
    chatSettings.findForInstance
      .mockResolvedValueOnce(storedRow({ timezone: 'Asia/Tokyo' }))
      .mockResolvedValueOnce(storedRow({ timezone: 'Europe/Paris' }))

    expect((await getInstanceSettings()).timezone).toBe('Asia/Tokyo')
    expect((await getInstanceSettings()).timezone).toBe('Europe/Paris')
    expect(chatSettings.findForInstance).toHaveBeenCalledTimes(2)
  })
})

describe('updateInstanceSettings', () => {
  const savedChildFlag = process.env.QUILLTAP_JOB_CHILD

  afterEach(() => {
    if (savedChildFlag === undefined) delete process.env.QUILLTAP_JOB_CHILD
    else process.env.QUILLTAP_JOB_CHILD = savedChildFlag
  })

  it("writes the patch to the single user's row and answers the new settings", async () => {
    chatSettings.updateForUser.mockImplementation(async (_userId: string, patch: Record<string, unknown>) => storedRow(patch))

    const settings = await updateInstanceSettings({ timezone: 'America/Chicago', customTools: false })

    expect(chatSettings.updateForUser).toHaveBeenCalledWith(SINGLE_USER_ID, { timezone: 'America/Chicago', customTools: false })
    expect(settings.timezone).toBe('America/Chicago')
    expect(settings.customTools).toBe(false)
    expect(settings).not.toHaveProperty('id')
  })

  it('refuses a value its schema refuses, before writing', async () => {
    await expect(
      updateInstanceSettings({ autoLockSettings: { enabled: true, idleMinutes: 0 } }),
    ).rejects.toThrow()
    expect(chatSettings.updateForUser).not.toHaveBeenCalled()
  })

  it('answers a fresh read when the write finds no row to update', async () => {
    chatSettings.updateForUser.mockResolvedValue(null)
    chatSettings.findForInstance.mockResolvedValue(storedRow({ customTools: false }))
    await expect(updateInstanceSettings({ customTools: true })).resolves.toMatchObject({ customTools: false })
  })

  it('refuses in the job child before touching the database', async () => {
    process.env.QUILLTAP_JOB_CHILD = '1'

    await expect(updateInstanceSettings({ customTools: false })).rejects.toBeInstanceOf(
      InstanceSettingsWriteInChildError,
    )
    expect(getRepositories).not.toHaveBeenCalled()
    expect(chatSettings.updateForUser).not.toHaveBeenCalled()
  })

  it('reads as usual in the job child', async () => {
    process.env.QUILLTAP_JOB_CHILD = '1'
    chatSettings.findForInstance.mockResolvedValue(storedRow({ customTools: false }))
    expect((await getInstanceSettings()).customTools).toBe(false)
  })
})

describe('pickInstanceRow', () => {
  it('takes the newest row that passes the schema', () => {
    const older = storedRow({ id: '11111111-1111-4111-8111-111111111111', updatedAt: '2026-01-01T00:00:00.000Z', timezone: 'Asia/Tokyo' })
    const newer = storedRow({ updatedAt: '2026-06-01T00:00:00.000Z', timezone: 'Europe/Paris' })
    expect(pickInstanceRow([older, newer])?.timezone).toBe('Europe/Paris')
  })

  it('passes over a newer refused row for an older valid one', () => {
    const olderValid = storedRow({ id: '11111111-1111-4111-8111-111111111111', updatedAt: '2026-01-01T00:00:00.000Z', timezone: 'Asia/Tokyo' })
    const newerRefused = storedRow({ updatedAt: '2026-06-01T00:00:00.000Z', autoLockSettings: { enabled: true, idleMinutes: 0 } })
    expect(pickInstanceRow([newerRefused, olderValid])?.timezone).toBe('Asia/Tokyo')
  })

  it('repairs the newest row field by field when none passes', () => {
    const refused = storedRow({ autoLockSettings: { enabled: true, idleMinutes: 0 }, timezone: 'Europe/Paris' })
    const picked = pickInstanceRow([refused])
    expect(picked?.autoLockSettings).toEqual({ enabled: false, idleMinutes: 15 })
    expect(picked?.timezone).toBe('Europe/Paris')
  })

  it('answers null for no rows, and for a row refused on an identity field', () => {
    expect(pickInstanceRow([])).toBeNull()
    expect(repairLegacyRow(storedRow({ id: 'not-a-uuid' }))).toBeNull()
  })
})

describe('legacyRowToKeys', () => {
  it('folds a row into the 25 preference keys, groups keeping their column names', () => {
    const row = pickInstanceRow([storedRow({ timezone: 'Europe/Paris', composerEmoji: false, customTools: false })])!
    const keys = legacyRowToKeys(row)

    expect(Object.keys(keys).sort()).toEqual([...PREFERENCE_KEYS].sort())
    expect(keys.timezone).toBe('Europe/Paris')
    expect(keys.composer).toMatchObject({ composerEmoji: false, impersonationVoiceMode: 'off' })
    expect(keys.pascal).toMatchObject({ customTools: false, autoDetectRng: true })
    expect(keys.display).toEqual({ avatarDisplayMode: 'ALWAYS', avatarDisplayStyle: 'CIRCULAR', autoScrollOnResponseComplete: false })
    expect(keys).not.toHaveProperty('id')
    expect(keys).not.toHaveProperty('userId')
  })
})
