/**
 * migrate-user-plugins-to-site-v1 (#748): a plugin whose copy fails part-way is not left
 * half-copied and taken for done; the next run copies it whole.
 *
 * Guards: migrations/scripts/migrate-user-plugins-to-site.ts
 */

import path from 'path';
import fs from 'fs';
import os from 'os';
import type { Migration } from '../../../migrations/types';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('@/lib/paths', () => ({
  getNpmPluginsDir: jest.fn(() => (global as Record<string, unknown>).__testNpmPluginsDir as string),
}));

const PLUGIN = 'qtap-plugin-lantern';

let tmpDir: string;
let cwd: string;
let cwdSpy: jest.SpyInstance;

/** Both migrations read `process.cwd()` when their module loads, so load them after it is set. */
function load(file: string, exportName: string): Migration {
  let migration: Migration | undefined;
  jest.isolateModules(() => {
    migration = require(`../../../migrations/scripts/${file}`)[exportName];
  });
  return migration!;
}

function writePlugin(dir: string): void {
  fs.mkdirSync(path.join(dir, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), '{"name":"qtap-plugin-lantern"}');
  fs.writeFileSync(path.join(dir, 'dist', 'index.js'), 'module.exports = {};');
}

/** Make the copy of one file fail, once. */
function failCopyOnce(fileName: string): jest.SpyInstance {
  const real = fs.copyFileSync;
  let failed = false;
  return jest.spyOn(fs, 'copyFileSync').mockImplementation(((src: fs.PathLike, dest: fs.PathLike, mode?: number) => {
    if (!failed && String(src).endsWith(fileName)) {
      failed = true;
      throw new Error('ENOSPC: no space left on device');
    }
    return real(src, dest, mode);
  }) as typeof fs.copyFileSync);
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-dirs-'));
  cwd = path.join(tmpDir, 'app');
  fs.mkdirSync(cwd);
  (global as Record<string, unknown>).__testNpmPluginsDir = path.join(tmpDir, 'data', 'plugins', 'npm');
  cwdSpy = jest.spyOn(process, 'cwd').mockReturnValue(cwd);
});

afterEach(() => {
  jest.restoreAllMocks();
  cwdSpy.mockRestore();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('migrate-user-plugins-to-site-v1', () => {
  const source = () => path.join(cwd, 'plugins', 'users', 'user-1', PLUGIN);
  const target = () => path.join(cwd, 'plugins', 'site', PLUGIN);

  it('copies a plugin whole', async () => {
    writePlugin(source());
    const migration = load('migrate-user-plugins-to-site', 'migrateUserPluginsToSiteMigration');

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(fs.existsSync(path.join(target(), 'dist', 'index.js'))).toBe(true);
    expect(fs.readdirSync(path.join(cwd, 'plugins', 'site')).filter((n) => n.startsWith('.incoming-'))).toEqual([]);
  });

  it('leaves no partial plugin behind when a file fails, and copies it whole on the next run', async () => {
    writePlugin(source());
    const migration = load('migrate-user-plugins-to-site', 'migrateUserPluginsToSiteMigration');
    const copy = failCopyOnce('index.js');

    const first = await migration.run();

    expect(migration.resumable).toBe(true);
    expect(first.success).toBe(false);
    expect(fs.existsSync(target())).toBe(false);
    expect(fs.readdirSync(path.join(cwd, 'plugins', 'site'))).toEqual([]);

    copy.mockRestore();
    const second = await migration.run();

    expect(second.success).toBe(true);
    expect(second.itemsAffected).toBe(1);
    expect(fs.existsSync(path.join(target(), 'manifest.json'))).toBe(true);
    expect(fs.existsSync(path.join(target(), 'dist', 'index.js'))).toBe(true);
  });

  it('reports a failure, rather than throwing, when the site directory cannot be made', async () => {
    writePlugin(source());
    // A file where the site directory must go.
    fs.writeFileSync(path.join(cwd, 'plugins', 'site'), 'in the way');
    const migration = load('migrate-user-plugins-to-site', 'migrateUserPluginsToSiteMigration');

    const result = await migration.run();

    expect(result.success).toBe(false);
    expect(result.error).toBeDefined();
  });
});
