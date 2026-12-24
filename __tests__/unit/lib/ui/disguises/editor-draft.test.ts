/**
 * `parseDisguiseAge`, `cleanDisguisePronouns`
 * (`lib/ui/disguises/editor-draft`).
 */

import { parseDisguiseAge, cleanDisguisePronouns } from '@/lib/ui/disguises/editor-draft'

describe('pure helpers', () => {
  it('reads an age as a whole number, nothing, or no age at all', () => {
    expect(parseDisguiseAge('')).toBeNull()
    expect(parseDisguiseAge(' 54 ')).toBe(54)
    expect(parseDisguiseAge('fifty')).toBeUndefined()
    expect(parseDisguiseAge('4.5')).toBeUndefined()
  })

  it('cleans pronouns: none, whole, or refused when a part is missing', () => {
    expect(cleanDisguisePronouns(null)).toBeNull()
    expect(cleanDisguisePronouns({ subject: '', object: ' ', possessive: '' })).toBeNull()
    expect(cleanDisguisePronouns({ subject: 'xe ', object: 'xem', possessive: 'xyr' })).toEqual({
      subject: 'xe',
      object: 'xem',
      possessive: 'xyr',
    })
    expect(cleanDisguisePronouns({ subject: 'xe', object: '', possessive: 'xyr' })).toBeUndefined()
  })
})
