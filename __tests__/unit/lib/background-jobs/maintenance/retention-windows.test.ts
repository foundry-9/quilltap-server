/**
 * @jest-environment node
 *
 * The stale-chat window is read the same way on both sides (#509).
 *
 * The server reads `instance_settings['dataRetention']` through
 * `DataRetentionSettingsSchema` (`getDataRetentionSettings`: an unset row, or
 * one that does not parse, gives the defaults). The CLI cannot run zod, so it
 * reads the row with `staleChatDaysFromSetting`
 * (`lib/background-jobs/maintenance/retention-windows.ts`, in the CLI's core
 * bundle). The bounds are pinned here, over a table of rows, rather than by
 * an import, so `lib/schemas` does not import from `lib/background-jobs`.
 */

import {
  STALE_CHAT_RETENTION_DAYS,
  staleChatDaysFromSetting,
} from '@/lib/background-jobs/maintenance/retention-windows'
import * as constants from '@/lib/background-jobs/maintenance/retention-constants'
import { DataRetentionSettingsSchema } from '@/lib/schemas/settings.types'

/** What the server makes of the row: `readJsonSetting`'s rule. */
function serverDays(raw: string | null): number {
  const defaults = DataRetentionSettingsSchema.parse({})
  if (raw === null) return defaults.staleChatDays
  try {
    return DataRetentionSettingsSchema.parse(JSON.parse(raw)).staleChatDays
  } catch {
    return defaults.staleChatDays
  }
}

const ROWS: Array<string | null> = [
  null,
  '',
  'not json',
  '{',
  'null',
  '90',
  '"90"',
  '[]',
  '[90]',
  '{}',
  '{"staleChatDays":90}',
  '{"staleChatDays":90,"somethingElse":true}',
  '{"staleChatDays":"90"}',
  '{"staleChatDays":null}',
  '{"staleChatDays":true}',
  '{"staleChatDays":2.5}',
  '{"staleChatDays":1e3}',
  '{"staleChatDays":-5}',
  '{"staleChatDays":0}',
  '{"staleChatDays":1}',
  '{"staleChatDays":2}',
  '{"staleChatDays":30}',
  '{"staleChatDays":3649}',
  '{"staleChatDays":3650}',
  '{"staleChatDays":3651}',
  '{"staleChatDays":1e400}',
  '{"staleDays":90}',
]

describe('staleChatDaysFromSetting', () => {
  it('falls back to the schema default', () => {
    expect(STALE_CHAT_RETENTION_DAYS).toBe(DataRetentionSettingsSchema.parse({}).staleChatDays)
  })

  it.each(ROWS.map((raw) => [raw === null ? '(no row)' : JSON.stringify(raw), raw] as const))(
    'reads %s as the server does',
    (_label, raw) => {
      expect(staleChatDaysFromSetting(raw)).toBe(serverDays(raw))
    },
  )

  it('reads a 90-day setting as 90', () => {
    expect(staleChatDaysFromSetting(JSON.stringify({ staleChatDays: 90 }))).toBe(90)
  })

  it('agrees with the schema at and around both bounds', () => {
    for (let n = -2; n <= 3; n++) {
      const raw = JSON.stringify({ staleChatDays: n })
      expect({ n, days: staleChatDaysFromSetting(raw) }).toEqual({ n, days: serverDays(raw) })
    }
    for (let n = 3647; n <= 3653; n++) {
      const raw = JSON.stringify({ staleChatDays: n })
      expect({ n, days: staleChatDaysFromSetting(raw) }).toEqual({ n, days: serverDays(raw) })
    }
  })
})

describe('retention-constants', () => {
  it('re-exports the windows, so the server has one copy of each', () => {
    expect(constants.STALE_CHAT_RETENTION_DAYS).toBe(STALE_CHAT_RETENTION_DAYS)
    expect(constants.staleChatDaysFromSetting).toBe(staleChatDaysFromSetting)
    expect(typeof constants.resolveStaleChatDays).toBe('function')
  })
})
