/**
 * Local development plugins (#478): `<data>/plugins/dev/` is scanned, and a
 * symlink there to a plugin's build folder is followed. A symlink anywhere
 * else is still skipped. A plugin found in the dev folder is reported as
 * `linked` (no Uninstall button), however its package.json is named.
 *
 * @jest-environment node
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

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
  getDevPluginsDir: jest.fn(),
}));

import { stampManifest } from '@quilltap/plugin-sdk';
import * as paths from '@/lib/paths';
import { scanPlugins, loadPlugin } from '@/lib/plugins/manifest-loader';

/** A contract-1 manifest, stamped as a plugin's build stamps it. */
function manifestFor(name: string): Record<string, unknown> {
  return { ...stampManifest({
    name,
    title: 'Dev Link Fixture',
    description: 'A fixture plugin linked into the dev folder',
    version: '0.1.0',
    author: { name: 'Test Author' },
    license: 'MIT',
    capabilities: ['TOOL_PROVIDER'],
    category: 'TOOLS',
    main: 'index.js',
  }) };
}

/** A contract-0 manifest: no stamp, a `compatibility` range. */
function unstampedManifestFor(name: string): Record<string, unknown> {
  const { contract: _contract, sdkVersion: _sdkVersion, ...rest } = manifestFor(name);
  return { ...rest, compatibility: { quilltapVersion: '>=1.0.0' } };
}

/** Write a built plugin folder (manifest, package.json, main file). */
function writeBuild(dir: string, name: string, manifest: Record<string, unknown> = manifestFor(name)): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version: '0.1.0', main: 'index.js' }));
  fs.writeFileSync(path.join(dir, 'index.js'), 'module.exports = {};\n');
}

let root: string;
let npmDir: string;
let devDir: string;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qt-dev-plugins-')));
  npmDir = path.join(root, 'data', 'plugins', 'npm');
  devDir = path.join(root, 'data', 'plugins', 'dev');
  fs.mkdirSync(npmDir, { recursive: true });
  fs.mkdirSync(devDir, { recursive: true });
  jest.mocked(paths.getNpmPluginsDir).mockReturnValue(npmDir);
  (paths as unknown as { getDevPluginsDir: jest.Mock }).getDevPluginsDir.mockReturnValue(devDir);
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('the dev plugin folder (#478)', () => {
  it('finds a plugin symlinked into <data>/plugins/dev/', async () => {
    const build = path.join(root, 'src', 'qtap-plugin-devlink');
    writeBuild(build, 'qtap-plugin-devlink');
    fs.symlinkSync(build, path.join(devDir, 'qtap-plugin-devlink'), 'dir');

    const result = await scanPlugins();
    const found = result.plugins.find((p) => p.manifest.name === 'qtap-plugin-devlink');

    expect(found).toBeDefined();
    expect(found?.pluginPath).toBe(path.join(devDir, 'qtap-plugin-devlink'));
    expect(found?.source).toBe('linked');
    expect(result.errors.filter((e) => e.pluginName === 'qtap-plugin-devlink')).toEqual([]);
  });

  it('finds a plugin copied (not linked) into the dev folder', async () => {
    writeBuild(path.join(devDir, 'qtap-plugin-devcopy'), 'qtap-plugin-devcopy');

    const result = await scanPlugins();

    expect(result.plugins.map((p) => p.manifest.name)).toContain('qtap-plugin-devcopy');
  });

  it('loads a dev-folder plugin by name', async () => {
    const build = path.join(root, 'src', 'qtap-plugin-devlink');
    writeBuild(build, 'qtap-plugin-devlink');
    fs.symlinkSync(build, path.join(devDir, 'qtap-plugin-devlink'), 'dir');

    const loaded = await loadPlugin('qtap-plugin-devlink');

    expect(loaded?.manifest.name).toBe('qtap-plugin-devlink');
    expect(loaded?.source).toBe('linked');
  });

  it('skips a dangling symlink in the dev folder without failing the scan', async () => {
    fs.symlinkSync(path.join(root, 'missing'), path.join(devDir, 'qtap-plugin-gone'), 'dir');
    writeBuild(path.join(devDir, 'qtap-plugin-devcopy'), 'qtap-plugin-devcopy');

    const result = await scanPlugins();
    const names = result.plugins.map((p) => p.manifest.name);

    expect(names).toContain('qtap-plugin-devcopy');
    expect(names).not.toContain('qtap-plugin-gone');
  });

  it('does not follow a symlink in any other scanned folder', async () => {
    const build = path.join(root, 'src', 'qtap-plugin-npmlink');
    writeBuild(build, 'qtap-plugin-npmlink');
    fs.symlinkSync(build, path.join(npmDir, 'qtap-plugin-npmlink'), 'dir');

    const result = await scanPlugins();

    expect(result.plugins.map((p) => p.manifest.name)).not.toContain('qtap-plugin-npmlink');
  });

  it('refuses an unstamped (contract-0) plugin in the dev folder with the rebuild message', async () => {
    const build = path.join(root, 'src', 'qtap-plugin-oldbuild');
    writeBuild(build, 'qtap-plugin-oldbuild', unstampedManifestFor('qtap-plugin-oldbuild'));
    fs.symlinkSync(build, path.join(devDir, 'qtap-plugin-oldbuild'), 'dir');

    const result = await scanPlugins();

    expect(result.plugins.map((p) => p.manifest.name)).not.toContain('qtap-plugin-oldbuild');
    const refused = result.errors.find((e) => e.pluginName === 'qtap-plugin-oldbuild');
    expect(refused?.source).toBe('linked');
    expect(refused?.error).toBe(
      'qtap-plugin-oldbuild was built for an older Quilltap plugin contract. Rebuild it against @quilltap/plugin-sdk (contract 1).',
    );
    expect(refused?.details).toEqual({ code: 'CONTRACT_MISSING' });
  });

  it('refuses an unstamped npm plugin, naming its package', async () => {
    writeBuild(
      path.join(npmDir, '@acme--qtap-plugin-old', 'node_modules', '@acme', 'qtap-plugin-old'),
      '@acme/qtap-plugin-old',
      unstampedManifestFor('@acme/qtap-plugin-old'),
    );

    const result = await scanPlugins();

    expect(result.plugins.map((p) => p.manifest.name)).not.toContain('@acme/qtap-plugin-old');
    const refused = result.errors.find((e) => e.pluginName === '@acme--qtap-plugin-old');
    expect(refused).toEqual(expect.objectContaining({
      source: 'npm',
      packageName: '@acme/qtap-plugin-old',
      details: { code: 'CONTRACT_MISSING' },
    }));
    expect(refused?.error).toContain('Rebuild it against @quilltap/plugin-sdk (contract 1)');
  });
});
