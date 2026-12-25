/**
 * `userSeatOf` (`lib/schemas/chat.types`).
 */

import { userSeatOf } from '@/lib/schemas/chat.types'

type Seat = {
  id: string
  type: 'CHARACTER'
  controlledBy: 'llm' | 'user'
  status: 'active' | 'silent' | 'absent' | 'removed'
  character: { id: string; name: string }
}

const seat = (id: string, name: string, controlledBy: 'llm' | 'user', status: Seat['status'] = 'active'): Seat => ({
  id,
  type: 'CHARACTER',
  controlledBy,
  status,
  character: { id: `c-${id}`, name },
})

describe('userSeatOf (#632)', () => {
  it('takes the first present owned seat, then a present impersonated one', () => {
    expect(userSeatOf([seat('u', 'Pip', 'user'), seat('a', 'Mirabel', 'llm')], ['a'])?.id).toBe('u')
    expect(userSeatOf([seat('u', 'Pip', 'user', 'removed'), seat('a', 'Mirabel', 'llm')], ['a'])?.id).toBe('a')
    expect(userSeatOf([seat('u', 'Pip', 'user', 'absent'), seat('a', 'Mirabel', 'llm', 'removed')], ['a'])).toBeUndefined()
    expect(userSeatOf([seat('u', 'Pip', 'user', 'silent')])?.id).toBe('u')
  })
})
