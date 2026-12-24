/** The first-run passphrase rule: optional, else confirmed and at least eight characters. */

import { passphraseError } from '@/lib/ui/first-run/passphrase'

describe('passphraseError', () => {
  it.each<[string, string, string | null]>([
    ['', '', null],
    ['', 'stray', null],
    ['longenough', 'longenough', null],
    ['12345678', '12345678', null],
    ['1234567', '1234567', 'Passphrase must be at least 8 characters'],
    ['longenough', 'longenougj', 'Passphrases do not match'],
    ['short', '', 'Passphrases do not match'],
  ])('judges %j confirmed by %j', (a, b, said) => {
    expect(passphraseError(a, b)).toBe(said)
  })
})
