/**
 * `salvageSetting`: what is kept of a stored setting its schema refuses
 * (refactor 5.1 S2.P1).
 */

jest.mock('@/lib/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() },
}))

import { z } from 'zod'
import { logger } from '@/lib/logger'
import { INSTANCE_SETTING_KEYS, type InstanceSettingKey } from '@/lib/instance-settings/keys'
import { salvageSetting } from '@/lib/instance-settings/salvage'

const salvage = (key: InstanceSettingKey, value: unknown): any => salvageText(key, JSON.stringify(value))
const salvageText = (key: InstanceSettingKey, text: string): any =>
  salvageSetting(key, INSTANCE_SETTING_KEYS[key].schema, INSTANCE_SETTING_KEYS[key].default, text)
const badFields = () => jest.mocked(logger.warn).mock.calls.map(([, context]) => (context as any).badFields)

beforeEach(() => jest.clearAllMocks())

describe('salvageSetting', () => {
  it('answers a good value as its schema reads it, without a warning', () => {
    expect(salvage('history', { recentEntries: 3 })).toEqual({ standingFactsCapWords: 1000, recentEntries: 3 })
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('gives each bad field its default and keeps the rest', () => {
    expect(salvage('memoryRecall', { scopePolicy: 'sometimes', expandRelated: true, perTurnConversationSummaries: 1 })).toEqual({
      scopePolicy: 'down-weight',
      expandRelated: true,
      perTurnConversationSummaries: false,
    })
    expect(badFields()).toEqual([['scopePolicy', 'perTurnConversationSummaries']])
  })

  it('goes into a nested object', () => {
    expect(
      salvage('memoryMaintenance', { enabled: true, phases: { foldNearDuplicates: 'no', demote: false, retire: false } }),
    ).toMatchObject({ enabled: true, phases: { foldNearDuplicates: true, demote: false, retire: false } })
    expect(badFields()).toEqual([['phases.foldNearDuplicates']])
  })

  it('keeps the good entries of a map and does not log the keys of the bad ones', () => {
    expect(salvage('memoryMaintenance', { perCharacterCapOverrides: { elowen: 900, tobias: 'lots' } })).toMatchObject({
      perCharacterCapOverrides: { elowen: 900 },
    })
    expect(badFields()).toEqual([['perCharacterCapOverrides']])
  })

  it('keeps the good entries of a list, in order', () => {
    expect(salvage('taboo', { phrases: ['tapestry', 7, 'x'.repeat(201), 'weight-bearing'] })).toEqual({
      phrases: ['tapestry', 'weight-bearing'],
    })
    expect(badFields()).toEqual([['phrases']])
  })

  it('keeps the good entries of a setting that is a map itself', () => {
    const entry = { folder: 'Brahma', path: 'Brahma/a.png', sha256: 'sha', uploadedAt: '2026-06-01T00:00:00.000Z' }
    expect(salvageSetting('consoleUploads', INSTANCE_SETTING_KEYS.consoleUploads.schema, {}, JSON.stringify({ a: entry, b: { folder: 1 } }))).toEqual({ a: entry })
  })

  it.each([
    ['text that is not JSON', '{"recentEntries": secret', '(not JSON)'],
    ['nothing at all', '', '(not JSON)'],
    ['null', 'null', '(whole value)'],
    ['a list', '[1]', '(whole value)'],
  ])('answers the defaults for %s, and logs none of it', (_label, text, reported) => {
    expect(salvageText('history', text)).toEqual({ standingFactsCapWords: 1000, recentEntries: 5 })
    expect(badFields()).toEqual([[reported]])
    expect(logger.warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ key: 'history', storedLength: text.length }))
    expect(JSON.stringify(jest.mocked(logger.warn).mock.calls)).not.toContain('secret')
  })

  it('answers the defaults when the kept fields do not pass together', () => {
    const schema = z
      .object({ low: z.number(), high: z.number() })
      .refine((range) => range.low <= range.high, 'low must not be above high')
    expect(salvageSetting('range', schema, { low: 1, high: 2 }, '{"low":9,"high":3}')).toEqual({ low: 1, high: 2 })
  })

  it('fills in a field that is missing and has no default of its own, and says so', () => {
    const schema = z.object({ low: z.number(), high: z.number() })
    expect(salvageSetting('range', schema, { low: 1, high: 2 }, '{"high":3}')).toEqual({ low: 1, high: 3 })
    expect(badFields()).toEqual([['low']])
  })

  it('never hands out the defaults themselves', () => {
    const defaults = INSTANCE_SETTING_KEYS.taboo.default as { phrases: string[] }
    const first = salvageText('taboo', 'broken')
    first.phrases.push('tapestry')
    expect(defaults).toEqual({ phrases: [] })
  })

  it('takes thousands of entries', () => {
    const overrides = Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`id-${i}`, i % 2 ? 500 : -1]))
    expect(Object.keys(salvage('memoryMaintenance', { perCharacterCapOverrides: overrides }).perCharacterCapOverrides)).toHaveLength(2500)
  })
})
