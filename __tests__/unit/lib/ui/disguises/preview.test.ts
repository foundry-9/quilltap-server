/** A disguise's portrait address and its pronouns in words. */

import { disguisePortraitUrl, pronounsLabel } from '@/lib/ui/disguises/preview'

describe('disguise preview', () => {
  it('shows the thumbnail of the current portrait, if any', () => {
    expect(disguisePortraitUrl('f1')).toBe('/api/v1/files/f1?action=thumbnail')
    expect(disguisePortraitUrl(null)).toBeNull()
    expect(disguisePortraitUrl(undefined)).toBeNull()
  })

  it('writes pronouns as subject/object/possessive', () => {
    expect(pronounsLabel({ subject: 'they', object: 'them', possessive: 'their' })).toBe('they/them/their')
    expect(pronounsLabel(null)).toBeNull()
  })
})
