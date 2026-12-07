/**
 * The staged plugin install (#477): a failed or refused install or upgrade
 * never removes the working copy, a load failure after the swap rolls back,
 * an interrupted swap is restored at the next (re)load, and an explicit
 * version is the one installed.
 *
 * @jest-environment node
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { installPlugin, recoverInterruptedPluginInstalls } from '@/lib/plugins/installer';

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

const PKG = 'qtap-plugin-staged-fixture';

function manifestFor(version: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: PKG,
    title: 'Staged Fixture',
    description: 'A fixture plugin for the staged installer tests',
    version,
    author: { name: 'Test Author' },
    license: 'MIT',
    compatibility: { quilltapVersion: '>=1.0.0' },
    capabilities: ['TOOL_PROVIDER'],
    category: 'TOOLS',
    main: 'index.js',
    ...overrides,
  };
}

/** Write a plugin package as the registry client would extract it. */
function writePackage(
  root: string,
  version: string,
  opts: { manifest?: Record<string, unknown> | string | null; main?: boolean } = {},
): void {
  const dir = path.join(root, 'node_modules', PKG);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: PKG, version, main: 'index.js' }));
  if (opts.manifest !== null) {
    const manifest = opts.manifest ?? manifestFor(version);
    fs.writeFileSync(
      path.join(dir, 'manifest.json'),
      typeof manifest === 'string' ? manifest : JSON.stringify(manifest),
    );
  }
  if (opts.main !== false) {
    fs.writeFileSync(path.join(dir, 'index.js'), `module.exports = { version: '${version}' };\n`);
  }
}

function installedVersion(npmDir: string): string | null {
  const pkgPath = path.join(npmDir, PKG, 'node_modules', PKG, 'package.json');
  if (!fs.existsSync(pkgPath)) return null;
  return JSON.parse(fs.readFileSync(pkgPath, 'utf-8')).version;
}

/** Make the mocked registry extract `version` with these options into the target folder. */
function registryServes(version: string, opts: Parameters<typeof writePackage>[2] = {}): void {
  jest.mocked(installPackageFromRegistry).mockImplementation(async (_name: string, targetDir: string) => {
    // The installer must hand the registry a staging folder, never the working install.
    expect(targetDir).toContain(`${path.sep}.staging${path.sep}`);
    writePackage(targetDir, version, opts);
    return { success: true, version };
  });
}

function okReload() {
  return { success: true, stats: { total: 1, enabled: 1, disabled: 0, errors: 0 }, warnings: [], errors: [] };
}

describe('staged plugin install (#477)', () => {
  let npmDir: string;

  beforeEach(() => {
    jest.clearAllMocks();
    npmDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-staged-install-'));
    jest.mocked(getNpmPluginsDir).mockReturnValue(npmDir);
    jest.mocked(initializePlugins).mockResolvedValue(okReload());
    // A working 1.0.0 install is already in place.
    writePackage(path.join(npmDir, PKG), '1.0.0');
  });

  afterEach(() => {
    fs.rmSync(npmDir, { recursive: true, force: true });
  });

  describe('each failure step leaves the install directory as it was', () => {
    it('a failed download', async () => {
      jest.mocked(installPackageFromRegistry).mockResolvedValue({ success: false, error: 'Registry returned HTTP 500' });

      const result = await installPlugin(PKG);

      expect(result.success).toBe(false);
      expect(installedVersion(npmDir)).toBe('1.0.0');
    });

    it('a download that throws', async () => {
      jest.mocked(installPackageFromRegistry).mockRejectedValue(new Error('ETIMEDOUT'));

      const result = await installPlugin(PKG);

      expect(result.success).toBe(false);
      expect(installedVersion(npmDir)).toBe('1.0.0');
    });

    it('a package with no manifest.json', async () => {
      registryServes('1.1.0', { manifest: null });

      const result = await installPlugin(PKG);

      expect(result.success).toBe(false);
      expect(installedVersion(npmDir)).toBe('1.0.0');
    });

    it('a manifest that is not JSON', async () => {
      registryServes('1.1.0', { manifest: '{ not json' });

      const result = await installPlugin(PKG);

      expect(result.success).toBe(false);
      expect(installedVersion(npmDir)).toBe('1.0.0');
    });

    it('a manifest that fails validation', async () => {
      registryServes('1.1.0', { manifest: manifestFor('1.1.0', { capabilities: ['NOT_A_CAPABILITY'] }) });

      const result = await installPlugin(PKG);

      expect(result.success).toBe(false);
      expect(installedVersion(npmDir)).toBe('1.0.0');
    });

    it('a version that needs a newer Quilltap', async () => {
      registryServes('2.0.0', { manifest: manifestFor('2.0.0', { compatibility: { quilltapVersion: '>=999.0.0' } }) });

      const result = await installPlugin(PKG);

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/999\.0\.0/);
      expect(installedVersion(npmDir)).toBe('1.0.0');
    });

    it('a package whose main file is missing', async () => {
      registryServes('1.1.0', { main: false });

      const result = await installPlugin(PKG);

      expect(result.success).toBe(false);
      expect(installedVersion(npmDir)).toBe('1.0.0');
    });

    it('leaves no staging folder behind', async () => {
      registryServes('1.1.0', { manifest: null });

      await installPlugin(PKG);

      const staging = path.join(npmDir, '.staging');
      const leftovers = fs.existsSync(staging) ? fs.readdirSync(staging) : [];
      expect(leftovers).toEqual([]);
    });
  });

  it('a load failure after the swap rolls back to the previous version', async () => {
    registryServes('1.1.0');
    jest.mocked(initializePlugins)
      .mockResolvedValueOnce({
        ...okReload(),
        errors: [{ plugin: PKG, error: 'Failed to load plugin module: boom' }],
      })
      .mockResolvedValueOnce(okReload());

    const result = await installPlugin(PKG);

    expect(result.success).toBe(false);
    expect(result.error).toBe('Kept version 1.0.0: Failed to load plugin module: boom');
    expect(installedVersion(npmDir)).toBe('1.0.0');
    expect(fs.existsSync(path.join(npmDir, '.previous', PKG))).toBe(false);
    // Once to load the new version, once more after putting the old one back.
    expect(initializePlugins).toHaveBeenCalledTimes(2);
    expect(initializePlugins).toHaveBeenCalledWith(true);
  });

  it('the reload during the swap sees the new copy and leaves the previous one alone', async () => {
    registryServes('1.1.0');
    let seenDuringReload: string | null = null;
    let recovered: Awaited<ReturnType<typeof recoverInterruptedPluginInstalls>> | null = null;
    jest.mocked(initializePlugins).mockImplementationOnce(async () => {
      // What a forced rescan does first: recovery must not undo an install in progress.
      recovered = await recoverInterruptedPluginInstalls(npmDir);
      seenDuringReload = installedVersion(npmDir);
      return okReload();
    });

    const result = await installPlugin(PKG);

    expect(result.success).toBe(true);
    expect(recovered).toEqual({ restored: [], stagingRemoved: [] });
    expect(seenDuringReload).toBe('1.1.0');
    expect(installedVersion(npmDir)).toBe('1.1.0');
  });

  it('an interrupted swap is restored at the next load', async () => {
    // The previous run moved 1.0.0 aside and died after swapping in a half-made 1.1.0.
    fs.mkdirSync(path.join(npmDir, '.previous'), { recursive: true });
    fs.renameSync(path.join(npmDir, PKG), path.join(npmDir, '.previous', PKG));
    writePackage(path.join(npmDir, PKG), '1.1.0', { manifest: null });
    // And a staging folder it never cleaned up.
    writePackage(path.join(npmDir, '.staging', `${PKG}-abc123`), '1.2.0');

    const outcome = await recoverInterruptedPluginInstalls(npmDir);

    expect(outcome.restored).toEqual([PKG]);
    expect(outcome.stagingRemoved).toEqual([`${PKG}-abc123`]);
    expect(installedVersion(npmDir)).toBe('1.0.0');
    expect(fs.readdirSync(path.join(npmDir, '.previous'))).toEqual([]);
    expect(fs.readdirSync(path.join(npmDir, '.staging'))).toEqual([]);
  });

  it('an interrupted swap that stopped between its two renames is restored', async () => {
    fs.mkdirSync(path.join(npmDir, '.previous'), { recursive: true });
    fs.renameSync(path.join(npmDir, PKG), path.join(npmDir, '.previous', PKG));

    await recoverInterruptedPluginInstalls(npmDir);

    expect(installedVersion(npmDir)).toBe('1.0.0');
  });

  it('the job child never recovers; the parent owns the plugin folders', async () => {
    fs.mkdirSync(path.join(npmDir, '.previous'), { recursive: true });
    fs.renameSync(path.join(npmDir, PKG), path.join(npmDir, '.previous', PKG));
    const before = process.env.QUILLTAP_JOB_CHILD;
    process.env.QUILLTAP_JOB_CHILD = '1';
    try {
      const outcome = await recoverInterruptedPluginInstalls(npmDir);
      expect(outcome.restored).toEqual([]);
      expect(installedVersion(npmDir)).toBeNull();
    } finally {
      if (before === undefined) delete process.env.QUILLTAP_JOB_CHILD;
      else process.env.QUILLTAP_JOB_CHILD = before;
    }
  });

  it('an explicit version is the one asked of the registry and installed', async () => {
    registryServes('1.0.5');

    const result = await installPlugin(PKG, { version: '1.0.5' });

    expect(installPackageFromRegistry).toHaveBeenCalledWith(PKG, expect.any(String), { version: '1.0.5' });
    expect(result.success).toBe(true);
    expect(result.version).toBe('1.0.5');
    expect(installedVersion(npmDir)).toBe('1.0.5');
  });

  it('a fresh install that fails to load leaves nothing behind', async () => {
    fs.rmSync(path.join(npmDir, PKG), { recursive: true, force: true });
    registryServes('1.0.0');
    jest.mocked(initializePlugins)
      .mockResolvedValueOnce({ ...okReload(), errors: [{ plugin: PKG, error: 'Failed to load plugin module: boom' }] })
      .mockResolvedValueOnce(okReload());

    const result = await installPlugin(PKG);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/failed to load/);
    expect(fs.existsSync(path.join(npmDir, PKG))).toBe(false);
  });

  it('a good upgrade replaces the install and clears the previous copy', async () => {
    registryServes('1.1.0');

    const result = await installPlugin(PKG);

    expect(result.success).toBe(true);
    expect(result.version).toBe('1.1.0');
    expect(installedVersion(npmDir)).toBe('1.1.0');
    expect(fs.existsSync(path.join(npmDir, '.previous', PKG))).toBe(false);
    const registry = JSON.parse(fs.readFileSync(path.join(npmDir, 'registry.json'), 'utf-8'));
    expect(registry.plugins).toEqual([expect.objectContaining({ name: PKG, version: '1.1.0', source: 'npm' })]);
  });
});
