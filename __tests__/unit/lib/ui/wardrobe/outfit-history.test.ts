/** How many of a past outfit's items Wear again will leave off. */

import { staleCount, type OutfitHistoryEntry } from '@/lib/ui/wardrobe/outfit-history'

const item = (itemId: string, archived = false, missing = false) => ({ itemId, title: null, archived, missing })
const entry = (slots: object) => ({ slots }) as unknown as OutfitHistoryEntry

describe('staleCount', () => {
  it('counts archived and missing items', () => {
    expect(staleCount(entry({ top: [item('a', true), item('b')], bottom: [item('c', false, true)] }))).toBe(2)
    expect(staleCount(entry({ top: [item('b')] }))).toBe(0)
    expect(staleCount(entry({}))).toBe(0)
  })

  it('counts an item worn in two slots once', () => {
    expect(staleCount(entry({ top: [item('dress', true)], bottom: [item('dress', true)] }))).toBe(1)
  })
})
