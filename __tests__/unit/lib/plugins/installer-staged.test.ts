/**
 * The staged plugin install (#477): a failed or refused install or upgrade
 * never removes the working copy, a load failure after the swap rolls back,
 * an interrupted swap is restored at the next (re)load, and an explicit
 * version is the one installed. Without one, the newest published version
 * whose `package.json` contract stamp passes is chosen from the packument
 * (S1.P8), and an unstamped (contract-0) package is refused.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { getInstalledPlugins, installPlugin, recoverInterruptedPluginInstalls, uninstallPlugin } from '@/lib/plugins/installer';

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
  // The real classifier: the installer's answers are decided by it.
  registryFailureKind: jest.requireActual('@/lib/plugins/registry-client').registryFailureKind,
  installPackageFromRegistry: jest.fn(),
  getPublishedVersions: jest.fn(),
  getLatestVersion: jest.fn(),
}));

jest.mock('@/lib/plugins/loader', () => ({
  reloadPlugins: jest.fn(),
}));

import { stampManifest, stampPackageJson, SDK_VERSION } from '@quilltap/plugin-sdk';
import { getNpmPluginsDir } from '@/lib/paths';
import { SafeFetchError } from '@/lib/net/safe-fetch';
import { getPublishedVersions, installPackageFromRegistry } from '@/lib/plugins/registry-client';
import { reloadPlugins } from '@/lib/plugins/loader';

const PKG = 'qtap-plugin-staged-fixture';

/** A contract-1 manifest, stamped as a plugin's build stamps it. */
function manifestFor(version: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...stampManifest({
      name: PKG,
      title: 'Staged Fixture',
      description: 'A fixture plugin for the staged installer tests',
      version,
      author: { name: 'Test Author' },
      license: 'MIT',
      capabilities: ['TOOL_PROVIDER'],
      category: 'TOOLS',
      main: 'index.js',
    }),
    ...overrides,
  };
}

/** The `package.json` stamp a contract-1 build publishes. */
const GOOD_STAMP = stampPackageJson({}).quilltap;

/** Make the mocked packument list these versions (stamp per version) under a `latest` tag. */
function packumentLists(latest: string, versions: Record<string, unknown>): void {
  jest.mocked(getPublishedVersions).mockResolvedValue({
    latest,
    versions: Object.entries(versions).map(([version, quilltap]) => ({ version, quilltap })),
  });
}

/** Write a plugin package as the registry client would extract it. */
function writePackage(
  root: string,
  version: string,
  opts: { manifest?: Record<string, unknown> | string | null; main?: boolean } = {},
): void {
  const dir = path.join(root, 'node_modules', PKG);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(stampPackageJson({ name: PKG, version, main: 'index.js' })));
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
  packumentLists(version, { [version]: GOOD_STAMP });
  jest.mocked(installPackageFromRegistry).mockImplementation(async (_name: string, targetDir: string) => {
    // The installer must hand the registry a staging folder, never the working install.
    expect(targetDir).toContain(`${path.sep}.staging${path.sep}`);
    writePackage(targetDir, version, opts);
    return { success: true, version };
  });
}

function okReload() {
  return {
    kind: 'loaded' as const,
    unreadFolders: [] as Array<'included' | 'npm' | 'linked'>,
    stats: { total: 1, enabled: 1, disabled: 0, errors: 0 },
    warnings: [],
    errors: [],
  };
}

describe('staged plugin install (#477)', () => {
  let npmDir: string;

  beforeEach(() => {
    jest.clearAllMocks();
    npmDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-staged-install-'));
    jest.mocked(getNpmPluginsDir).mockReturnValue(npmDir);
    jest.mocked(reloadPlugins).mockResolvedValue(okReload());
    // The registry lists a stamped 1.1.0 unless a test says otherwise.
    packumentLists('1.1.0', { '1.1.0': GOOD_STAMP });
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

    it('a version built against a newer SDK than this Quilltap lends', async () => {
      registryServes('2.0.0', { manifest: manifestFor('2.0.0', { sdkVersion: '1.999.0' }) });

      const result = await installPlugin(PKG, { version: '2.0.0' });

      expect(result.success).toBe(false);
      expect(result.error).toBe(`${PKG} needs @quilltap/plugin-sdk 1.999.0; this Quilltap provides ${SDK_VERSION}. Update Quilltap.`);
      expect(installedVersion(npmDir)).toBe('1.0.0');
    });

    it('an unstamped (contract-0) package, asked for by version', async () => {
      const { contract: _c, sdkVersion: _s, ...unstamped } = manifestFor('1.1.0');
      registryServes('1.1.0', { manifest: { ...unstamped, compatibility: { quilltapVersion: '>=1.0.0' } } });

      const result = await installPlugin(PKG, { version: '1.1.0' });

      expect(result.success).toBe(false);
      expect(result.error).toBe(
        `${PKG} was built for an older Quilltap plugin contract. Rebuild it against @quilltap/plugin-sdk (contract 1).`,
      );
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
    jest.mocked(reloadPlugins)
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
    expect(reloadPlugins).toHaveBeenCalledTimes(2);
    expect(reloadPlugins).toHaveBeenCalledWith();
  });

  it('a reload that could not load the plugins is not a verified install: the previous version is kept', async () => {
    registryServes('1.1.0');
    jest.mocked(reloadPlugins)
      .mockResolvedValueOnce({
        kind: 'themesOnly',
        stats: { total: 1, enabled: 1, disabled: 0, errors: 0 },
        warnings: [],
        errors: [{ plugin: 'system', error: 'The saved plugin on/off choices could not be read, so no plugin was loaded: database is not open' }],
      })
      .mockResolvedValueOnce(okReload());

    const result = await installPlugin(PKG);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/^Kept version 1\.0\.0: /);
    expect(result.error).toMatch(/could not be loaded to check/);
    expect(installedVersion(npmDir)).toBe('1.0.0');
    expect(reloadPlugins).toHaveBeenCalledTimes(2);
  });

  it('a reload whose npm folder was unreadable rolls back to the previous version', async () => {
    registryServes('1.1.0');
    jest.mocked(reloadPlugins)
      .mockResolvedValueOnce({
        ...okReload(),
        unreadFolders: ['npm'],
      })
      .mockResolvedValueOnce(okReload());

    const result = await installPlugin(PKG);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/^Kept version 1\.0\.0: /);
    expect(installedVersion(npmDir)).toBe('1.0.0');
    expect(reloadPlugins).toHaveBeenCalledTimes(2);
  });

  it('a reload that failed rolls back to the previous version', async () => {
    registryServes('1.1.0');
    jest.mocked(reloadPlugins)
      .mockResolvedValueOnce({
        kind: 'failed',
        stats: { total: 1, enabled: 1, disabled: 0, errors: 1 },
        warnings: [],
        errors: [{ plugin: 'system', error: 'registry exploded' }],
      })
      .mockResolvedValueOnce(okReload());

    const result = await installPlugin(PKG);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/^Kept version 1\.0\.0: /);
    expect(installedVersion(npmDir)).toBe('1.0.0');
    expect(reloadPlugins).toHaveBeenCalledTimes(2);
  });

  it('the reload during the swap sees the new copy and leaves the previous one alone', async () => {
    registryServes('1.1.0');
    let seenDuringReload: string | null = null;
    let recovered: Awaited<ReturnType<typeof recoverInterruptedPluginInstalls>> | null = null;
    jest.mocked(reloadPlugins).mockImplementationOnce(async () => {
      // What a forced rescan does first: recovery must not undo an install in progress.
      recovered = await recoverInterruptedPluginInstalls(npmDir);
      seenDuringReload = installedVersion(npmDir);
      return okReload();
    });

    const result = await installPlugin(PKG);

    expect(result.success).toBe(true);
    expect(recovered).toEqual({ restored: [], stagingRemoved: [], skippedHeld: [], failed: [] });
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
    jest.mocked(reloadPlugins)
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

  describe('step 1: the version chosen from the packument stamps', () => {
    it('installs the newest version whose stamp passes, passing over a newer one that needs a newer Quilltap', async () => {
      registryServes('1.1.0');
      packumentLists('1.2.0', {
        '1.0.0': GOOD_STAMP,
        '1.1.0': GOOD_STAMP,
        '1.2.0': { contract: 1, sdkVersion: '1.999.0' },
      });

      const result = await installPlugin(PKG);

      expect(result).toMatchObject({ success: true, version: '1.1.0' });
      expect(installPackageFromRegistry).toHaveBeenCalledWith(PKG, expect.any(String), { version: '1.1.0' });
      expect(installedVersion(npmDir)).toBe('1.1.0');
    });

    it('ignores versions above the latest tag and prereleases', async () => {
      registryServes('1.1.0');
      packumentLists('1.1.0', {
        '1.1.0': GOOD_STAMP,
        '1.2.0-beta.1': GOOD_STAMP,
        '1.3.0': GOOD_STAMP,
      });

      await installPlugin(PKG);

      expect(installPackageFromRegistry).toHaveBeenCalledWith(PKG, expect.any(String), { version: '1.1.0' });
    });

    it('downloads nothing when no version passes, and says why for the newest', async () => {
      packumentLists('1.1.0', { '1.0.0': undefined, '1.1.0': undefined });

      const result = await installPlugin(PKG);

      expect(result.success).toBe(false);
      expect(result.error).toBe(
        `Version 1.1.0: ${PKG} has no Quilltap contract stamp in its package.json, so this Quilltap cannot tell which plugin contract it was built for. ` +
          'Its author must publish a build stamped by @quilltap/plugin-sdk (contract 1), which stamps package.json as well as manifest.json.',
      );
      expect(installPackageFromRegistry).not.toHaveBeenCalled();
      expect(installedVersion(npmDir)).toBe('1.0.0');
    });

    it('a newer plugin contract is refused as needing a newer Quilltap', async () => {
      packumentLists('2.0.0', { '2.0.0': { contract: 2, sdkVersion: '2.0.0' } });

      const result = await installPlugin(PKG);

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/built for plugin contract 2; this Quilltap loads contract 1\. Update Quilltap\./);
      expect(installPackageFromRegistry).not.toHaveBeenCalled();
    });

    it('an unreadable packument is an error, and nothing is downloaded', async () => {
      jest.mocked(getPublishedVersions).mockResolvedValue(null);

      const result = await installPlugin(PKG);

      expect(result).toEqual({ success: false, error: `Could not read ${PKG} from the npm registry` });
      expect(installPackageFromRegistry).not.toHaveBeenCalled();
    });
  });

  describe('no silent downgrade (#576)', () => {
    it('keeps a stable version installed above the latest tag, rather than stepping down to latest', async () => {
      installedAt('1.3.0');
      packumentLists('1.2.0', { '1.2.0': GOOD_STAMP, '1.3.0': GOOD_STAMP });

      const result = await installPlugin(PKG);

      expect(result).toMatchObject({ success: true, unchanged: true, version: '1.3.0' });
      expect(installPackageFromRegistry).not.toHaveBeenCalled();
    });

    /** Replace the working install with this version. */
    function installedAt(version: string): void {
      fs.rmSync(path.join(npmDir, PKG), { recursive: true, force: true });
      writePackage(path.join(npmDir, PKG), version);
    }

    it('refuses an install with no version whose newest installable version is older than the installed one', async () => {
      installedAt('1.3.0');
      packumentLists('1.2.0', { '1.1.0': GOOD_STAMP, '1.2.0': GOOD_STAMP, '1.3.0': { contract: 1, sdkVersion: '1.999.0' } });

      const result = await installPlugin(PKG);

      expect(result).toEqual({
        success: false,
        code: 'WOULD_DOWNGRADE',
        installedVersion: '1.3.0',
        version: '1.2.0',
        error:
          `${PKG} 1.3.0 is installed, which is newer than 1.2.0, the newest version this Quilltap can install. ` +
          'Nothing was changed. To install 1.2.0 anyway, ask for that version by number.',
      });
      expect(installPackageFromRegistry).not.toHaveBeenCalled();
      expect(installedVersion(npmDir)).toBe('1.3.0');
    });

    it('still installs an older version asked for by version', async () => {
      installedAt('1.3.0');
      registryServes('1.2.0');

      const result = await installPlugin(PKG, { version: '1.2.0' });

      expect(result).toMatchObject({ success: true, version: '1.2.0' });
      expect(installedVersion(npmDir)).toBe('1.2.0');
    });

    it('changes nothing, and says so, when the installed version already is the newest', async () => {
      installedAt('1.1.0');
      packumentLists('1.1.0', { '1.0.0': GOOD_STAMP, '1.1.0': GOOD_STAMP });

      const result = await installPlugin(PKG);

      expect(result).toEqual({
        success: true,
        unchanged: true,
        version: '1.1.0',
        installedVersion: '1.1.0',
        message: `${PKG} 1.1.0 is already installed, and it is the newest version this Quilltap can install. Nothing was changed.`,
      });
      expect(installPackageFromRegistry).not.toHaveBeenCalled();
      expect(reloadPlugins).not.toHaveBeenCalled();
    });

    it('installs the release over its installed prerelease (#576)', async () => {
      installedAt('1.2.0-beta.1');
      registryServes('1.2.0');
      packumentLists('1.2.0', { '1.1.0': GOOD_STAMP, '1.2.0-beta.1': GOOD_STAMP, '1.2.0': GOOD_STAMP });

      const result = await installPlugin(PKG);

      expect(result).toMatchObject({ success: true, version: '1.2.0' });
      expect(installPackageFromRegistry).toHaveBeenCalledWith(PKG, expect.any(String), { version: '1.2.0' });
    });

    it('does not take a plugin installed at a prerelease back to the stable latest below it', async () => {
      // The installed prerelease is itself on offer, so nothing is newer and nothing changes.
      installedAt('1.2.0-beta.1');
      packumentLists('1.1.0', { '1.1.0': GOOD_STAMP, '1.2.0-beta.1': GOOD_STAMP });

      const result = await installPlugin(PKG);

      expect(result).toMatchObject({ success: true, unchanged: true, version: '1.2.0-beta.1' });
      expect(installPackageFromRegistry).not.toHaveBeenCalled();
    });
  });

  describe('an uninstall during an install (#608)', () => {
    it('waits for the install to settle before it touches the plugin folder', async () => {
      packumentLists('1.1.0', { '1.1.0': GOOD_STAMP });
      let releaseDownload!: () => void;
      const downloadHeld = new Promise<void>((resolve) => { releaseDownload = resolve; });
      let downloadStarted!: () => void;
      const started = new Promise<void>((resolve) => { downloadStarted = resolve; });
      jest.mocked(installPackageFromRegistry).mockImplementation(async (_name: string, targetDir: string) => {
        downloadStarted();
        await downloadHeld;
        writePackage(targetDir, '1.1.0');
        return { success: true, version: '1.1.0' };
      });

      const order: string[] = [];
      const install = installPlugin(PKG).then((r) => { order.push('install settled'); return r; });
      await started;
      const uninstall = uninstallPlugin(PKG).then((r) => { order.push('uninstall settled'); return r; });

      // Let the uninstall run as far as it can: it must not have removed anything.
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(order).toEqual([]);
      expect(installedVersion(npmDir)).toBe('1.0.0');

      releaseDownload();
      const [installed, uninstalled] = await Promise.all([install, uninstall]);

      expect(installed.success).toBe(true);
      expect(uninstalled).toEqual({ success: true });
      expect(order).toEqual(['install settled', 'uninstall settled']);
      // The uninstall ran after the install's swap, so nothing is left behind.
      expect(fs.existsSync(path.join(npmDir, PKG))).toBe(false);
      expect(fs.existsSync(path.join(npmDir, '.previous', PKG))).toBe(false);
    });
  });

  describe('the installed listing', () => {
    it('lists a stamped npm plugin', async () => {
      const listed = await getInstalledPlugins('site');

      expect(listed).toEqual([expect.objectContaining({ name: PKG, version: '1.0.0', source: 'site' })]);
      expect(listed[0].loadError).toBeUndefined();
    });

    it('still lists an unstamped npm plugin, with the rebuild message, so a rebuilt version can be offered', async () => {
      fs.rmSync(path.join(npmDir, PKG), { recursive: true, force: true });
      const { contract: _c, sdkVersion: _s, ...unstamped } = manifestFor('1.0.0');
      writePackage(path.join(npmDir, PKG), '1.0.0', { manifest: { ...unstamped, compatibility: { quilltapVersion: '>=1.0.0' } } });

      const listed = await getInstalledPlugins('site');

      expect(listed).toEqual([
        expect.objectContaining({
          name: PKG,
          version: '1.0.0',
          source: 'site',
          manifest: expect.objectContaining({ name: PKG, title: 'Staged Fixture' }),
          loadError: `${PKG} was built for an older Quilltap plugin contract. Rebuild it against @quilltap/plugin-sdk (contract 1).`,
        }),
      ]);
    });
  });

  describe('registry.json as a JSON store (S15.P11)', () => {
    it('sets aside non-JSON registry.json and succeeds on install', async () => {
      const registryPath = path.join(npmDir, 'registry.json');
      fs.writeFileSync(registryPath, '{ not valid json', 'utf-8');
      registryServes('1.1.0');

      const result = await installPlugin(PKG);

      expect(result.success).toBe(true);
      const damaged = fs.readdirSync(npmDir).filter((name) => name.startsWith('registry.json.damaged-'));
      expect(damaged).toHaveLength(1);
      expect(fs.readFileSync(path.join(npmDir, damaged[0]), 'utf-8')).toBe('{ not valid json');
      const registry = JSON.parse(fs.readFileSync(registryPath, 'utf-8'));
      expect(registry.plugins).toEqual([expect.objectContaining({ name: PKG, version: '1.1.0', source: 'npm' })]);
    });

    it('succeeds on install when registry.json holds {}', async () => {
      fs.writeFileSync(path.join(npmDir, 'registry.json'), '{}', 'utf-8');
      registryServes('1.1.0');

      const result = await installPlugin(PKG);

      expect(result.success).toBe(true);
      expect(installedVersion(npmDir)).toBe('1.1.0');
    });

    it('succeeds on install and logs a warning when registry.json is a directory', async () => {
      fs.mkdirSync(path.join(npmDir, 'registry.json'));
      registryServes('1.1.0');

      const result = await installPlugin(PKG);

      expect(result.success).toBe(true);
      expect(installedVersion(npmDir)).toBe('1.1.0');
      const { logger } = jest.requireMock('@/lib/logger') as { logger: { warn: jest.Mock } };
      expect(logger.warn).toHaveBeenCalledWith(
        'Could not update installed plugins registry',
        expect.objectContaining({
          context: 'PluginInstaller.updateRegistry',
          plugin: PKG,
        }),
      );
    });

    it('lists both installed plugins when registry.json holds {}', async () => {
      fs.writeFileSync(path.join(npmDir, 'registry.json'), '{}', 'utf-8');
      const secondPkg = 'qtap-plugin-second-fixture';
      const secondDir = path.join(npmDir, secondPkg, 'node_modules', secondPkg);
      fs.mkdirSync(secondDir, { recursive: true });
      fs.writeFileSync(path.join(secondDir, 'package.json'), JSON.stringify(stampPackageJson({ name: secondPkg, version: '1.0.0', main: 'index.js' })));
      fs.writeFileSync(path.join(secondDir, 'manifest.json'), JSON.stringify(manifestFor('1.0.0', { name: secondPkg, title: 'Second Fixture' })));
      fs.writeFileSync(path.join(secondDir, 'index.js'), 'module.exports = {};\n');

      const listed = await getInstalledPlugins('site');

      expect(listed.map((p) => p.name).sort()).toEqual([secondPkg, PKG].sort());
    });

    it('succeeds on uninstall and removes the plugin folder when registry.json is a directory', async () => {
      fs.mkdirSync(path.join(npmDir, 'registry.json'));

      const result = await uninstallPlugin(PKG);

      expect(result.success).toBe(true);
      expect(fs.existsSync(path.join(npmDir, PKG))).toBe(false);
    });

    it('succeeds on uninstall when registry.json holds {}', async () => {
      // Before the store, `registry.plugins.length` threw here and the
      // uninstall was reported as failed with the folder already gone.
      fs.writeFileSync(path.join(npmDir, 'registry.json'), '{}', 'utf-8');

      const result = await uninstallPlugin(PKG);

      expect(result.success).toBe(true);
      expect(fs.existsSync(path.join(npmDir, PKG))).toBe(false);
    });

    it('preserves unknown fields on existing rows when installing another plugin', async () => {
      const registryPath = path.join(npmDir, 'registry.json');
      fs.writeFileSync(
        registryPath,
        JSON.stringify({
          plugins: [{ name: 'qtap-plugin-other', version: '2.0.0', futureField: 'keep-me' }],
        }),
        'utf-8',
      );
      registryServes('1.1.0');

      const result = await installPlugin(PKG);

      expect(result.success).toBe(true);
      const registry = JSON.parse(fs.readFileSync(registryPath, 'utf-8'));
      const other = registry.plugins.find((p: { name: string }) => p.name === 'qtap-plugin-other');
      expect(other).toMatchObject({ name: 'qtap-plugin-other', version: '2.0.0', futureField: 'keep-me' });
    });

    it('does not rewrite registry.json when uninstalling a plugin that has no row', async () => {
      const registryPath = path.join(npmDir, 'registry.json');
      fs.writeFileSync(
        registryPath,
        JSON.stringify({ plugins: [{ name: 'qtap-plugin-other', version: '1.0.0', installedAt: '2026-01-01T00:00:00.000Z', source: 'npm' }] }),
        'utf-8',
      );
      const oldTime = new Date('2026-01-01T00:00:00.000Z');
      fs.utimesSync(registryPath, oldTime, oldTime);

      const result = await uninstallPlugin(PKG);

      expect(result.success).toBe(true);
      expect(fs.statSync(registryPath).mtimeMs).toBe(oldTime.getTime());
    });
  });

  describe('recovery during a plugin download (#1454)', () => {
    it('keeps the staging folder and finishes the install when recoverInterruptedPluginInstalls runs mid-download', async () => {
      packumentLists('1.1.0', { '1.1.0': GOOD_STAMP });
      jest.mocked(installPackageFromRegistry).mockImplementation(async (_name: string, targetDir: string) => {
        writePackage(targetDir, '1.1.0');
        // A reload triggered for another reason runs recovery while this download is still in .staging.
        await recoverInterruptedPluginInstalls(npmDir);
        expect(fs.existsSync(targetDir)).toBe(true);
        return { success: true, version: '1.1.0' };
      });
      jest.mocked(reloadPlugins).mockResolvedValue(okReload());

      const result = await installPlugin(PKG);

      expect(result.success).toBe(true);
      expect(installedVersion(npmDir)).toBe('1.1.0');
    });
  });

  describe('error classification by error type, not message text (#1468)', () => {
    const TIMEOUT_NAMED_PKG = 'qtap-plugin-timeout-tools';

    it('reports the real error message when an install of a plugin named with "timeout" fails with an ordinary error', async () => {
      jest
        .mocked(installPackageFromRegistry)
        .mockRejectedValueOnce(new Error(`Download failed for ${TIMEOUT_NAMED_PKG}: 404 Not Found`));

      const result = await installPlugin(TIMEOUT_NAMED_PKG);

      expect(result.success).toBe(false);
      expect(result.error).toBe(`Download failed for ${TIMEOUT_NAMED_PKG}: 404 Not Found`);
      expect(result.error).not.toMatch(/timed out/i);
    });

    it('reports the busy message when a plugin named with "timeout" meets a held swap lock', async () => {
      const lockPath = path.join(npmDir, '.locks', `${TIMEOUT_NAMED_PKG}.lock`);
      fs.mkdirSync(path.dirname(lockPath), { recursive: true });
      const now = new Date().toISOString();
      fs.writeFileSync(
        lockPath,
        JSON.stringify({ pid: process.ppid, hostname: os.hostname(), startedAt: now, lastHeartbeat: now }),
        'utf-8',
      );

      const result = await installPlugin(TIMEOUT_NAMED_PKG);

      expect(result.success).toBe(false);
      expect(result.error).toMatch(new RegExp(`Another install or removal of "${TIMEOUT_NAMED_PKG}" is under way`));
    });

    it('still reports a real timeout error as "Installation timed out"', async () => {
      const timedOut = Object.assign(new Error('connect ETIMEDOUT 104.16.0.0:443'), { code: 'ETIMEDOUT' });
      jest.mocked(installPackageFromRegistry).mockRejectedValueOnce(timedOut);

      const result = await installPlugin(PKG);

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/^Installation timed out/);
    });

    it('reports a SafeFetchError TIMEOUT as "Installation timed out"', async () => {
      jest
        .mocked(installPackageFromRegistry)
        .mockRejectedValueOnce(new SafeFetchError('TIMEOUT', 'Request timed out or was aborted (registry.npmjs.org)'));

      const result = await installPlugin(PKG);

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/^Installation timed out/);
    });

    it('still reports a real ENOTFOUND error as "Could not reach npm registry"', async () => {
      const notFound = Object.assign(new Error('getaddrinfo ENOTFOUND registry.npmjs.org'), { code: 'ENOTFOUND' });
      jest.mocked(installPackageFromRegistry).mockRejectedValueOnce(notFound);

      const result = await installPlugin(PKG);

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/^Could not reach npm registry/);
    });
  });
});
