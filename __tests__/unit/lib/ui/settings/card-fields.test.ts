/**
 * `parseRefreshMinutes` (`lib/ui/settings/card-fields`).
 */

import { parseRefreshMinutes } from '@/lib/ui/settings/card-fields'

describe('parseRefreshMinutes', () => {
  it('parses whole numbers', () => {
    expect(parseRefreshMinutes('5')).toBe(5)
    expect(parseRefreshMinutes('  7 ')).toBe(7)
  })

  it('clamps into 1..120', () => {
    expect(parseRefreshMinutes('0')).toBe(1)
    expect(parseRefreshMinutes('500')).toBe(120)
    expect(parseRefreshMinutes('120')).toBe(120)
    expect(parseRefreshMinutes('1')).toBe(1)
  })

  it('returns null for anything that is not a whole number', () => {
    expect(parseRefreshMinutes('')).toBeNull()
    expect(parseRefreshMinutes('abc')).toBeNull()
    expect(parseRefreshMinutes('2.5')).toBeNull()
    expect(parseRefreshMinutes('-3')).toBeNull()
  })
})
