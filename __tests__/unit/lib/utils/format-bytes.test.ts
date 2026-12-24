/**
 * Byte counts as people read them.
 */

import { formatBytes } from '@/lib/utils/format-bytes'

describe('formatBytes', () => {
  it.each([
    [0, '0 B'],
    [1, '1 B'],
    [1023, '1023 B'],
    [1024, '1.0 KB'],
    [1536, '1.5 KB'],
    [5 * 1024 ** 2, '5.0 MB'],
    [3 * 1024 ** 3, '3.0 GB'],
    [2 * 1024 ** 4, '2.0 TB'],
    [2048 * 1024 ** 4, '2048.0 TB'],
    [-2048, '-2.0 KB'],
  ])('formats %p', (bytes, words) => {
    expect(formatBytes(bytes)).toBe(words)
  })

  it('says nothing for what is not a number', () => {
    expect(formatBytes(Number.NaN)).toBe('')
    expect(formatBytes(Number.POSITIVE_INFINITY)).toBe('')
  })
})
