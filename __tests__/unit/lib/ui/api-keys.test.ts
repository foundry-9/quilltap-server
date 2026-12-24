/**
 * The API key dialogs' rules: which providers may hold a key, the passphrase
 * rule of an export, and the import dialog's title at each step.
 */

import {
  exportPassphraseError,
  exportPassphraseIsValid,
  importStepTitle,
  toKeyProviderOptions,
  type ImportStep,
} from '@/lib/ui/api-keys'

describe('toKeyProviderOptions', () => {
  it('offers every provider that may hold a key, by display name', () => {
    expect(
      toKeyProviderOptions([
        { name: 'ZED', displayName: 'Zed', configRequirements: { requiresApiKey: true } },
        { name: 'LOCAL', displayName: 'Local', configRequirements: { requiresApiKey: false } },
        { name: 'COMPAT', displayName: 'Compatible', configRequirements: { requiresApiKey: false, acceptsApiKey: true } },
        { name: 'MAYBE', displayName: 'Maybe' },
      ]),
    ).toEqual([
      { value: 'COMPAT', label: 'Compatible' },
      { value: 'MAYBE', label: 'Maybe' },
      { value: 'ZED', label: 'Zed' },
    ])
  })
})

describe('the export passphrase', () => {
  const state = (passphrase: string, passphraseConfirm = '') => ({ passphrase, passphraseConfirm })

  it('says nothing before anything is typed', () => {
    expect(exportPassphraseError(state('', 'x'))).toBeNull()
  })

  it('must be eight characters', () => {
    expect(exportPassphraseError(state('1234567', '1234567'))).toBe('Passphrase must be at least 8 characters')
    expect(exportPassphraseIsValid(state('1234567', '1234567'))).toBe(false)
    expect(exportPassphraseError(state('12345678', '12345678'))).toBeNull()
    expect(exportPassphraseIsValid(state('12345678', '12345678'))).toBe(true)
  })

  it('must be typed the same twice, with no complaint until the second is begun', () => {
    expect(exportPassphraseError(state('12345678'))).toBeNull()
    expect(exportPassphraseIsValid(state('12345678'))).toBe(false)
    expect(exportPassphraseError(state('12345678', '1234'))).toBe('Passphrases do not match')
    expect(exportPassphraseIsValid(state('12345678', '12345679'))).toBe(false)
  })
})

describe('importStepTitle', () => {
  it.each([
    ['file', 'Import API Keys'],
    ['passphrase', 'Enter Passphrase'],
    ['preview', 'Review Keys'],
    ['options', 'Import Options'],
    ['importing', 'Importing...'],
    ['complete', 'Import Complete'],
    ['error', 'Import Failed'],
    ['unheard-of', 'Import API Keys'],
  ])('titles the %s step', (step, title) => {
    expect(importStepTitle(step as ImportStep)).toBe(title)
  })
})
