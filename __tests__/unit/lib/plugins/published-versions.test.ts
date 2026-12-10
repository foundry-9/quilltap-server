/**
 * `chooseInstallableVersion` (`lib/plugins/published-versions.ts`): which
 * published version is offered (#576, S1.P12).
 *
 * - Without a prerelease installed: stable versions up to the `latest` tag,
 *   and `latest` itself even when it is a prerelease (S1.P8).
 * - With a prerelease installed: every version above it as well, stable or
 *   prerelease.
 * - Prereleases order below their release, so the choice never depends on
 *   the order the packument lists the versions in.
 *
 * @jest-environment node
 */

import { stampPackageJson } from '@quilltap/plugin-sdk';
import { chooseInstallableVersion, type PublishedVersion } from '@/lib/plugins/published-versions';

const PKG = 'qtap-plugin-gearbox';
const GOOD = stampPackageJson({}).quilltap;

function listed(...versions: string[]): PublishedVersion[] {
  return versions.map((version) => ({ version, quilltap: GOOD }));
}

describe('chooseInstallableVersion', () => {
  it('chooses a prerelease latest over its release the same way in either packument order (#576)', () => {
    const forwards = chooseInstallableVersion(PKG, listed('2.0.0', '2.0.0-rc.1'), '2.0.0-rc.1');
    const backwards = chooseInstallableVersion(PKG, listed('2.0.0-rc.1', '2.0.0'), '2.0.0-rc.1');
    expect(forwards.version).toBe('2.0.0-rc.1');
    expect(backwards.version).toBe('2.0.0-rc.1');
  });

  it('chooses the release over its prerelease when latest is the release, in either order', () => {
    expect(chooseInstallableVersion(PKG, listed('2.0.0-rc.1', '2.0.0'), '2.0.0').version).toBe('2.0.0');
    expect(chooseInstallableVersion(PKG, listed('2.0.0', '2.0.0-rc.1'), '2.0.0').version).toBe('2.0.0');
  });

  it('offers a plugin installed at a prerelease its release (#576)', () => {
    const choice = chooseInstallableVersion(PKG, listed('1.1.0', '1.2.0-beta.1', '1.2.0'), '1.2.0', {
      installed: '1.2.0-beta.1',
      onlyNewer: true,
    });
    expect(choice.version).toBe('1.2.0');
  });

  it('offers a plugin installed at a prerelease the next prerelease, above the latest tag', () => {
    const choice = chooseInstallableVersion(PKG, listed('1.1.0', '1.2.0-beta.1', '1.2.0-beta.2'), '1.1.0', {
      installed: '1.2.0-beta.1',
      onlyNewer: true,
    });
    expect(choice.version).toBe('1.2.0-beta.2');
  });

  it('offers a plugin installed at a stable version no prerelease but latest', () => {
    const versions = listed('1.0.0', '1.1.0', '1.2.0-beta.1');
    expect(chooseInstallableVersion(PKG, versions, '1.1.0', { installed: '1.0.0', onlyNewer: true }).version).toBe('1.1.0');
    expect(chooseInstallableVersion(PKG, versions, '1.1.0', { installed: '1.1.0', onlyNewer: true }).version).toBeUndefined();
  });

  it('offers nothing below or equal to the installed version when only newer ones count', () => {
    const choice = chooseInstallableVersion(PKG, listed('1.2.0-beta.1', '1.2.0-beta.2'), '1.2.0-beta.2', {
      installed: '1.2.0-beta.2',
      onlyNewer: true,
    });
    expect(choice.version).toBeUndefined();
  });

  it('counts the installed version itself, even above the latest tag', () => {
    const choice = chooseInstallableVersion(PKG, listed('1.2.0', '1.3.0', '1.4.0'), '1.2.0', { installed: '1.3.0' });
    expect(choice.version).toBe('1.3.0');
  });

  it('without onlyNewer, chooses the newest installable version even below the installed one', () => {
    const choice = chooseInstallableVersion(PKG, listed('1.1.0', '1.2.0'), '1.2.0', { installed: '1.3.0' });
    expect(choice.version).toBe('1.2.0');
  });
});
