/**
 * The star rule the Wardrobe and the Inventory share: starred items first,
 * the list's own order kept otherwise.
 */

import { compareStarredFirst, starredFirst } from '@/lib/mount-index/item-rules'

describe('compareStarredFirst', () => {
  it('puts a starred item before one that is not, and calls two alike equal', () => {
    expect(compareStarredFirst({ starred: true }, {})).toBeLessThan(0)
    expect(compareStarredFirst({}, { starred: true })).toBeGreaterThan(0)
    expect(compareStarredFirst({ starred: true }, { starred: true })).toBe(0)
    expect(compareStarredFirst({}, { starred: false })).toBe(0)
    expect(compareStarredFirst({ starred: null }, {})).toBe(0)
  })
})

describe('starredFirst', () => {
  const items = [
    { id: 'a' },
    { id: 'b', starred: true },
    { id: 'c', starred: false },
    { id: 'd', starred: true },
    { id: 'e' },
  ]

  it('moves starred items to the front and keeps the order within each group', () => {
    expect(starredFirst(items).map((item) => item.id)).toEqual(['b', 'd', 'a', 'c', 'e'])
  })

  it('never mutates its input, and takes an empty list', () => {
    const before = items.map((item) => item.id)
    starredFirst(items)
    expect(items.map((item) => item.id)).toEqual(before)
    expect(starredFirst([])).toEqual([])
  })
})
