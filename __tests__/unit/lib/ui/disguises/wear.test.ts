/**
 * How a refused change of face reads to the operator.
 */

import { DISGUISE_RUN_IN_PROGRESS_MESSAGE, wearRefusalMessage } from '@/lib/ui/disguises/wear'
import { ApiFetchError } from '@/lib/query/fetcher'

const refusal = (info: unknown) => new ApiFetchError('Request failed', 409, info)
const FALLBACK = 'The change of face could not be made.'

describe('wearRefusalMessage', () => {
  it('names the name already in the room', () => {
    expect(wearRefusalMessage(refusal({ code: 'NAME_IN_ROOM', details: { name: 'Count Orlov' } }))).toBe(
      'Count Orlov already answers to someone in the room. The Host cannot have two of them about.',
    )
  })

  it.each([{ code: 'NAME_IN_ROOM' }, { code: 'NAME_IN_ROOM', details: { name: 7 } }])(
    'says "That name" when none is given: %j',
    (info) => {
      expect(wearRefusalMessage(refusal(info))).toMatch(/^That name already answers/)
    },
  )

  it('asks for a running room to be paused', () => {
    expect(wearRefusalMessage(refusal({ code: 'RUN_IN_PROGRESS', error: 'busy' }))).toBe(DISGUISE_RUN_IN_PROGRESS_MESSAGE)
    expect(DISGUISE_RUN_IN_PROGRESS_MESSAGE).toContain('Pause it')
  })

  it('otherwise gives the server’s sentence, the error’s, or its own', () => {
    expect(wearRefusalMessage(refusal({ code: 'OTHER', error: 'No such disguise' }))).toBe('No such disguise')
    expect(wearRefusalMessage(refusal(undefined))).toBe(FALLBACK)
    expect(wearRefusalMessage(refusal('<html>'))).toBe(FALLBACK)
    expect(wearRefusalMessage(new Error('The line is down'))).toBe('The line is down')
    expect(wearRefusalMessage('?')).toBe(FALLBACK)
  })
})
