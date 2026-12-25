/**
 * The autonomous-room card's sums: when a cron line next fires, what a number
 * field holds, and the words for the default visibility.
 */

import {
  autonomousNumberText,
  parseAutonomousNumber,
  tryCronNextRun,
  typeAutonomousNumber,
  unreadableAutonomousFields,
  unreadableAutonomousReason,
  visibilityDefaultLabel,
} from '@/lib/ui/new-chat/autonomous-room'
import { enclaveSettingsRequest } from '@/lib/ui/new-chat/enclave-settings'
import { AUTONOMOUS_DEFAULTS, autonomousOverridesAsRequest } from '@/lib/ui/new-chat/new-chat-form'
import type { NewChatAutonomousState } from '@/lib/ui/new-chat/types'

describe('tryCronNextRun', () => {
  afterEach(() => jest.useRealTimers())

  it('gives the next time from now', () => {
    jest.useFakeTimers().setSystemTime(new Date(2026, 2, 4, 10, 30))
    expect(tryCronNextRun('  0 12 * * *  ')).toEqual({ ok: true, next: new Date(2026, 2, 4, 12, 0) })
  })

  it('has no next run for a blank line, or one that never fires', () => {
    expect(tryCronNextRun('   ')).toEqual({ ok: true, next: null })
    expect(tryCronNextRun('0 0 30 2 *')).toEqual({ ok: true, next: null })
  })

  it('says why a line cannot be read', () => {
    const result = tryCronNextRun('every other Tuesday')
    expect(result.ok).toBe(false)
    expect(!result.ok && result.error).toBeTruthy()
  })
})

describe('visibilityDefaultLabel', () => {
  it('words each default, taking none for "owner only"', () => {
    expect(visibilityDefaultLabel('household')).toBe('household')
    expect(visibilityDefaultLabel('open')).toBe('open')
    expect(visibilityDefaultLabel('owner_only')).toBe('owner only')
    expect(visibilityDefaultLabel(undefined)).toBe('owner only')
  })
})

describe('parseAutonomousNumber', () => {
  const WHOLE = ['scheduleFreshnessHours', 'budgetMaxTurns', 'budgetMaxTokens', 'budgetMaxWallClockMinutes'] as const
  const EVERY = [...WHOLE, 'budgetEstimatedSpendCapUSD'] as const

  it.each(EVERY)('%s: reads a number, its thousands separated or not', (field) => {
    expect(parseAutonomousNumber(field, ' 12 ')).toEqual({ ok: true, value: 12 })
    expect(parseAutonomousNumber(field, '1,000,000')).toEqual({ ok: true, value: 1_000_000 })
  })

  it.each(EVERY)('%s: takes a blank for "not set"', (field) => {
    expect(parseAutonomousNumber(field, '')).toEqual({ ok: true, value: null })
    expect(parseAutonomousNumber(field, '   ')).toEqual({ ok: true, value: null })
  })

  it.each(EVERY)('%s: refuses what is not a number, and what is not more than zero', (field) => {
    for (const raw of ['lots', '100k', '12 hours', '0', '-3', 'Infinity']) {
      expect(parseAutonomousNumber(field, raw)).toEqual({ ok: false })
    }
  })

  it.each(WHOLE)('%s: refuses a fraction', (field) => {
    expect(parseAutonomousNumber(field, '12.7')).toEqual({ ok: false })
  })

  it('reads the spend cap with its cents', () => {
    const cap = (raw: string) => parseAutonomousNumber('budgetEstimatedSpendCapUSD', raw)
    expect(cap('2.50')).toEqual({ ok: true, value: 2.5 })
    expect(cap('1,000.50')).toEqual({ ok: true, value: 1000.5 })
    expect(cap('.5')).toEqual({ ok: true, value: 0.5 })
    expect(cap('0.00')).toEqual({ ok: false })
  })
})

describe('what is typed in the number fields', () => {
  const EMPTY: NewChatAutonomousState = { ...AUTONOMOUS_DEFAULTS, enabled: true }
  const type = (state: NewChatAutonomousState, ...entry: [Parameters<typeof typeAutonomousNumber>[1], string]) => ({
    ...state,
    ...typeAutonomousNumber(state, ...entry),
  })

  it('keeps the words beside the value they come to, and never sends them', () => {
    const state = type(EMPTY, 'budgetEstimatedSpendCapUSD', '2.50')
    expect(state.budgetEstimatedSpendCapUSD).toBe(2.5)
    expect(autonomousNumberText(state, 'budgetEstimatedSpendCapUSD')).toBe('2.50')
    expect(unreadableAutonomousReason(state)).toBeNull()
    expect(enclaveSettingsRequest('Room', state)).not.toHaveProperty('typed')
    expect(autonomousOverridesAsRequest(state)).not.toHaveProperty('typed')
  })

  it('names every field that cannot be read, in the order of the card', () => {
    let state = type(EMPTY, 'budgetEstimatedSpendCapUSD', '2,50')
    state = type(state, 'budgetMaxTurns', '0')
    expect(unreadableAutonomousFields(state)).toEqual(['budgetMaxTurns', 'budgetEstimatedSpendCapUSD'])
    expect(unreadableAutonomousReason(state)).toBe('Pray mend what cannot be read first: Max turns, Spend cap.')
    expect(unreadableAutonomousFields(type(type(state, 'budgetMaxTurns', ''), 'budgetEstimatedSpendCapUSD', '3'))).toEqual([])
  })

  it('lets the words go once the value is another', () => {
    const state = { ...type(EMPTY, 'budgetMaxTokens', 'lots'), budgetMaxTokens: 2500 }
    expect(autonomousNumberText(state, 'budgetMaxTokens')).toBe('2500')
    expect(unreadableAutonomousFields(state)).toEqual([])
  })
})
