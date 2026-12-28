/**
 * `clientUuid()` — the one door for a random id in browser code — and its
 * fence. Browsers leave `crypto.randomUUID` undefined outside a secure
 * context, so a page served over plain HTTP from another device threw on every
 * bare call (#705).
 */

import { clientUuid } from '@/lib/utils/client-uuid'
import { defineFence } from '../../../helpers/fence'

const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

describe('clientUuid', () => {
  const original = globalThis.crypto.randomUUID

  afterEach(() => {
    Object.defineProperty(globalThis.crypto, 'randomUUID', {
      value: original,
      configurable: true,
      writable: true,
    })
  })

  it('uses crypto.randomUUID when the context provides it', () => {
    expect(clientUuid()).toMatch(V4)
  })

  it('builds a version 4 id from getRandomValues outside a secure context', () => {
    Object.defineProperty(globalThis.crypto, 'randomUUID', {
      value: undefined,
      configurable: true,
      writable: true,
    })
    const ids = new Set(Array.from({ length: 50 }, () => clientUuid()))
    expect(ids.size).toBe(50)
    for (const id of ids) expect(id).toMatch(V4)
  })
})

// Browser code: the Angular app, and what `lib/` keeps for it.
defineFence({
  name: 'crypto.randomUUID() in browser code',
  door: 'clientUuid() (lib/utils/client-uuid.ts)',
  roots: ['lib/ui', 'lib/workspace', 'web/src'],
  sees: ['web/src/app/app.ts'],
  find: /crypto\.randomUUID\(/,
  catches: ['const id = crypto.randomUUID()'],
  passes: ['const id = clientUuid()'],
})
