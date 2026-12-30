/**
 * The Plugins card's rules: which offered version can be installed, the words
 * for an install the server declined as a step backwards, and where a settings
 * field that holds a secret stands in the form.
 */

import { STORED_SECRET_PLACEHOLDER } from '@/lib/plugins/stored-secret'
import { ApiFetchError } from '@/lib/query/fetcher'
import {
  downgradeRefusalMessage,
  isInstallableUpgrade,
  isSecretField,
  partitionPluginLoadFailures,
  replacementStart,
  secretFieldState,
  type ConfigField,
  type PluginLoadFailure,
  type PluginUpgrade,
} from '@/lib/ui/plugins'

describe('isInstallableUpgrade', () => {
  const upgrade: PluginUpgrade = {
    packageName: 'qtap-plugin-gearbox',
    currentVersion: '1.0.0',
    latestVersion: '1.1.0',
    isNonBreaking: true,
    pluginTitle: 'Gearbox',
    npmUrl: '',
  }

  it('offers a version this Quilltap can load, a newer unloadable one beside it or not', () => {
    expect(isInstallableUpgrade(upgrade)).toBe(true)
    expect(
      isInstallableUpgrade({ ...upgrade, newerNeedsQuilltap: { version: '2.0.0', needsQuilltapVersion: '9' } }),
    ).toBe(true)
  })

  it('does not offer one that needs a newer Quilltap or an older contract', () => {
    expect(isInstallableUpgrade({ ...upgrade, needsQuilltapVersion: '>=99.0.0' })).toBe(false)
    expect(isInstallableUpgrade({ ...upgrade, builtForOlderContract: 'built for contract 1' })).toBe(false)
  })
})

describe('downgradeRefusalMessage', () => {
  const details = { code: 'WOULD_DOWNGRADE', installedVersion: '1.3.0', newestVersion: '1.2.0' }
  const refusal = (status: number, info: unknown) => new ApiFetchError('refused', status, info)

  it('says which edition is on the shelf and which was declined', () => {
    expect(downgradeRefusalMessage(refusal(409, { details }), 'qtap-plugin-gearbox')).toBe(
      'qtap-plugin-gearbox 1.3.0 already graces the shelf, a newer edition than 1.2.0, ' +
        'the finest this establishment can run. The House declines to step backwards unbidden, and not a cog was disturbed.',
    )
  })

  it.each([
    ['another status', refusal(400, { details })],
    ['another code', refusal(409, { details: { code: 'BUSY' } })],
    ['no details', refusal(409, {})],
    ['no body', refusal(409, undefined)],
    ['another error', Object.assign(new Error('x'), { status: 409, info: { details } })],
  ])('is null for %s', (_label, error) => {
    expect(downgradeRefusalMessage(error, 'qtap-plugin-gearbox')).toBeNull()
  })
})

describe('a settings field that holds a secret', () => {
  const field = (over: Partial<ConfigField>): ConfigField => ({ key: 'k', label: 'K', type: 'text', ...over })

  it('is one the manifest marks secret, or types as a password', () => {
    expect(isSecretField(field({ secret: true }))).toBe(true)
    expect(isSecretField(field({ type: 'password' }))).toBe(true)
    expect(isSecretField(field({ type: 'textarea' }))).toBe(false)
    expect(isSecretField(field({ secret: false }))).toBe(false)
  })

  it('is stored while the form still holds the placeholder the server answered', () => {
    expect(secretFieldState(STORED_SECRET_PLACEHOLDER, STORED_SECRET_PLACEHOLDER)).toBe('stored')
  })

  it('is being replaced once the form holds anything else, a blank included', () => {
    expect(secretFieldState('tench', STORED_SECRET_PLACEHOLDER)).toBe('replacing')
    expect(secretFieldState('', STORED_SECRET_PLACEHOLDER)).toBe('replacing')
    expect(secretFieldState(undefined, STORED_SECRET_PLACEHOLDER)).toBe('replacing')
  })

  it('is open when the server answered no placeholder: nothing of the operator\'s is stored', () => {
    expect(secretFieldState('[]', '[]')).toBe('open')
    expect(secretFieldState('typed', undefined)).toBe('open')
    expect(secretFieldState(undefined, undefined)).toBe('open')
  })

  it.each([
    ['a text box starts blank', field({ type: 'password' }), ''],
    ['a text box starts at a text default', field({ type: 'textarea', default: '[]' }), '[]'],
    ['a text box ignores a default it cannot hold', field({ type: 'text', default: 7 }), ''],
    ['a number starts at its default', field({ type: 'number', default: 30 }), 30],
    ['a number with no default starts unset', field({ type: 'number' }), undefined],
    ['a choice starts at its default', field({ type: 'select', default: 'b' }), 'b'],
    ['a tick starts at its default', field({ type: 'boolean', default: true }), true],
    ['a tick with no default starts clear', field({ type: 'boolean' }), false],
  ])('a replacement: %s', (_label, given, start) => {
    expect(replacementStart(given)).toBe(start)
  })
})

describe('partitionPluginLoadFailures (#1465)', () => {
  it('attaches failures matching a loaded plugin by name or packageName and leaves unloaded ones separate', () => {
    const plugins = [
      { name: 'qtap-plugin-moss' },
      { name: '@acme/qtap-plugin-fern' },
    ]
    const mossFailure: PluginLoadFailure = {
      name: 'qtap-plugin-moss',
      error: 'Could not read manifest.json: EACCES',
      source: 'npm',
      packageName: 'qtap-plugin-moss',
    }
    const fernFailure: PluginLoadFailure = {
      name: '@acme--qtap-plugin-fern',
      error: 'Could not read folder: EACCES',
      source: 'npm',
      packageName: '@acme/qtap-plugin-fern',
    }
    const ghostFailure: PluginLoadFailure = {
      name: 'qtap-plugin-ghost',
      error: 'Built for an older contract',
      source: 'npm',
      packageName: 'qtap-plugin-ghost',
    }

    const result = partitionPluginLoadFailures(plugins, [mossFailure, fernFailure, ghostFailure])

    expect(result.byPlugin.get('qtap-plugin-moss')).toEqual([mossFailure])
    expect(result.byPlugin.get('@acme/qtap-plugin-fern')).toEqual([fernFailure])
    expect(result.unloaded).toEqual([ghostFailure])
  })
})
