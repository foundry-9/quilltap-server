/**
 * Unit tests for the plugin upgrader, run through the real staged install:
 * only the registry download and the plugin reload are stand-ins.
 *
 * @jest-environment node
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { upgradePlugin, upgradePlugins } from '@/lib/plugins/upgrader';
import type { PluginUpdateInfo } from '@/lib/plugins/version-checker';

jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});

jest.mock('@/lib/paths', () => ({
  ...jest.requireActual('@/lib/paths'),
  getNpmPluginsDir: jest.fn(),
}));

jest.mock('@/lib/plugins/registry-client', () => ({
  installPackageFromRegistry: jest.fn(),
  getLatestVersion: jest.fn(),
  readPublishedManifest: jest.fn(),
}));

jest.mock('@/lib/startup/plugin-initialization', () => ({
  initializePlugins: jest.fn(),
}));

jest.mock('@/lib/plugins/provider-registry', () => ({
  hotLoadProviderPlugin: jest.fn(() => false),
}));
jest.mock('@/lib/plugins/search-provider-registry', () => ({
  hotLoadSearchProviderPlugin: jest.fn(() => false),
}));
jest.mock('@/lib/plugins/moderation-provider-registry', () => ({
  hotLoadModerationProviderPlugin: jest.fn(() => false),
}));

import { getNpmPluginsDir } from '@/lib/paths';
import { installPackageFromRegistry } from '@/lib/plugins/registry-client';
import { initializePlugins } from '@/lib/startup/plugin-initialization';

function manifestFor(name: string, version: string, quilltapVersion = '>=1.0.0'): Record<string, unknown> {
  return {
    name,
    title: name,
    description: 'A fixture plugin for the upgrader tests',
    version,
    author: { name: 'Test Author' },
    license: 'MIT',
    compatibility: { quilltapVersion },
    capabilities: ['TOOL_PROVIDER'],
    category: 'TOOLS',
    main: 'index.js',
  };
}

function writePackage(root: string, name: string, version: string, quilltapVersion?: string): void {
  const dir = path.join(root, 'node_modules', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version, main: 'index.js' }));
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifestFor(name, version, quilltapVersion)));
  fs.writeFileSync(path.join(dir, 'index.js'), 'module.exports = {};\n');
}

function installedVersion(npmDir: string, name: string): string | null {
  const pkgPath = path.join(npmDir, name, 'node_modules', name, 'package.json');
  if (!fs.existsSync(pkgPath)) return null;
  return JSON.parse(fs.readFileSync(pkgPath, 'utf-8')).version;
}

function update(packageName: string, latestVersion = '1.1.0'): PluginUpdateInfo {
  return { packageName, currentVersion: '1.0.0', latestVersion, isNonBreaking: true };
}

describe('Plugin Upgrader', () => {
  let npmDir: string;
  /** Per package: the Quilltap range the registry's copy asks for, or an error to fail the download with. */
  let registry: Record<string, { quilltapVersion?: string; error?: string; throws?: string }>;

  beforeEach(() => {
    jest.clearAllMocks();
    npmDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-upgrader-'));
    jest.mocked(getNpmPluginsDir).mockReturnValue(npmDir);
    jest.mocked(initializePlugins).mockResolvedValue({
      success: true,
      stats: { total: 0, enabled: 0, disabled: 0, errors: 0 },
      warnings: [],
      errors: [],
    });
    registry = {};
    jest.mocked(installPackageFromRegistry).mockImplementation(async (name, targetDir, options) => {
      const entry = registry[name] ?? {};
      if (entry.throws) throw new Error(entry.throws);
      if (entry.error) return { success: false, error: entry.error };
      const version = options?.version ?? '9.9.9';
      writePackage(targetDir, name, version, entry.quilltapVersion);
      return { success: true, version };
    });
  });

  afterEach(() => {
    fs.rmSync(npmDir, { recursive: true, force: true });
  });

  describe('upgradePlugin', () => {
    it('installs exactly the version the check offered', async () => {
      writePackage(path.join(npmDir, 'qtap-plugin-test'), 'qtap-plugin-test', '1.0.0');

      const result = await upgradePlugin(update('qtap-plugin-test', '1.2.3'));

      expect(installPackageFromRegistry).toHaveBeenCalledWith('qtap-plugin-test', expect.any(String), { version: '1.2.3' });
      expect(result).toEqual({
        packageName: 'qtap-plugin-test',
        success: true,
        fromVersion: '1.0.0',
        toVersion: '1.2.3',
        requiresRestart: false,
      });
      expect(installedVersion(npmDir, 'qtap-plugin-test')).toBe('1.2.3');
    });

    it('keeps the working copy when the new version needs a newer Quilltap', async () => {
      writePackage(path.join(npmDir, 'qtap-plugin-test'), 'qtap-plugin-test', '1.0.0');
      registry['qtap-plugin-test'] = { quilltapVersion: '>=999.0.0' };

      const result = await upgradePlugin(update('qtap-plugin-test'));

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/requires Quilltap >=999\.0\.0/);
      expect(installedVersion(npmDir, 'qtap-plugin-test')).toBe('1.0.0');
    });

    it('keeps the working copy when the download fails', async () => {
      writePackage(path.join(npmDir, 'qtap-plugin-test'), 'qtap-plugin-test', '1.0.0');
      registry['qtap-plugin-test'] = { error: 'Registry returned HTTP 503' };

      const result = await upgradePlugin(update('qtap-plugin-test'));

      expect(result).toEqual({
        packageName: 'qtap-plugin-test',
        success: false,
        fromVersion: '1.0.0',
        error: 'Registry returned HTTP 503',
        requiresRestart: false,
      });
      expect(installedVersion(npmDir, 'qtap-plugin-test')).toBe('1.0.0');
    });

    it('keeps the working copy when the download throws', async () => {
      writePackage(path.join(npmDir, 'qtap-plugin-test'), 'qtap-plugin-test', '1.0.0');
      registry['qtap-plugin-test'] = { throws: 'socket hang up' };

      const result = await upgradePlugin(update('qtap-plugin-test'));

      expect(result.success).toBe(false);
      expect(result.error).toBe('socket hang up');
      expect(installedVersion(npmDir, 'qtap-plugin-test')).toBe('1.0.0');
    });
  });

  describe('upgradePlugins', () => {
    it('should return empty results for empty input', async () => {
      const results = await upgradePlugins([]);

      expect(results.upgraded).toHaveLength(0);
      expect(results.failed).toHaveLength(0);
      expect(results.totalChecked).toBe(0);
      expect(installPackageFromRegistry).not.toHaveBeenCalled();
    });

    it('upgrades each in turn and keeps going past a failure', async () => {
      for (const name of ['qtap-plugin-one', 'qtap-plugin-two', 'qtap-plugin-three']) {
        writePackage(path.join(npmDir, name), name, '1.0.0');
      }
      registry['qtap-plugin-two'] = { quilltapVersion: '>=999.0.0' };

      const results = await upgradePlugins([
        update('qtap-plugin-one'),
        update('qtap-plugin-two'),
        update('qtap-plugin-three'),
      ]);

      expect(results.totalChecked).toBe(3);
      expect(results.upgraded.map(r => r.packageName)).toEqual(['qtap-plugin-one', 'qtap-plugin-three']);
      expect(results.failed.map(r => r.packageName)).toEqual(['qtap-plugin-two']);
      expect(installedVersion(npmDir, 'qtap-plugin-one')).toBe('1.1.0');
      expect(installedVersion(npmDir, 'qtap-plugin-two')).toBe('1.0.0');
      expect(installedVersion(npmDir, 'qtap-plugin-three')).toBe('1.1.0');
      expect(jest.mocked(installPackageFromRegistry).mock.calls.map(c => c[0])).toEqual([
        'qtap-plugin-one',
        'qtap-plugin-two',
        'qtap-plugin-three',
      ]);
    });
  });
});
