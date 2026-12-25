/** The names a profile may not take: every other profile's, trimmed and in any capitals. */

import { takenNamesFor } from '@/lib/ui/profiles/taken-names'

const profiles = [
  { id: '1', name: '  Night Owl ' },
  { id: '2', name: 'Day Lark' },
]

describe('takenNamesFor', () => {
  it('folds every name for a new profile', () => {
    expect(takenNamesFor(profiles, null)).toEqual(new Set(['night owl', 'day lark']))
    expect(takenNamesFor(profiles, undefined).size).toBe(2)
  })

  it('leaves the edited profile its own name', () => {
    expect(takenNamesFor(profiles, '1')).toEqual(new Set(['day lark']))
  })
})
