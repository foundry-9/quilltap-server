/**
 * Text escaped so that a regular expression matches it literally.
 */

import { escapeRegex } from '@/lib/utils/regex'

describe('escapeRegex', () => {
  it.each(['.', '*', '+', '?', '^', '$', '{', '}', '(', ')', '|', '[', ']', '\\'])('makes %s literal', (ch) => {
    const text = `a${ch}b`
    expect(new RegExp(`^${escapeRegex(text)}$`).test(text)).toBe(true)
    expect(escapeRegex(ch)).toBe(`\\${ch}`)
  })

  it('escapes every occurrence and leaves ordinary text alone', () => {
    expect(escapeRegex('a.b.c')).toBe('a\\.b\\.c')
    expect(escapeRegex('Dr Vale-2')).toBe('Dr Vale-2')
  })
})
