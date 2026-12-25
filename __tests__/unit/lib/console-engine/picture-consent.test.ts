/** What a refused Send's details must hold, and the route the composer echoes back. */

import { expectedFromRoute, isPictureRefusal } from '@/lib/console-engine/picture-consent'

const route = { kind: 'none' as const }

describe('isPictureRefusal', () => {
  it.each(['route-changed', 'not-described'])('accepts a %s refusal', (reason) => {
    expect(isPictureRefusal({ reason, route, tried: [] })).toBe(true)
  })

  it.each<[string, unknown]>([
    ['nothing', null],
    ['nothing at all', undefined],
    ['a string', 'route-changed'],
    ['another reason', { reason: 'too-large', route, tried: [] }],
    ['no route', { reason: 'route-changed', tried: [] }],
    ['a route that is no object', { reason: 'route-changed', route: 'sees', tried: [] }],
    ['no list of tried describers', { reason: 'not-described', route }],
  ])('refuses %s', (_name, value) => {
    expect(isPictureRefusal(value)).toBe(false)
  })
})

describe('expectedFromRoute', () => {
  it('echoes the describer by profile id alone', () => {
    expect(
      expectedFromRoute({
        kind: 'described',
        describer: { profileId: 'prof-9', name: 'Lamp (Acme)', sameProviderAsConversation: false },
      }),
    ).toEqual({ kind: 'described', profileId: 'prof-9' })
  })

  it.each(['sees', 'none'] as const)('echoes %s as it is', (kind) => {
    expect(expectedFromRoute({ kind })).toEqual({ kind })
  })
})
