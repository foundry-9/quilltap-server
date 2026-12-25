/** Naming a played character: the title only when two share a name. */

import { computeDuplicateNames, userCharacterName } from '@/lib/ui/user-character-names'

const characters = [
  { id: '1', name: 'Ottoline', title: 'the Elder' },
  { id: '2', name: 'Ottoline', title: null },
  { id: '3', name: 'Percival', title: 'Clerk' },
]
const dupes = computeDuplicateNames(characters)

describe('user character names', () => {
  it('finds the shared names', () => {
    expect([...dupes]).toEqual(['Ottoline'])
    expect(computeDuplicateNames([]).size).toBe(0)
  })

  it('adds the title only to tell two apart', () => {
    expect(userCharacterName(characters[0], dupes)).toBe('Ottoline (the Elder)')
    expect(userCharacterName(characters[1], dupes)).toBe('Ottoline')
    expect(userCharacterName(characters[2], dupes)).toBe('Percival')
  })

  it('names no one as nothing', () => {
    expect(userCharacterName(null, dupes)).toBe('')
    expect(userCharacterName(undefined, dupes)).toBe('')
  })
})
