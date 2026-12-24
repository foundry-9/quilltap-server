/**
 * The Plugins card's two rules: which offered version can be installed, and
 * the words for an install the server declined as a step backwards.
 */

import { ApiFetchError } from '@/lib/query/fetcher'
import { downgradeRefusalMessage, isInstallableUpgrade, type PluginUpgrade } from '@/lib/ui/plugins'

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
