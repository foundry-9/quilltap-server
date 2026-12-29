/**
 * The `instance-settings` export type carries the keys the registry declares
 * portable, and nothing else (refactor 4.17 spec 6, §5.5). Portability is by
 * declaration: a key of class `preference` or `setting` travels; a `state`
 * key, and any key the registry does not name, never does.
 *
 * Each withheld key would do specific damage if it travelled: the three
 * mount-point pointers are UUIDs into the exporting instance's own mount-index
 * database, `lastMaintenanceSweepAt` would make the receiving instance skip a
 * sweep it never ran, `highest_app_version` is the version guard's downgrade
 * tripwire, and a one-shot upgrade marker would make the receiving instance
 * skip the work it records.
 */

jest.mock('@/lib/database/manager', () => ({
  rawQuery: jest.fn(),
}))

jest.mock('@/lib/logger', () => ({
  logger: { warn: jest.fn(), info: jest.fn(), debug: jest.fn(), error: jest.fn(), child: jest.fn().mockReturnThis() },
}))

import { listPortableInstanceSettings, isPortableInstanceSettingKey } from '@/lib/instance-settings'
import { PREFERENCE_KEYS, SETTING_KEYS, STATE_KEYS } from '@/lib/instance-settings/keys'
import { rawQuery } from '@/lib/database/manager'
import { sqliteError } from '../../../helpers/sqlite-fault'

describe('listPortableInstanceSettings', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('withholds every state key and keeps the settings', async () => {
    ;(rawQuery as jest.Mock).mockResolvedValue([
      { key: 'maxConcurrentJobs', value: '8' },
      { key: 'lanternBackgroundsMountPointId', value: 'mp-lantern' },
      { key: 'memoryRecall', value: '{"scopePolicy":"down-weight"}' },
      { key: 'userUploadsMountPointId', value: 'mp-uploads' },
      { key: 'generalMountPointId', value: 'mp-general' },
      { key: 'lastMaintenanceSweepAt', value: '2026-08-01T00:00:00.000Z' },
      { key: 'highest_app_version', value: '4.8.0' },
      { key: 'dataRetention', value: '{"staleChatDays":30}' },
      { key: 'taboo', value: '{"phrases":["weight-bearing"]}' },
    ])

    const settings = await listPortableInstanceSettings()

    expect(settings.map((s) => s.key)).toEqual([
      'maxConcurrentJobs',
      'memoryRecall',
      'dataRetention',
      'taboo',
    ])
  })

  it('carries the preference keys folded from the chat_settings row', async () => {
    ;(rawQuery as jest.Mock).mockResolvedValue([
      { key: 'composer', value: '{"composerEmoji":false}' },
      { key: 'conciergeSettings', value: '{"enabled":false}' },
      { key: 'taboo', value: '{"phrases":[]}' },
      { key: 'timezone', value: '"Asia/Tokyo"' },
    ])

    expect((await listPortableInstanceSettings()).map((s) => s.key)).toEqual([
      'composer',
      'conciergeSettings',
      'taboo',
      'timezone',
    ])
  })

  it('withholds the one-shot upgrade markers and any key the registry does not name', async () => {
    ;(rawQuery as jest.Mock).mockResolvedValue([
      { key: 'builtInRoleplayTemplateRekeys', value: '{}' },
      { key: 'headshoulders_backfill_enqueued_v1', value: 'true' },
      { key: 'shared_wardrobe_moved_to_general_v1', value: 'true' },
      { key: 'wardrobe_folder_migrated_v1', value: 'true' },
      { key: 'someKeyNoReleaseDeclared', value: '{}' },
      { key: 'characterLog', value: '{"retentionDays":0}' },
    ])

    expect((await listPortableInstanceSettings()).map((s) => s.key)).toEqual(['characterLog'])
  })

  it('declares exactly the preference and setting keys portable', () => {
    for (const key of [...PREFERENCE_KEYS, ...SETTING_KEYS]) expect({ key, portable: isPortableInstanceSettingKey(key) }).toEqual({ key, portable: true })
    for (const key of STATE_KEYS) expect({ key, portable: isPortableInstanceSettingKey(key) }).toEqual({ key, portable: false })
    expect(isPortableInstanceSettingKey('someKeyNoReleaseDeclared')).toBe(false)
  })

  it('rejects when the table cannot be read: an empty export would pass for a good one', async () => {
    ;(rawQuery as jest.Mock).mockRejectedValue(sqliteError('SQLITE_BUSY'))

    await expect(listPortableInstanceSettings()).rejects.toMatchObject({ code: 'READ_FAILED' })
  })
})
