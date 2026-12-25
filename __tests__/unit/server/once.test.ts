/** `claimOncePerProcess` (server/once.ts): a once-per-process file evaluated twice throws. */

import { claimOncePerProcess, EvaluatedTwiceError } from '@/server/once'

describe('claimOncePerProcess', () => {
  it('lets the first claim through and throws on the second', () => {
    const name = `test/once-${Date.now()}.ts`
    expect(() => claimOncePerProcess(name)).not.toThrow()
    expect(() => claimOncePerProcess(name)).toThrow(EvaluatedTwiceError)
  })

  it('shares its claims with every copy of the module', () => {
    const name = `test/once-copies-${Date.now()}.ts`
    claimOncePerProcess(name)
    jest.isolateModules(() => {
      const copy = require('@/server/once') as typeof import('@/server/once')
      expect(() => copy.claimOncePerProcess(name)).toThrow(/evaluated a second time/)
    })
  })
})
