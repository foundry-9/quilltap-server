/**
 * The lorebook import dialog's words: what SillyTavern behaviour is left
 * behind, why an entry was skipped or a file unread, and where a book is filed.
 */

import { SKIP_WORDS, joinUnder, lorebookReadError, lossLines, plural } from '@/lib/atlas/lorebook-words'
import { LorebookFormatError } from '@/lib/sillytavern/lorebook'

const none = { secondaryKeys: 0, regexKeys: 0, droppedKeys: 0, renamed: 0 }

describe('lorebook words', () => {
  it('counts in the singular and the plural', () => {
    expect(plural(1, 'key')).toBe('1 key')
    expect(plural(0, 'key')).toBe('0 keys')
    expect(plural(2, 'entry', 'entries')).toBe('2 entries')
  })

  it('says nothing when nothing is lost', () => {
    expect(lossLines(none)).toEqual([])
  })

  it('accounts for each loss, one line apiece', () => {
    expect(lossLines({ ...none, secondaryKeys: 1 })).toEqual([
      '1 entry had secondary keys. Those conditions are set aside: the entry answers to its own keys alone.',
    ])
    expect(lossLines({ ...none, regexKeys: 1 })).toEqual(['1 regular-expression key cannot be an alias and is left behind.'])
    expect(lossLines({ ...none, droppedKeys: 1 })).toEqual([
      '1 key past the fifty-alias limit (or longer than 200 characters) is left behind.',
    ])
    expect(lossLines({ ...none, renamed: 1 })).toEqual([
      '1 entry shared a name with another in the book and was given a number, as "Name (2)".',
    ])
  })

  it('agrees in number for several', () => {
    const lines = lossLines({ secondaryKeys: 2, regexKeys: 3, droppedKeys: 4, renamed: 5 })
    expect(lines).toHaveLength(4)
    expect(lines[0]).toMatch(/^2 entries had secondary keys/)
    expect(lines[1]).toBe('3 regular-expression keys cannot be an alias and are left behind.')
    expect(lines[2]).toMatch(/^4 keys past .* are left behind\.$/)
    expect(lines[3]).toMatch(/^5 entries shared a name .* were given a number/)
  })

  it('says why an entry was skipped', () => {
    expect(SKIP_WORDS['no-name']).toBe('had neither a title nor a key to be called by')
    expect(SKIP_WORDS['no-content']).toBe('had no text')
    expect(SKIP_WORDS['name-taken']).toBe('is already in this atlas')
  })

  it('says why a chosen file could not be read', () => {
    expect(lorebookReadError(new LorebookFormatError('No entries in that book.'))).toBe('No entries in that book.')
    expect(lorebookReadError(new SyntaxError('Unexpected token'))).toBe(
      'That file is not JSON. A SillyTavern lorebook is a .json file.',
    )
    expect(lorebookReadError(new Error('disk gone'))).toBe('That file could not be read.')
  })

  it('files a book under the folder being browsed', () => {
    expect(joinUnder('Places', 'The Book')).toBe('Places/The Book')
    expect(joinUnder('', 'The Book')).toBe('The Book')
    expect(joinUnder('Places', '')).toBe('Places')
  })
})
