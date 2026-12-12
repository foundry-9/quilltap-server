/**
 * The old `/personas` address lands on the Characters page with no parameter:
 * the Characters page reads no `filter`, so the old `?filter=user-controlled`
 * promised a filter nothing applied (#617).
 */

jest.mock('next/navigation', () => ({
  redirect: jest.fn(() => {
    // Next's redirect throws NEXT_REDIRECT; callers rely on it never returning.
    throw new Error('NEXT_REDIRECT')
  }),
}))

import PersonasPage from '@/app/personas/page'
import { redirect } from 'next/navigation'

const mockRedirect = redirect as unknown as jest.Mock

describe('the /personas redirect', () => {
  it('goes to /aurora and carries no dead filter parameter', () => {
    expect(() => PersonasPage()).toThrow('NEXT_REDIRECT')
    expect(mockRedirect).toHaveBeenCalledWith('/aurora')
  })
})
