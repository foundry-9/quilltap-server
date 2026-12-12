/**
 * `foldName` and the identity folds on it (refactor 4.17 spec §5.7, Phase 9).
 */

import { describe, it, expect } from '@jest/globals'
import { foldName } from '@/lib/utils/fold-name'
import { foldItemName } from '@/lib/mount-index/item-rules'
import { normalizeAtlasAliases } from '@/lib/schemas/atlas.types'
import { normalizeDisguiseAliases } from '@/lib/schemas/disguise.types'
import { addAliasTerms } from '@/components/atlas/atlas-alias-input'
import { addOutfitRef } from '@/components/disguises/disguise-outfit-field'
import { disguiseNames } from '@/components/disguises/disguise-name-check'

/** "Café" spelled with a combining accent (NFD) rather than a precomposed é. */
const CAFE_NFD = 'Cafe\u0301'

describe('foldName', () => {
  it('trims and lower-cases', () => {
    expect(foldName('  Convertible ')).toBe('convertible')
    expect(foldName('THE LANTERN')).toBe('the lantern')
  })

  it('composes to NFC, so two spellings of one accent are one name', () => {
    expect(foldName(CAFE_NFD)).toBe(foldName('Café'))
    expect(foldName(CAFE_NFD)).toBe('café')
  })

  it('keeps accents: "Café" and "Cafe" are two names', () => {
    expect(foldName('Café')).not.toBe(foldName('Cafe'))
  })

  it('never uses the locale', () => {
    expect(foldName('ISTANBUL')).toBe('istanbul')
  })

  it('is foldItemName under its kernel name', () => {
    expect(foldItemName).toBe(foldName)
  })
})

describe('identity folds on foldName', () => {
  it('alias lists drop a repeat that differs only by case, spaces or composition', () => {
    expect(normalizeAtlasAliases('Café', ['CAFÉ', CAFE_NFD, ' the café ', 'The Café'])).toEqual(['the café'])
    expect(normalizeDisguiseAliases('Lamplighter', ['LAMPLIGHTER', 'Wick', 'wick '])).toEqual(['Wick'])
  })

  it('the alias field and the outfit field skip a repeat the same way', () => {
    expect(addAliasTerms(['Café'], `${CAFE_NFD}, Bistro`, 'Corner Shop')).toEqual(['Café', 'Bistro'])
    expect(addOutfitRef(['Café Apron'], 'cafe\u0301 apron')).toEqual(['Café Apron'])
  })

  it('the disguise name check folds names the way the server does', () => {
    expect(disguiseNames({ name: ' Lamplighter ', aliases: [CAFE_NFD] })).toEqual(new Set(['lamplighter', 'café']))
  })
})
