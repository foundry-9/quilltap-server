/**
 * @jest-environment jsdom
 *
 * `jsonEqual` (`lib/query/draft`).
 */

import { jsonEqual } from '@/lib/query/draft'

describe('useDraft', () => {

  it('jsonEqual ignores undefined keys', () => {
    expect(jsonEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true)
    expect(jsonEqual([1, { x: 'y' }], [1, { x: 'y' }])).toBe(true)
    expect(jsonEqual({ a: 1 }, { a: 2 })).toBe(false)
  })
})
