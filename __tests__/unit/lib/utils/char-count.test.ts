/**
 * The colour of a "N / M characters" hint: quiet, then warning past nine
 * tenths, then destructive past the limit.
 */

import { charCountClass } from '@/lib/utils/char-count'

describe('charCountClass', () => {
  it.each([
    [0, 'qt-text-secondary'],
    [450, 'qt-text-secondary'],
    [451, 'qt-text-warning'],
    [500, 'qt-text-warning'],
    [501, 'qt-text-destructive'],
  ])('%i of 500 is %s', (current, expected) => {
    expect(charCountClass(current, 500)).toBe(expected)
  })
})
