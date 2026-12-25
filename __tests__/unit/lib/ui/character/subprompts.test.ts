/**
 * A character's subprompts from the client: the addresses, the words for a
 * refused request, and the id comparison key.
 */

import { ApiFetchError } from '@/lib/query/fetcher'
import { subpromptErrorMessage, subpromptIdKey, subpromptUrl, subpromptsUrl } from '@/lib/ui/character/subprompts'

describe('subprompt addresses', () => {
  it('addresses the collection and one subprompt, the id escaped', () => {
    expect(subpromptsUrl('char-1')).toBe('/api/v1/characters/char-1/subprompts')
    expect(subpromptUrl('char-1', 'Sea Manners/#2')).toBe('/api/v1/characters/char-1/subprompts/Sea%20Manners%2F%232')
  })

  it('compares ids without regard to case', () => {
    expect(subpromptIdKey('Sea-Manners.MD')).toBe('sea-manners.md')
  })
})

describe('subpromptErrorMessage', () => {
  it("reads the server's sentence from a refusal", () => {
    const refused = new ApiFetchError('Request failed: 409', 409, { error: 'That title is taken' })
    expect(subpromptErrorMessage(refused, 'fallback')).toBe('That title is taken')
  })

  it("keeps the error's own message when the body says nothing", () => {
    expect(subpromptErrorMessage(new ApiFetchError('Request failed: 500', 500, {}), 'fallback')).toBe('Request failed: 500')
    expect(subpromptErrorMessage(new Error('no wire'), 'fallback')).toBe('no wire')
  })

  it('falls back for an empty message or a non-error', () => {
    expect(subpromptErrorMessage(new Error(''), 'Could not save')).toBe('Could not save')
    expect(subpromptErrorMessage('oops', 'Could not save')).toBe('Could not save')
  })
})
