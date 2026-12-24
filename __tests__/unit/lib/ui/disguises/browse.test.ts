/**
 * The Disguises browser's search (name, aliases, claimed identity), its title
 * order, and the words its folder picker says of a refused filing.
 */

import { DISGUISE_PICKER_WORDING, filterDisguises } from '@/lib/ui/disguises/browse'
import { DisguiseRequestError } from '@/lib/disguises/request'
import type { DisguiseWithOrigin } from '@/lib/schemas/disguise.types'

const disguise = (name: string, extra: Partial<DisguiseWithOrigin> = {}) =>
  ({ id: name, name, aliases: [], identity: null, ...extra }) as unknown as DisguiseWithOrigin

const ALL = [
  disguise('Sister Agnes'),
  disguise('The Count', { aliases: ['Orlov'] }),
  disguise('baker', { identity: 'A Flour merchant' }),
  disguise('Envoy', { aliases: undefined as never, identity: undefined as never }),
]
const names = (list: DisguiseWithOrigin[]) => list.map((d) => d.name)

describe('filterDisguises', () => {
  it('lists everything, by title, when the search is blank', () => {
    const sorted = ['baker', 'The Count', 'Envoy', 'Sister Agnes']
    expect(names(filterDisguises(ALL, ''))).toEqual(sorted)
    expect(names(filterDisguises(ALL, '  '))).toEqual(sorted)
  })

  it('finds by name, alias and identity, whatever the case and padding', () => {
    expect(names(filterDisguises(ALL, '  AGNES '))).toEqual(['Sister Agnes'])
    expect(names(filterDisguises(ALL, 'orlov'))).toEqual(['The Count'])
    expect(names(filterDisguises(ALL, 'flour'))).toEqual(['baker'])
    expect(filterDisguises(ALL, 'admiral')).toEqual([])
  })
})

describe('DISGUISE_PICKER_WORDING', () => {
  it('words a taken name in the shelf’s own terms', () => {
    const taken = new DisguiseRequestError('taken', 409, 'NAME_TAKEN', { name: 'Envoy' })
    expect(DISGUISE_PICKER_WORDING.describeError(taken, 'fallback')).toContain('already hangs on this shelf')
  })
})
