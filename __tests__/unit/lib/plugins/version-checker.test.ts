/**
 * Unit tests for plugin version checker
 */

import { isNonBreakingUpdate, checkForUpdates, summarizeUpdateCheck } from '@/lib/plugins/version-checker';

jest.mock('@/lib/plugins/installer', () => ({
  getInstalledPlugins: jest.fn(),
  installPlugin: jest.fn(),
}));

jest.mock('@/lib/plugins/registry-client', () => ({
  getLatestVersion: jest.fn(),
  readPublishedManifest: jest.fn(),
  installPackageFromRegistry: jest.fn(),
}));

import { getInstalledPlugins, installPlugin } from '@/lib/plugins/installer';
import { getLatestVersion, readPublishedManifest, installPackageFromRegistry } from '@/lib/plugins/registry-client';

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

  describe('checkForUpdates (the startup check)', () => {
    const baseManifest = {
      title: 'Fixture',
      description: 'A fixture plugin',
      author: { name: 'Test Author' },
      license: 'MIT',
      capabilities: ['TOOL_PROVIDER'],
      category: 'TOOLS',
      main: 'index.js',
    };

    function installed(name: string, version: string) {
      return {
        name,
        version,
        source: 'site' as const,
        manifest: { ...baseManifest, name, version, compatibility: { quilltapVersion: '>=1.0.0' } },
      };
    }

    beforeEach(() => {
      jest.clearAllMocks();
      jest.mocked(getInstalledPlugins).mockResolvedValue([
        installed('qtap-plugin-fits', '1.0.0'),
        installed('qtap-plugin-too-new', '1.0.0'),
      ] as never);
      jest.mocked(getLatestVersion).mockResolvedValue('1.1.0');
      jest.mocked(readPublishedManifest).mockImplementation(async (name: string, version: string) => ({
        ...baseManifest,
        name,
        version,
        compatibility: { quilltapVersion: name === 'qtap-plugin-too-new' ? '>=999.0.0' : '>=1.0.0' },
      }));
    });

    it('installs nothing', async () => {
      const updates = await checkForUpdates();

      expect(updates).toHaveLength(2);
      expect(installPlugin).not.toHaveBeenCalled();
      expect(installPackageFromRegistry).not.toHaveBeenCalled();
    });

    it('marks a version that needs a newer Quilltap and sorts it apart', async () => {
      const check = summarizeUpdateCheck(await checkForUpdates(), new Date('2026-12-07T12:00:00Z'));

      expect(check.checkedAt).toBe('2026-12-07T12:00:00.000Z');
      expect(check.available.map(u => u.packageName)).toEqual(['qtap-plugin-fits']);
      expect(check.needsNewerQuilltap).toEqual([
        expect.objectContaining({ packageName: 'qtap-plugin-too-new', latestVersion: '1.1.0', needsQuilltapVersion: '>=999.0.0' }),
      ]);
    });

    it('offers a version whose manifest cannot be read, leaving the judgement to the install', async () => {
      jest.mocked(readPublishedManifest).mockResolvedValue(null);

      const check = summarizeUpdateCheck(await checkForUpdates());

      expect(check.available).toHaveLength(2);
      expect(check.needsNewerQuilltap).toHaveLength(0);
    });

    it('checks nothing when no npm plugin is installed', async () => {
      jest.mocked(getInstalledPlugins).mockResolvedValue([]);

      expect(await checkForUpdates()).toEqual([]);
      expect(getLatestVersion).not.toHaveBeenCalled();
    });
  });
});
