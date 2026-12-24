/**
 * What a listed file's row says: the Avatar Rolls note and the modified date.
 */

import { formatModified, rollNote } from '@/lib/library/document-item'
import type { LibraryEntry } from '@/lib/library/source'

const entry = (roll?: Partial<{ isPortrait: boolean; inAlbum: boolean; usedInChatCount: number }>) =>
  ({ roll: roll && { isPortrait: false, inAlbum: false, usedInChatCount: 0, ...roll } }) as unknown as LibraryEntry

describe('rollNote', () => {
  it('says nothing of an entry that is not a roll', () => {
    expect(rollNote(entry())).toBeNull()
  })

  it('says nothing of a roll with nothing to tell', () => {
    expect(rollNote(entry({}))).toBeNull()
  })

  it.each([
    [{ isPortrait: true }, 'Portrait'],
    [{ inAlbum: true }, 'In the album'],
    [{ usedInChatCount: 1 }, 'Shown in 1 chat'],
    [{ usedInChatCount: 3 }, 'Shown in 3 chats'],
    [{ isPortrait: true, inAlbum: true, usedInChatCount: 2 }, 'Portrait · In the album · Shown in 2 chats'],
  ])('words %j', (roll, note) => {
    expect(rollNote(entry(roll))).toBe(note)
  })
})

describe('formatModified', () => {
  it('gives the month, day and year, without the time', () => {
    const said = formatModified('2026-03-05T14:07:00.000Z')
    expect(said).toContain('Mar')
    expect(said).toMatch(/\b5\b/)
    expect(said).toContain('2026')
    expect(said).not.toContain(':')
  })
})
