/**
 * `idFromName` (`lib/progressions/editor-form`).
 */

import { idFromName } from '@/lib/progressions/editor-form'

describe('idFromName', () => {
  it('coerces a display name into a legal identifier', () => {
    expect(idFromName('Cannon recharge')).toBe('cannon-recharge')
    expect(idFromName('  Pregnancy!  ')).toBe('pregnancy')
  })

  it('guarantees a leading letter, which the pattern demands', () => {
    expect(idFromName('9 lives')).toBe('p-9-lives')
    expect(idFromName('!!!')).toBe('progression')
    expect(idFromName('')).toBe('progression')
  })

  it('stays within the 64-character ceiling', () => {
    expect(idFromName('x'.repeat(200)).length).toBeLessThanOrEqual(64)
  })
})
