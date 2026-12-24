/**
 * The autonomous-room card's sums: when a cron line next fires, what a number
 * field holds, and the words for the default visibility.
 */

import { parseAutonomousNumber, tryCronNextRun, visibilityDefaultLabel } from '@/lib/ui/new-chat/autonomous-room'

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
  it('reads whole numbers, and money with its fraction', () => {
    expect(parseAutonomousNumber('budgetMaxTurns', ' 12 ')).toBe(12)
    expect(parseAutonomousNumber('budgetMaxTurns', '12.7')).toBe(12)
    expect(parseAutonomousNumber('budgetEstimatedSpendCapUSD', '2.50')).toBe(2.5)
  })

  it.each(['', '   ', 'lots', '0', '-3'])('takes %j for "not set"', (raw) => {
    expect(parseAutonomousNumber('budgetMaxTokens', raw)).toBeNull()
    expect(parseAutonomousNumber('budgetEstimatedSpendCapUSD', raw)).toBeNull()
  })

  it('takes an endless amount for "not set"', () => {
    expect(parseAutonomousNumber('budgetEstimatedSpendCapUSD', 'Infinity')).toBeNull()
  })
})
