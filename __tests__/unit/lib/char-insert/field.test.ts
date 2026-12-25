/**
 * The emoji field's reading of a plain input, and what a committed value
 * becomes: a whole open shortcode with an exact match is converted, anything
 * else is left as typed.
 */

import { convertWholeShortcode, textBeforeCaret } from '@/lib/char-insert/field'
import { buildIndex } from '@/lib/char-insert/search'

const input = (value: string, selectionStart: number | null, selectionEnd: number | null = selectionStart) =>
  ({ value, selectionStart, selectionEnd }) as HTMLInputElement

const index = buildIndex({
  version: 2,
  groups: ['smileys-emotion'],
  entries: [{ c: '\u{1F604}', n: 'grinning face', s: ['smile'], k: [], g: 'smileys-emotion', o: 1 }],
})

describe('textBeforeCaret', () => {
  it('gives the text up to a resting caret', () => {
    expect(textBeforeCaret(input('a :smi tail', 6))).toBe('a :smi')
    expect(textBeforeCaret(input('abc', 0))).toBe('')
  })

  it('gives nothing while the caret is a range', () => {
    expect(textBeforeCaret(input('abc', 0, 2))).toBeNull()
  })

  it('gives nothing for an input with no caret', () => {
    expect(textBeforeCaret(input('abc', null))).toBeNull()
  })
})

describe('convertWholeShortcode', () => {
  it('converts an open shortcode that matches exactly, in any case', () => {
    expect(convertWholeShortcode(index, ':smile')).toBe('\u{1F604}')
    expect(convertWholeShortcode(index, ':SMILE')).toBe('\u{1F604}')
  })

  it.each([
    ['an unknown shortcode', ':smil'],
    ['a closed shortcode', ':smile:'],
    ['a shortcode after other text', 'hi :smile'],
    ['a shortcode with text after it', ':smile ok'],
    ['plain text', 'smile'],
  ])('leaves %s as typed', (_what, value) => {
    expect(convertWholeShortcode(index, value)).toBe(value)
  })

  it('leaves the value as typed without an index', () => {
    expect(convertWholeShortcode(null, ':smile')).toBe(':smile')
  })
})
