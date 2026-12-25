/**
 * `arrivalClashes`, `arrivesAsBadge` (`lib/ui/disguises/arrives-as`).
 */

import { arrivalClashes, arrivesAsBadge } from '@/lib/ui/disguises/arrives-as'

describe('arrivesAsBadge', () => {
  it('names how the seat arrives', () => {
    expect(arrivesAsBadge('none', null, null)).toBe('As themself')
    expect(arrivesAsBadge('chosen', 'Count Orlov', null)).toBe('As Count Orlov')
    expect(arrivesAsBadge('previous_chat', null, 'Miss Fenwick')).toBe('As before: Miss Fenwick')
  })
})

describe('arrivalClashes (#438)', () => {
  const ada = { id: 'c-ada', name: 'Ada' }
  const bob = { id: 'c-bob', name: 'Bob' }
  const stranger = { id: 'd-1', name: 'The Stranger', aliases: [] }

  it('flags the second row to choose a disguise another row already chose', () => {
    const clashes = arrivalClashes([{ character: ada, chosen: stranger }, { character: bob, chosen: stranger }])
    expect(clashes.has('c-ada')).toBe(false)
    expect(clashes.get('c-bob')).toMatch(/already chosen for Ada/)
  })

  it('flags a disguise answering to another arrival\'s name, aliases included', () => {
    const clashes = arrivalClashes([
      { character: ada, chosen: { id: 'd-2', name: 'Mr. Smith', aliases: ['bob'] } },
      { character: bob, chosen: null },
    ])
    expect(clashes.get('c-ada')).toMatch(/"Bob" already belongs/)
  })

  it('lets distinct disguises with distinct names through', () => {
    expect(arrivalClashes([{ character: ada, chosen: stranger }, { character: bob, chosen: { id: 'd-3', name: 'The Duke', aliases: [] } }]).size).toBe(0)
  })
})
