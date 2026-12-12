import { describe, it, expect } from '@jest/globals'
import { truncateText } from '@/lib/utils/truncate-text'

describe('truncateText', () => {
  it('returns text that fits unchanged, at the cap and below it', () => {
    expect(truncateText('abcde', 5)).toBe('abcde')
    expect(truncateText('abc', 5)).toBe('abc')
    expect(truncateText('', 0)).toBe('')
  })

  it('gives an empty string for null and undefined', () => {
    expect(truncateText(null, 10)).toBe('')
    expect(truncateText(undefined, 10)).toBe('')
  })

  it('counts the ellipsis toward the cap', () => {
    const out = truncateText('abcdefghij', 6)
    expect(out).toBe('abcde…')
    expect(out.length).toBe(6)
  })

  it('keeps the ellipsis string it is given, and counts its whole length', () => {
    expect(truncateText('abcdefghij', 6, { ellipsis: '...' })).toBe('abc...')
    expect(truncateText('abcdefghij', 6, { ellipsis: '' })).toBe('abcdef')
  })

  it('never splits a surrogate pair at the cut', () => {
    // 'ab' + U+1F600 (two units) + 'cd': a cap of 4 with a bare cut ends mid-pair.
    const text = 'ab\u{1F600}cd'
    const bare = truncateText(text, 3, { ellipsis: '' })
    expect(bare).toBe('ab')
    // With the default ellipsis the cut is at 2, which is clean.
    expect(truncateText(text, 3)).toBe('ab…')
    // A cut at 3 would end on the high surrogate; it backs up one unit.
    const out = truncateText('abc\u{1F600}def', 5)
    expect(out).toBe('abc…')
    for (let max = 1; max <= text.length; max++) {
      const cut = truncateText(text, max, { ellipsis: '' })
      expect(cut.length).toBeLessThanOrEqual(max)
      expect(() => encodeURIComponent(cut)).not.toThrow()
    }
  })

  it('keeps a whole pair when the cut falls after it', () => {
    expect(truncateText('ab\u{1F600}cd', 4, { ellipsis: '' })).toBe('ab\u{1F600}')
  })

  it('never exceeds the cap', () => {
    const text = 'x'.repeat(50)
    for (let max = 0; max < 60; max++) {
      expect(truncateText(text, max).length).toBeLessThanOrEqual(max)
      expect(truncateText(text, max, { ellipsis: '...' }).length).toBeLessThanOrEqual(max)
    }
  })

  it('backs the cut up to the last whitespace with wordBoundary', () => {
    expect(truncateText('the quick brown fox', 13, { wordBoundary: true })).toBe('the quick…')
    // A cut already on a boundary stays.
    expect(truncateText('the quick brown fox', 11, { wordBoundary: true })).toBe('the quick…')
    // No whitespace to fall back to: the plain cut.
    expect(truncateText('abcdefghijkl', 6, { wordBoundary: true })).toBe('abcde…')
  })

  it('trims trailing whitespace before the ellipsis with trimEnd', () => {
    expect(truncateText('abc   defgh', 7, { trimEnd: true })).toBe('abc…')
    expect(truncateText('abc   defgh', 6, { trimEnd: true, ellipsis: '' })).toBe('abc')
  })

  it('handles a cap with no room for the ellipsis', () => {
    expect(truncateText('abcdef', 0)).toBe('')
    expect(truncateText('abcdef', 1)).toBe('…')
    expect(truncateText('abcdef', 2, { ellipsis: '...' })).toBe('')
    expect(truncateText('abcdef', 3, { ellipsis: '...' })).toBe('...')
    expect(truncateText('abcdef', -1)).toBe('')
    expect(truncateText('abcdef', Number.NaN)).toBe('')
    expect(truncateText('abcdef', Infinity)).toBe('abcdef')
  })
})
