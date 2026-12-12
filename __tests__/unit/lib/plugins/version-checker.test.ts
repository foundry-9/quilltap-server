/**
 * Unit tests for plugin version checker. Each published version is judged by
 * the contract stamp its `package.json` carries in the packument (S1.P8).
 */

import {
  isNonBreakingUpdate,
  checkForUpdates,
  runUpdateCheck,
  checkForUpdatesWithMetadata,
  summarizeUpdateCheck,
  judgeUpdate,
  isInstallableUpdate,
} from '@/lib/plugins/version-checker';

jest.mock('@/lib/plugins/installer', () => ({
  getInstalledPlugins: jest.fn(),
  installPlugin: jest.fn(),
}));

jest.mock('@/lib/plugins/registry-client', () => ({
  getLatestVersion: jest.fn(),
  getPublishedVersions: jest.fn(),
  installPackageFromRegistry: jest.fn(),
}));

import { SDK_VERSION, stampPackageJson } from '@quilltap/plugin-sdk';
import { getInstalledPlugins, installPlugin } from '@/lib/plugins/installer';
import { getPublishedVersions, installPackageFromRegistry } from '@/lib/plugins/registry-client';

/** The `package.json` stamp a contract-1 build publishes. */
const GOOD = stampPackageJson({}).quilltap;
/** Built against a newer SDK than this Quilltap lends. */
const SDK_NEWER = { contract: 1, sdkVersion: '1.999.0' };
/** Built for a newer plugin contract. */
const CONTRACT_NEWER = { contract: 2, sdkVersion: '2.0.0' };
/** No stamp in `package.json`: built for contract 0, or stamped only in `manifest.json`. */
const UNSTAMPED = undefined;

/** What the check says of a version whose `package.json` carries no stamp (#577). */
const NO_PACKAGE_STAMP =
  'qtap-plugin-x has no Quilltap contract stamp in its package.json, so this Quilltap cannot tell which plugin contract it was built for. ' +
  'Its author must publish a build stamped by @quilltap/plugin-sdk (contract 1), which stamps package.json as well as manifest.json.';

/** A packument listing these versions with their stamps, under a `latest` tag. */
function packument(latest: string, versions: Record<string, unknown>) {
  return { latest, versions: Object.entries(versions).map(([version, quilltap]) => ({ version, quilltap })) };
}

describe('Plugin Version Checker', () => {
  describe('isNonBreakingUpdate', () => {
    describe('patch version updates', () => {
      it('should return true for patch version increase', () => {
        expect(isNonBreakingUpdate('1.0.0', '1.0.1')).toBe(true);
        expect(isNonBreakingUpdate('1.0.0', '1.0.5')).toBe(true);
        expect(isNonBreakingUpdate('2.3.4', '2.3.99')).toBe(true);
      });

      it('should return true for patch version with same major/minor', () => {
        expect(isNonBreakingUpdate('0.1.0', '0.1.1')).toBe(true);
        expect(isNonBreakingUpdate('10.20.30', '10.20.31')).toBe(true);
      });
    });

    describe('minor version updates', () => {
      it('should return true for minor version increase', () => {
        expect(isNonBreakingUpdate('1.0.0', '1.1.0')).toBe(true);
        expect(isNonBreakingUpdate('1.0.0', '1.5.0')).toBe(true);
        expect(isNonBreakingUpdate('2.3.4', '2.10.0')).toBe(true);
      });

      it('should return true for minor+patch version increase', () => {
        expect(isNonBreakingUpdate('1.0.0', '1.1.1')).toBe(true);
        expect(isNonBreakingUpdate('1.2.3', '1.5.10')).toBe(true);
      });
    });

    describe('major version updates (breaking)', () => {
      it('should return false for major version increase', () => {
        expect(isNonBreakingUpdate('1.0.0', '2.0.0')).toBe(false);
        expect(isNonBreakingUpdate('1.5.3', '2.0.0')).toBe(false);
        expect(isNonBreakingUpdate('0.9.9', '1.0.0')).toBe(false);
      });

      it('should return false for major+minor version increase', () => {
        expect(isNonBreakingUpdate('1.0.0', '2.1.0')).toBe(false);
        expect(isNonBreakingUpdate('1.2.3', '3.4.5')).toBe(false);
      });

      it('should return false when major decreases (downgrade)', () => {
        expect(isNonBreakingUpdate('2.0.0', '1.5.0')).toBe(false);
      });
    });

    describe('same version', () => {
      it('should return true for identical versions', () => {
        expect(isNonBreakingUpdate('1.0.0', '1.0.0')).toBe(true);
        expect(isNonBreakingUpdate('2.5.3', '2.5.3')).toBe(true);
      });
    });

    describe('version string variations', () => {
      it('should handle versions with v prefix', () => {
        expect(isNonBreakingUpdate('v1.0.0', 'v1.0.1')).toBe(true);
        expect(isNonBreakingUpdate('v1.0.0', 'v2.0.0')).toBe(false);
        expect(isNonBreakingUpdate('1.0.0', 'v1.0.1')).toBe(true);
        expect(isNonBreakingUpdate('v1.0.0', '1.0.1')).toBe(true);
      });

      it('should handle pre-release versions', () => {
        // Pre-release suffixes are stripped for major version comparison
        expect(isNonBreakingUpdate('1.0.0-alpha', '1.0.1')).toBe(true);
        expect(isNonBreakingUpdate('1.0.0', '1.0.1-beta')).toBe(true);
        expect(isNonBreakingUpdate('1.0.0-alpha', '2.0.0-beta')).toBe(false);
      });

      it('should handle versions with build metadata', () => {
        expect(isNonBreakingUpdate('1.0.0+build.1', '1.0.1')).toBe(true);
        expect(isNonBreakingUpdate('1.0.0', '1.0.1+build.2')).toBe(true);
      });
    });

    describe('edge cases', () => {
      it('should handle zero versions', () => {
        expect(isNonBreakingUpdate('0.0.0', '0.0.1')).toBe(true);
        expect(isNonBreakingUpdate('0.0.0', '0.1.0')).toBe(true);
        expect(isNonBreakingUpdate('0.0.0', '1.0.0')).toBe(false);
      });

      it('should return false for invalid version strings', () => {
        // Invalid versions should be treated as breaking to be safe
        expect(isNonBreakingUpdate('invalid', '1.0.0')).toBe(false);
        expect(isNonBreakingUpdate('1.0.0', 'invalid')).toBe(false);
        expect(isNonBreakingUpdate('not.a.version', 'also.not.version')).toBe(false);
      });

      it('should handle large version numbers', () => {
        expect(isNonBreakingUpdate('100.200.300', '100.200.301')).toBe(true);
        expect(isNonBreakingUpdate('100.200.300', '100.201.0')).toBe(true);
        expect(isNonBreakingUpdate('100.200.300', '101.0.0')).toBe(false);
      });
    });
  });

  describe('judgeUpdate (the packument stamps decide)', () => {
    it('offers the newest newer version whose stamp passes', () => {
      const p = packument('1.2.0', { '1.0.0': GOOD, '1.1.0': GOOD, '1.2.0': GOOD });
      expect(judgeUpdate('qtap-plugin-x', '1.0.0', p.versions, p.latest)).toEqual({
        packageName: 'qtap-plugin-x',
        currentVersion: '1.0.0',
        latestVersion: '1.2.0',
        isNonBreaking: true,
      });
    });

    it('offers the newest passing version and notes a newer one that needs a newer Quilltap', () => {
      const p = packument('1.2.0', { '1.0.0': GOOD, '1.1.0': GOOD, '1.2.0': SDK_NEWER });
      expect(judgeUpdate('qtap-plugin-x', '1.0.0', p.versions, p.latest)).toEqual({
        packageName: 'qtap-plugin-x',
        currentVersion: '1.0.0',
        latestVersion: '1.1.0',
        isNonBreaking: true,
        newerNeedsQuilltap: { version: '1.2.0', needsQuilltapVersion: `@quilltap/plugin-sdk 1.999.0; this one provides ${SDK_VERSION}` },
      });
    });

    it('shows, not offers, a newer version built for a newer contract', () => {
      const p = packument('2.0.0', { '1.0.0': GOOD, '2.0.0': CONTRACT_NEWER });
      const update = judgeUpdate('qtap-plugin-x', '1.0.0', p.versions, p.latest);
      expect(update).toMatchObject({ latestVersion: '2.0.0', needsQuilltapVersion: 'plugin contract 2' });
      expect(update && isInstallableUpdate(update)).toBe(false);
    });

    it('shows, not offers, a newer version whose package.json carries no stamp, saying just that (#577)', () => {
      const p = packument('1.1.0', { '1.0.0': UNSTAMPED, '1.1.0': UNSTAMPED });
      const update = judgeUpdate('qtap-plugin-x', '1.0.0', p.versions, p.latest);
      expect(update).toMatchObject({ latestVersion: '1.1.0', builtForOlderContract: NO_PACKAGE_STAMP });
      expect(update?.builtForOlderContract).not.toMatch(/built for an older/);
      expect(update?.needsQuilltapVersion).toBeUndefined();
      expect(update && isInstallableUpdate(update)).toBe(false);
    });

    it('keeps the contract message for a package.json stamp that names an older contract', () => {
      const p = packument('1.1.0', { '1.0.0': GOOD, '1.1.0': { contract: 0, sdkVersion: '0.9.0' } });
      const update = judgeUpdate('qtap-plugin-x', '1.0.0', p.versions, p.latest);
      expect(update?.builtForOlderContract).toBe(
        'qtap-plugin-x was built for plugin contract 0; this Quilltap loads contract 1. Rebuild it against @quilltap/plugin-sdk 1.x.',
      );
    });

    it('offers a rebuilt version to a plugin installed before the break', () => {
      const p = packument('1.1.0', { '1.0.0': UNSTAMPED, '1.1.0': GOOD });
      expect(judgeUpdate('qtap-plugin-x', '1.0.0', p.versions, p.latest)).toMatchObject({ latestVersion: '1.1.0' });
    });

    it('finds nothing when nothing is newer', () => {
      const p = packument('1.0.0', { '0.9.0': GOOD, '1.0.0': GOOD });
      expect(judgeUpdate('qtap-plugin-x', '1.0.0', p.versions, p.latest)).toBeUndefined();
    });

    it('never offers a version above the latest tag or a prerelease', () => {
      const p = packument('1.1.0', { '1.1.0': GOOD, '1.2.0-rc.1': GOOD, '1.3.0': GOOD });
      expect(judgeUpdate('qtap-plugin-x', '1.0.0', p.versions, p.latest)).toMatchObject({ latestVersion: '1.1.0' });
    });

    it('offers a plugin installed at a prerelease its release (#576)', () => {
      const p = packument('1.2.0', { '1.1.0': GOOD, '1.2.0-beta.1': GOOD, '1.2.0': GOOD });
      expect(judgeUpdate('qtap-plugin-x', '1.2.0-beta.1', p.versions, p.latest)).toMatchObject({
        currentVersion: '1.2.0-beta.1',
        latestVersion: '1.2.0',
        isNonBreaking: true,
      });
    });

    it('offers a plugin installed at a prerelease a later prerelease the latest tag has not reached', () => {
      const p = packument('1.1.0', { '1.1.0': GOOD, '1.2.0-beta.1': GOOD, '1.2.0-beta.2': GOOD });
      expect(judgeUpdate('qtap-plugin-x', '1.2.0-beta.1', p.versions, p.latest)).toMatchObject({ latestVersion: '1.2.0-beta.2' });
    });

    it('offers nothing to a plugin installed at a release when only its prerelease is published', () => {
      const p = packument('2.0.0-rc.1', { '2.0.0-rc.1': GOOD, '2.0.0': GOOD });
      expect(judgeUpdate('qtap-plugin-x', '2.0.0', p.versions, p.latest)).toBeUndefined();
    });
  });

  describe('checkForUpdates (the startup check)', () => {
    function installed(name: string, version: string) {
      return { name, version, source: 'site' as const, manifest: { name, title: name, description: 'A fixture plugin' } };
    }

    beforeEach(() => {
      jest.clearAllMocks();
      jest.mocked(getInstalledPlugins).mockResolvedValue([
        installed('qtap-plugin-fits', '1.0.0'),
        installed('qtap-plugin-too-new', '1.0.0'),
        installed('qtap-plugin-old-build', '1.0.0'),
      ] as never);
      jest.mocked(getPublishedVersions).mockImplementation(async (name: string) => {
        if (name === 'qtap-plugin-too-new') return packument('1.1.0', { '1.0.0': GOOD, '1.1.0': SDK_NEWER });
        if (name === 'qtap-plugin-old-build') return packument('1.1.0', { '1.0.0': UNSTAMPED, '1.1.0': UNSTAMPED });
        return packument('1.1.0', { '1.0.0': GOOD, '1.1.0': GOOD });
      });
    });

    it('installs nothing', async () => {
      const updates = await checkForUpdates();

      expect(updates).toHaveLength(3);
      expect(installPlugin).not.toHaveBeenCalled();
      expect(installPackageFromRegistry).not.toHaveBeenCalled();
    });

    it('sorts out what can be installed, what needs a newer Quilltap and what was built for an older contract', async () => {
      const check = summarizeUpdateCheck(await checkForUpdates(), new Date('2026-12-07T12:00:00Z'));

      expect(check.checkedAt).toBe('2026-12-07T12:00:00.000Z');
      expect(check.available.map(u => u.packageName)).toEqual(['qtap-plugin-fits']);
      expect(check.needsNewerQuilltap).toEqual([
        expect.objectContaining({
          packageName: 'qtap-plugin-too-new',
          latestVersion: '1.1.0',
          needsQuilltapVersion: `@quilltap/plugin-sdk 1.999.0; this one provides ${SDK_VERSION}`,
        }),
      ]);
    });

    it('skips a plugin whose packument cannot be read', async () => {
      jest.mocked(getPublishedVersions).mockResolvedValue(null);

      expect(await checkForUpdates()).toEqual([]);
    });

    it('checks nothing when no npm plugin is installed', async () => {
      jest.mocked(getInstalledPlugins).mockResolvedValue([]);

      expect(await checkForUpdates()).toEqual([]);
      expect(getPublishedVersions).not.toHaveBeenCalled();
    });
  });

  describe('runUpdateCheck: a plugin npm could not be asked about (#587)', () => {
    function installed(name: string, version: string) {
      return { name, version, source: 'site' as const, manifest: { name, title: `${name} title`, description: 'A fixture plugin' } };
    }

    beforeEach(() => {
      jest.clearAllMocks();
      jest.mocked(getInstalledPlugins).mockResolvedValue([
        installed('qtap-plugin-fits', '1.0.0'),
        installed('qtap-plugin-current', '1.1.0'),
        installed('qtap-plugin-unreachable', '2.0.0'),
      ] as never);
      jest.mocked(getPublishedVersions).mockImplementation(async (name: string) => {
        if (name === 'qtap-plugin-unreachable') return null;
        return packument('1.1.0', { '1.0.0': GOOD, '1.1.0': GOOD });
      });
    });

    it('reports the plugin as failed, apart from the updates and from one with nothing newer', async () => {
      const report = await runUpdateCheck();

      expect(report.updates.map((u) => u.packageName)).toEqual(['qtap-plugin-fits']);
      expect(report.failed).toEqual([
        {
          packageName: 'qtap-plugin-unreachable',
          currentVersion: '2.0.0',
          error: 'Could not read qtap-plugin-unreachable from the npm registry',
        },
      ]);
    });

    it('reports a plugin whose check threw as failed, with the reason', async () => {
      jest.mocked(getPublishedVersions).mockImplementation(async (name: string) => {
        if (name === 'qtap-plugin-unreachable') throw new Error('the telegraph line is down');
        return packument('1.1.0', { '1.0.0': GOOD, '1.1.0': GOOD });
      });

      const report = await runUpdateCheck();

      expect(report.failed).toEqual([
        expect.objectContaining({ packageName: 'qtap-plugin-unreachable', error: 'the telegraph line is down' }),
      ]);
    });

    it('fails as a whole, rather than finding nothing, when the installed plugins cannot be read', async () => {
      jest.mocked(getInstalledPlugins).mockRejectedValue(new Error('the npm folder is unreadable'));

      await expect(runUpdateCheck()).rejects.toThrow('the npm folder is unreadable');
    });

    it('gives the Upgrades view each failed plugin with its title', async () => {
      const { upgrades, failed } = await checkForUpdatesWithMetadata();

      expect(upgrades.map((u) => u.packageName)).toEqual(['qtap-plugin-fits']);
      expect(failed).toEqual([
        {
          packageName: 'qtap-plugin-unreachable',
          pluginTitle: 'qtap-plugin-unreachable title',
          currentVersion: '2.0.0',
          error: 'Could not read qtap-plugin-unreachable from the npm registry',
        },
      ]);
    });
  });
});
