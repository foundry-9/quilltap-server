/**
 * The inline character typeahead: what a query's menu lists, what the
 * menu-free commit resolves to, and how an entry reads as a menu row.
 */

import { EMOJI_PROFILE } from '@/lib/char-insert/profiles/emoji'
import { UNICODE_PROFILE } from '@/lib/char-insert/profiles/unicode'
import { buildIndex } from '@/lib/char-insert/search'
import { charMenuEntries, charMenuRow, resolveExactChar } from '@/lib/char-insert/typeahead'

const row = (c: string, n: string, s: string[], o: number) => ({ c, n, s, k: [], g: 'all', o })

const index = buildIndex({
  version: 1,
  groups: ['all'],
  entries: [
    row('φ', 'greek small letter phi', ['phi'], 1),
    row('Φ', 'greek capital letter phi', ['Phi'], 2),
    row('😄', 'smiling face', ['smile', 'grin'], 3),
    row('→', 'rightwards arrow', ['to'], 4),
    row('★', 'u2192 lookalike star', [], 5),
    row('☆', 'u2192 lookalike hollow star', [], 6),
    row('·', 'middle dot', [], 7),
  ],
})

const chars = (entries: Array<{ char: string }>) => entries.map((e) => e.char)

describe('charMenuRow', () => {
  it('shows the glyph, the name and the first alias as the profile spells it', () => {
    expect(charMenuRow(EMOJI_PROFILE, index.entries[2])).toEqual({
      key: '😄',
      glyph: '😄',
      label: 'smiling face',
      detail: ':smile:',
    })
    expect(charMenuRow(UNICODE_PROFILE, index.entries[0]).detail).toBe('\\phi')
  })

  it('has no detail for an entry with no alias', () => {
    expect(charMenuRow(EMOJI_PROFILE, index.entries[6]).detail).toBeUndefined()
  })
})

describe('resolveExactChar', () => {
  it('honours the case of an alias where the profile says case matters', () => {
    expect(resolveExactChar(UNICODE_PROFILE, index, 'phi')?.char).toBe('φ')
    expect(resolveExactChar(UNICODE_PROFILE, index, 'Phi')?.char).toBe('Φ')
  })

  it('ignores case where it does not', () => {
    expect(resolveExactChar(EMOJI_PROFILE, index, 'SMILE')?.char).toBe('😄')
  })

  it('resolves a code point only for a profile that takes them', () => {
    expect(resolveExactChar(UNICODE_PROFILE, index, 'u00e9')?.char).toBe('é')
    expect(resolveExactChar(EMOJI_PROFILE, index, 'u00e9')).toBeNull()
  })

  it('leaves a partial alias alone rather than guess', () => {
    expect(resolveExactChar(EMOJI_PROFILE, index, 'smi')).toBeNull()
    expect(resolveExactChar(UNICODE_PROFILE, index, 'smi')).toBeNull()
  })
})

describe('charMenuEntries', () => {
  it('lists the search results, up to the limit', () => {
    expect(chars(charMenuEntries(EMOJI_PROFILE, index, 'greek', 10))).toEqual(['φ', 'Φ'])
    expect(chars(charMenuEntries(EMOJI_PROFILE, index, 'greek', 1))).toEqual(['φ'])
  })

  it('puts the character a code point names first, within the limit', () => {
    expect(chars(charMenuEntries(UNICODE_PROFILE, index, 'u2192', 10))).toEqual(['→', '★', '☆'])
    expect(chars(charMenuEntries(UNICODE_PROFILE, index, 'u2192', 2))).toEqual(['→', '★'])
  })

  it('offers a character the dataset dropped, and lists it once when the search finds it too', () => {
    expect(chars(charMenuEntries(UNICODE_PROFILE, index, 'u00e9', 10))).toEqual(['é'])
    const own = buildIndex({ version: 1, groups: ['all'], entries: [row('→', 'u2192 arrow', [], 1)] })
    expect(chars(charMenuEntries(UNICODE_PROFILE, own, 'u2192', 10))).toEqual(['→'])
  })

  it('does not read a code point for a profile that takes none', () => {
    expect(chars(charMenuEntries(EMOJI_PROFILE, index, 'u2192', 10))).toEqual(['★', '☆'])
  })
})
