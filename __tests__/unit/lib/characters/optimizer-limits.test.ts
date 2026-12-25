/**
 * Which of the optimizer's suggestions have a length cap: only the physical
 * description's image prompts.
 */

import { suggestionTextLimit } from '@/lib/characters/optimizer-limits'

describe('suggestionTextLimit', () => {
  it.each([
    ['headAndShouldersPrompt', 500],
    ['shortPrompt', 350],
    ['mediumPrompt', 500],
    ['longPrompt', 750],
    ['completePrompt', 1000],
  ])('caps the %s image prompt at %i', (subId, limit) => {
    expect(suggestionTextLimit({ field: 'physicalDescription', subId })).toBe(limit)
  })

  it.each([
    ['the full description', { field: 'physicalDescription', subId: 'fullDescription' }],
    ['a physical suggestion naming no part', { field: 'physicalDescription' }],
    ['another field borrowing a prompt name', { field: 'personality', subId: 'shortPrompt' }],
    ['a name every object inherits', { field: 'physicalDescription', subId: 'toString' }],
  ])('sets no cap on %s', (_what, suggestion) => {
    expect(suggestionTextLimit(suggestion)).toBeNull()
  })
})
