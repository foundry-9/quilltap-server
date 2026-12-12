/**
 * `parseJsonOr` — stored JSON with a fallback (refactor 4.17 spec §5.6).
 */

import { parseJsonOr } from '@/lib/utils/safe-json'

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((v) => typeof v === 'string')

describe('parseJsonOr', () => {
  it('parses valid JSON', () => {
    expect(parseJsonOr('{"a":1,"b":[true,null]}', {})).toEqual({ a: 1, b: [true, null] })
    expect(parseJsonOr('[1,2]', [])).toEqual([1, 2])
    expect(parseJsonOr('"text"', '')).toBe('text')
  })

  it('returns the fallback for null, undefined and the empty string', () => {
    expect(parseJsonOr(null, 'fb')).toBe('fb')
    expect(parseJsonOr(undefined, 'fb')).toBe('fb')
    expect(parseJsonOr('', 'fb')).toBe('fb')
  })

  it('returns the fallback for unparseable input', () => {
    const fallback = { empty: true }
    expect(parseJsonOr('{"a":', fallback)).toBe(fallback)
    expect(parseJsonOr('not json', fallback)).toBe(fallback)
    expect(parseJsonOr('   ', fallback)).toBe(fallback)
  })

  it('keeps a parsed null when the fallback is null (the column reader relies on it)', () => {
    expect(parseJsonOr('null', null)).toBeNull()
    expect(parseJsonOr<unknown>('null', 'fb')).toBeNull()
  })

  it('returns the fallback when the guard rejects the value', () => {
    expect(parseJsonOr('["a","b"]', [], isStringArray)).toEqual(['a', 'b'])
    expect(parseJsonOr('["a",2]', ['x'], isStringArray)).toEqual(['x'])
    expect(parseJsonOr('{"a":1}', [], isStringArray)).toEqual([])
  })

  it('does not run the guard on the fallback', () => {
    let calls = 0
    const guard = (value: unknown): value is string[] => {
      calls++
      return isStringArray(value)
    }
    parseJsonOr<string[]>(null, [], guard)
    parseJsonOr<string[]>('{bad', [], guard)
    expect(calls).toBe(0)
  })
})
