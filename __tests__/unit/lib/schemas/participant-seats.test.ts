/** `decidingSeatOf`: which seat speaks for a character that has more than one. */

import { decidingSeatOf } from '@/lib/schemas/participant-seats'

type Status = 'active' | 'silent' | 'absent' | 'removed'
const decides = (...statuses: Status[]) =>
  decidingSeatOf([{ characterId: 'other', status: 'active' as Status }, ...statuses.map((status) => ({ characterId: 'hesper', status }))], 'hesper')?.status

it.each<[string, Status[], Status | undefined]>([
  ['one that is present, before one that stepped away', ['removed', 'absent', 'active'], 'active'],
  ['a silent one, which is present', ['absent', 'silent', 'active'], 'silent'],
  ['one that stepped away, before a removed one', ['removed', 'absent'], 'absent'],
  ['a removed one when there is no other', ['removed', 'removed'], 'removed'],
  ['nobody when the character has no seat', [], undefined],
])('is %s', (_what, statuses, expected) => {
  expect(decides(...statuses)).toBe(expected)
})
