/**
 * Unit tests for plugin version checker. Each published version is judged by
 * the contract stamp its `package.json` carries in the packument (S1.P8).
 */

import {
  isNonBreakingUpdate,
  checkForUpdates,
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
/** No stamp: built for contract 0. */
const UNSTAMPED = undefined;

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

    it('shows, not offers, a newer version built for an older contract (no stamp)', () => {
      const p = packument('1.1.0', { '1.0.0': UNSTAMPED, '1.1.0': UNSTAMPED });
      const update = judgeUpdate('qtap-plugin-x', '1.0.0', p.versions, p.latest);
      expect(update).toMatchObject({
        latestVersion: '1.1.0',
        builtForOlderContract:
          'qtap-plugin-x was built for an older Quilltap plugin contract. Rebuild it against @quilltap/plugin-sdk (contract 1).',
      });
      expect(update?.needsQuilltapVersion).toBeUndefined();
      expect(update && isInstallableUpdate(update)).toBe(false);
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
});
