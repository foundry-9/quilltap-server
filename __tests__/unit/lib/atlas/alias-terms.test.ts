/**
 * `addAliasTerms` (`lib/atlas/alias-terms`).
 */

import { addAliasTerms } from '@/lib/atlas/alias-terms'

describe('addAliasTerms', () => {
  it('splits commas, trims, and skips repeats and the name', () => {
    expect(addAliasTerms(['lander'], ' car , Lander,, convertible ,dinghy', 'Convertible')).toEqual(['lander', 'car', 'dinghy'])
  })
})
