/**
 * `inventoryAbbreviation` (`lib/inventory/display`).
 */

import { inventoryAbbreviation } from '@/lib/inventory/display'

const realFetch = global.fetch

afterAll(() => { global.fetch = realFetch })

describe('inventoryAbbreviation', () => {
  it('takes initials of two words, or two letters of one', () => {
    expect(inventoryAbbreviation('Pocket Watch')).toBe('PW')
    expect(inventoryAbbreviation('lantern')).toBe('LA')
    expect(inventoryAbbreviation('  — ')).toBe('?')
  })
})
