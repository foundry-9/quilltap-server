/**
 * Local development plugins (#478): `<data>/plugins/dev/` is scanned, and a
 * symlink there to a plugin's build folder is followed. A symlink anywhere
 * else is still skipped. A plugin found in the dev folder is reported as
 * `manual` (no Uninstall button), however its package.json is named.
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

import * as paths from '@/lib/paths';
import { scanPlugins, loadPlugin } from '@/lib/plugins/manifest-loader';

function manifestFor(name: string): Record<string, unknown> {
  return {
    name,
    title: 'Dev Link Fixture',
    description: 'A fixture plugin linked into the dev folder',
    version: '0.1.0',
    author: { name: 'Test Author' },
    license: 'MIT',
    compatibility: { quilltapVersion: '>=1.0.0' },
    capabilities: ['TOOL_PROVIDER'],
    category: 'TOOLS',
    main: 'index.js',
  };
}

/** Write a built plugin folder (manifest, package.json, main file). */
function writeBuild(dir: string, name: string): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifestFor(name)));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version: '0.1.0', main: 'index.js' }));
  fs.writeFileSync(path.join(dir, 'index.js'), 'module.exports = {};\n');
}

let root: string;
let npmDir: string;
let devDir: string;
let legacyDir: string;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qt-dev-plugins-')));
  npmDir = path.join(root, 'data', 'plugins', 'npm');
  devDir = path.join(root, 'data', 'plugins', 'dev');
  legacyDir = path.join(root, 'legacy-plugins');
  fs.mkdirSync(npmDir, { recursive: true });
  fs.mkdirSync(devDir, { recursive: true });
  fs.mkdirSync(legacyDir, { recursive: true });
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

    const result = await scanPlugins(legacyDir);
    const found = result.plugins.find((p) => p.manifest.name === 'qtap-plugin-devlink');

    expect(found).toBeDefined();
    expect(found?.pluginPath).toBe(path.join(devDir, 'qtap-plugin-devlink'));
    expect(found?.source).toBe('manual');
    expect(result.errors.filter((e) => e.pluginName === 'qtap-plugin-devlink')).toEqual([]);
  });

  it('finds a plugin copied (not linked) into the dev folder', async () => {
    writeBuild(path.join(devDir, 'qtap-plugin-devcopy'), 'qtap-plugin-devcopy');

    const result = await scanPlugins(legacyDir);

    expect(result.plugins.map((p) => p.manifest.name)).toContain('qtap-plugin-devcopy');
  });

  it('loads a dev-folder plugin by name', async () => {
    const build = path.join(root, 'src', 'qtap-plugin-devlink');
    writeBuild(build, 'qtap-plugin-devlink');
    fs.symlinkSync(build, path.join(devDir, 'qtap-plugin-devlink'), 'dir');

    const loaded = await loadPlugin('qtap-plugin-devlink', legacyDir);

    expect(loaded?.manifest.name).toBe('qtap-plugin-devlink');
    expect(loaded?.source).toBe('manual');
  });

  it('skips a dangling symlink in the dev folder without failing the scan', async () => {
    fs.symlinkSync(path.join(root, 'missing'), path.join(devDir, 'qtap-plugin-gone'), 'dir');
    writeBuild(path.join(devDir, 'qtap-plugin-devcopy'), 'qtap-plugin-devcopy');

    const result = await scanPlugins(legacyDir);
    const names = result.plugins.map((p) => p.manifest.name);

    expect(names).toContain('qtap-plugin-devcopy');
    expect(names).not.toContain('qtap-plugin-gone');
  });

  it('does not follow a symlink in any other scanned folder', async () => {
    const build = path.join(root, 'src', 'qtap-plugin-npmlink');
    writeBuild(build, 'qtap-plugin-npmlink');
    fs.symlinkSync(build, path.join(npmDir, 'qtap-plugin-npmlink'), 'dir');

    const result = await scanPlugins(legacyDir);

    expect(result.plugins.map((p) => p.manifest.name)).not.toContain('qtap-plugin-npmlink');
  });
});
