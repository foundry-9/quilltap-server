/**
 * What a held roll could have come to: whether a number falls inside a span,
 * and the span in words.
 */

import { describeSpan, withinSpan } from '@/lib/pascal/intervention/spans'

describe('withinSpan', () => {
  it('includes both ends unless a span says otherwise', () => {
    const span = { min: 1, max: 20 }
    expect([0, 1, 20, 21].map((n) => withinSpan(n, span))).toEqual([false, true, true, false])
  })

  it('leaves out an exclusive end', () => {
    expect([1, 2].map((n) => withinSpan(n, { min: 1, max: 20, minExclusive: true }))).toEqual([false, true])
    expect([19, 20].map((n) => withinSpan(n, { min: 1, max: 20, maxExclusive: true }))).toEqual([true, false])
  })
})

describe('describeSpan', () => {
  it.each([
    [{ min: 5, max: 5 }, 'exactly 5'],
    [{ min: 1, max: 20 }, '1 to 20'],
    [{ min: 1, max: 21, maxExclusive: true }, '1 up to (not including) 21'],
    [{ min: -42, max: -2, minExclusive: true }, 'more than -42, up to -2'],
    [{ min: 0, max: 1, minExclusive: true, maxExclusive: true }, 'more than 0, up to (not including) 1'],
    [{ min: 1 / 3, max: 2 / 3 }, '0.3333 to 0.6667'],
  ])('%j reads "%s"', (span, words) => {
    expect(describeSpan(span)).toBe(words)
  })

  it('does not call a half-open span of one point exact', () => {
    expect(describeSpan({ min: 5, max: 5, maxExclusive: true })).toBe('5 up to (not including) 5')
    expect(describeSpan({ min: 5, max: 5, minExclusive: true })).toBe('more than 5, up to 5')
  })
})
