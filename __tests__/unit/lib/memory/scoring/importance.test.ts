/**
 * The value importance filters read, and the three bands it falls in.
 */

import { filterImportance, importanceBand } from '@/lib/memory/scoring/importance'

describe('filterImportance', () => {
  it('reads the reinforced importance, a zero included', () => {
    expect(filterImportance({ importance: 0.2, reinforcedImportance: 0.9 })).toBe(0.9)
    expect(filterImportance({ importance: 0.8, reinforcedImportance: 0 })).toBe(0)
  })

  it('falls back to the plain importance', () => {
    expect(filterImportance({ importance: 0.6 })).toBe(0.6)
    expect(filterImportance({ importance: 0.6, reinforcedImportance: null })).toBe(0.6)
  })
})

describe('importanceBand', () => {
  it.each([
    [1, 'high'],
    [0.7, 'high'],
    [0.69, 'medium'],
    [0.3, 'medium'],
    [0.29, 'low'],
    [0, 'low'],
  ])('puts %s in the %s band', (value, band) => {
    expect(importanceBand(value)).toBe(band)
  })
})
