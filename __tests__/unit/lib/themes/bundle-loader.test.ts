/**
 * Theme Bundle Loader Tests
 *
 * .qtap-theme validation, installation, uninstall and loading for version 2
 * bundles; the refusal of a version 1 bundle at install and at load; symbolic
 * links in an archive; and a malformed themes-index.json.
 */

import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { execFileSync } from 'node:child_process';

const mockThemesDir = path.join(os.tmpdir(), `qtap-test-themes-${process.pid}-${Date.now()}`);

jest.mock('@/lib/paths', () => ({
  ...jest.requireActual('@/lib/paths'),
  getThemesDir: () => mockThemesDir,
}));

jest.mock('@/lib/logger', () => {
  const log = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  return { logger: { ...log, child: () => log } };
});

jest.mock('@/lib/utils/sleep', () => {
  const actual = jest.requireActual('@/lib/utils/sleep');
  return {
    ...actual,
    sleep: jest.fn(async () => undefined),
  };
});

jest.mock('@/lib/database/backends/sqlite/instance-lock-core', () => {
  const actual = jest.requireActual('@/lib/database/backends/sqlite/instance-lock-core');
  return {
    ...actual,
    pidLooksLikeNode: jest.fn((...args: unknown[]) => actual.pidLooksLikeNode(...args)),
  };
});

jest.mock('@/lib/process/runtime', () => {
  const actual = jest.requireActual('@/lib/process/runtime');
  return {
    ...actual,
    isJobChild: jest.fn(() => false),
  };
});

const mockSafeFetch = jest.fn();
jest.mock('@/lib/net/safe-fetch', () => ({
  safeFetch: (...args: unknown[]) => mockSafeFetch(...args),
  SafeFetchError: class SafeFetchError extends Error {
    code = 'X';
  },
}));

import {
  validateThemeBundle,
  installThemeBundle,
  installThemeBundleFromUrl,
  uninstallThemeBundle,
  loadInstalledBundles,
  recoverInterruptedThemeInstalls,
  resetThemeSwapRecoveryForTest,
} from '@/lib/themes/bundle-loader';
import { themeIndexStore } from '@/lib/themes/theme-files';
import { isJobChild } from '@/lib/process/runtime';
import { safeValidateQtapThemeManifest } from '@/lib/themes/types';
import { earlierThemeMessage } from '@/lib/themes/refused';

const REPO_ROOT = path.resolve(__dirname, '../../../..');
const V1_FIXTURE = path.join(REPO_ROOT, '__tests__/fixtures/themes/v1-sample');

const VALID_MANIFEST = {
  format: 'qtap-theme' as const,
  formatVersion: 2 as const,
  id: 'test-theme',
  name: 'Test Theme',
  description: 'A test theme',
  version: '1.0.0',
  author: 'Test Author',
  supportsDarkMode: true,
  tags: ['test'],
  tokensPath: 'tokens.json',
};

const VALID_TOKENS = {
  primitives: {},
  tokens: { '--theme-primary': { value: '#3b82f6', dark: '#60a5fa' } },
  choices: {},
};

function zip(dir: string, out: string, args: string[] = ['-r', '-q']) {
  execFileSync('zip', [...args, out, '.'], { cwd: dir, stdio: 'pipe' });
}

async function writeBundleDir(
  dir: string,
  manifest: Record<string, unknown> = VALID_MANIFEST,
  extraFiles: Record<string, string> = {}
): Promise<string> {
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'theme.json'), JSON.stringify(manifest, null, 2));
  await fs.writeFile(path.join(dir, 'tokens.json'), JSON.stringify(VALID_TOKENS, null, 2));
  for (const [name, content] of Object.entries(extraFiles)) {
    const filePath = path.join(dir, name);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, content);
  }
  return dir;
}

async function createTestBundle(
  tempDir: string,
  manifest: Record<string, unknown> = VALID_MANIFEST,
  extraFiles?: Record<string, string>
): Promise<string> {
  const bundleDir = await writeBundleDir(path.join(tempDir, 'bundle-source'), manifest, extraFiles);
  const zipPath = path.join(tempDir, 'test.qtap-theme');
  zip(bundleDir, zipPath);
  return zipPath;
}

async function exists(p: string): Promise<boolean> {
  return fs.access(p).then(() => true, () => false);
}

describe('Theme Bundle Loader', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'qtap-bundle-test-'));
    await fs.rm(mockThemesDir, { recursive: true, force: true });
    await fs.mkdir(mockThemesDir, { recursive: true });
    mockSafeFetch.mockReset();
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await fs.rm(tempDir, { recursive: true, force: true });
    await fs.rm(mockThemesDir, { recursive: true, force: true });
  });

  describe('validateThemeBundle', () => {
    test('validates a valid bundle', async () => {
      const result = await validateThemeBundle(await createTestBundle(tempDir));
      expect(result.errors).toEqual([]);
      expect(result.valid).toBe(true);
      expect(result.manifest?.id).toBe('test-theme');
      expect(result.refused).toBeUndefined();
    });

    test('rejects bundle without theme.json', async () => {
      const bundleDir = path.join(tempDir, 'no-manifest');
      await fs.mkdir(bundleDir, { recursive: true });
      await fs.writeFile(path.join(bundleDir, 'styles.css'), 'body {}');
      const zipPath = path.join(tempDir, 'bad.qtap-theme');
      zip(bundleDir, zipPath);

      const result = await validateThemeBundle(zipPath);
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.includes('theme.json'))).toBe(true);
    });

    test('rejects bundle with blocked file types', async () => {
      const zipPath = await createTestBundle(tempDir, VALID_MANIFEST, { 'malicious.js': 'alert("xss")' });
      const result = await validateThemeBundle(zipPath);
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.includes('.js'))).toBe(true);
    });

    test('rejects invalid manifest', async () => {
      const result = await validateThemeBundle(await createTestBundle(tempDir, { ...VALID_MANIFEST, format: 'wrong' }));
      expect(result.valid).toBe(false);
    });

    test('rejects non-zip file', async () => {
      const fakePath = path.join(tempDir, 'not-a-zip.qtap-theme');
      await fs.writeFile(fakePath, 'this is not a zip file');
      const result = await validateThemeBundle(fakePath);
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.includes('Invalid zip'))).toBe(true);
    });

    test('refuses a symbolic link inside the archive', async () => {
      const bundleDir = await writeBundleDir(path.join(tempDir, 'linked'));
      await fs.symlink('/etc/hosts', path.join(bundleDir, 'hosts.txt'));
      const zipPath = path.join(tempDir, 'linked.qtap-theme');
      // --symlinks stores the link itself rather than the file it points at.
      zip(bundleDir, zipPath, ['-r', '-q', '--symlinks']);

      const result = await validateThemeBundle(zipPath);
      expect(result.valid).toBe(false);
      expect(result.errors).toContain('Symbolic links are not allowed in theme bundles: hosts.txt');

      const install = await installThemeBundle(zipPath);
      expect(install.success).toBe(false);
      expect(await exists(path.join(mockThemesDir, 'test-theme'))).toBe(false);
    });
  });

  describe('a version 1 bundle', () => {
    test('is refused at validation with the earlier-theme message', async () => {
      const zipPath = path.join(tempDir, 'v1-sample.qtap-theme');
      zip(V1_FIXTURE, zipPath);
      const result = await validateThemeBundle(zipPath);
      expect(result.valid).toBe(false);
      expect(result.refused).toMatchObject({
        id: 'v1-sample',
        name: 'Version 1 Sample',
        reason: 'earlier-format',
        source: 'bundle',
      });
      expect(result.errors).toEqual([earlierThemeMessage('Version 1 Sample')]);
    });

    test('is refused at install before anything is written', async () => {
      const zipPath = path.join(tempDir, 'v1-sample.qtap-theme');
      zip(V1_FIXTURE, zipPath);
      const result = await installThemeBundle(zipPath);
      expect(result.success).toBe(false);
      expect(result.refused?.id).toBe('v1-sample');
      expect(result.error).toBe(earlierThemeMessage('Version 1 Sample'));
      expect(await exists(path.join(mockThemesDir, 'v1-sample'))).toBe(false);
      expect(await exists(path.join(mockThemesDir, 'themes-index.json'))).toBe(false);
    });

    test('found among the installed themes is recorded as refused, never loaded, and left on disk', async () => {
      await fs.cp(V1_FIXTURE, path.join(mockThemesDir, 'v1-sample'), { recursive: true });
      await installThemeBundle(await createTestBundle(tempDir));

      const set = await loadInstalledBundles();
      expect(set.loaded.map(b => b.manifest.id)).toEqual(['test-theme']);
      expect(set.refused).toEqual([
        expect.objectContaining({ id: 'v1-sample', reason: 'earlier-format', source: 'bundle' }),
      ]);
      expect(await exists(path.join(mockThemesDir, 'v1-sample', 'theme.json'))).toBe(true);
    });

    test('is refused by the manifest schema', () => {
      const result = safeValidateQtapThemeManifest({ ...VALID_MANIFEST, formatVersion: 1 });
      expect(result.success).toBe(false);
    });
  });

  describe('installThemeBundle', () => {
    test('installs a valid bundle', async () => {
      const result = await installThemeBundle(await createTestBundle(tempDir));
      expect(result).toMatchObject({ success: true, themeId: 'test-theme', version: '1.0.0' });

      const themeJson = await fs.readFile(path.join(mockThemesDir, 'test-theme', 'theme.json'), 'utf-8');
      expect(JSON.parse(themeJson).id).toBe('test-theme');

      const index = JSON.parse(await fs.readFile(path.join(mockThemesDir, 'themes-index.json'), 'utf-8'));
      expect(index.themes).toHaveLength(1);
      expect(index.themes[0].id).toBe('test-theme');
    });
  });

  describe('uninstallThemeBundle', () => {
    test('uninstalls an installed bundle', async () => {
      await installThemeBundle(await createTestBundle(tempDir));
      const result = await uninstallThemeBundle('test-theme');
      expect(result).toEqual({ success: true, themeId: "test-theme" });
      expect(result.success).toBe(true);
      expect(await exists(path.join(mockThemesDir, 'test-theme'))).toBe(false);

      const index = JSON.parse(await fs.readFile(path.join(mockThemesDir, 'themes-index.json'), 'utf-8'));
      expect(index.themes).toHaveLength(0);
    });

    test('uninstalls a refused version 1 bundle', async () => {
      await fs.cp(V1_FIXTURE, path.join(mockThemesDir, 'v1-sample'), { recursive: true });
      const result = await uninstallThemeBundle('v1-sample');
      expect(result.success).toBe(true);
      expect(await exists(path.join(mockThemesDir, 'v1-sample'))).toBe(false);
    });

    test('returns error for non-existent theme', async () => {
      const result = await uninstallThemeBundle('non-existent');
      expect(result.success).toBe(false);
      expect(result.error).toContain('not found');
    });
  });

  describe('loadInstalledBundles', () => {
    test('loads and compiles installed bundles', async () => {
      await installThemeBundle(await createTestBundle(tempDir));
      const { loaded, refused } = await loadInstalledBundles();
      expect(refused).toEqual([]);
      expect(loaded).toHaveLength(1);
      expect(loaded[0].manifest.id).toBe('test-theme');
      expect(loaded[0].compiled.css.tokens).toContain('--theme-primary: #3b82f6');
    });

    test('returns nothing when no themes are installed', async () => {
      expect(await loadInstalledBundles()).toEqual({ loaded: [], refused: [] });
    });
  });

  describe('themes-index.json', () => {
    test.each([
      ['not JSON', '{ this is not json'],
      ['not an index', JSON.stringify({ version: 1, themes: [{ id: 42 }] })],
    ])('is rebuilt from the installed bundles when it is %s', async (_label, content) => {
      await installThemeBundle(await createTestBundle(tempDir));
      await fs.writeFile(path.join(mockThemesDir, 'themes-index.json'), content);

      const index = await themeIndexStore(mockThemesDir).read();
      expect(index.themes.map(t => t.id)).toEqual(['test-theme']);
      const written = JSON.parse(await fs.readFile(path.join(mockThemesDir, 'themes-index.json'), 'utf-8'));
      expect(written.themes.map((t: { id: string }) => t.id)).toEqual(['test-theme']);
    });
  });

  describe('Zod schema validation', () => {
    test('validates QtapThemeManifest schema', () => {
      expect(safeValidateQtapThemeManifest(VALID_MANIFEST).success).toBe(true);
    });

    test('rejects invalid theme ID format', () => {
      expect(safeValidateQtapThemeManifest({ ...VALID_MANIFEST, id: 'Invalid ID!' }).success).toBe(false);
    });
  });

  describe('staged install, uninstall, locking, and recovery (S15.P10)', () => {
    const mossManifest = (version: string) => ({
      ...VALID_MANIFEST,
      id: 'moss',
      name: 'Moss',
      version,
    });

    const fernManifest = (version: string) => ({
      ...VALID_MANIFEST,
      id: 'fern',
      name: 'Fern',
      version,
    });

    test('leaves 1.0.0 intact on disk and in the index when unpacking 2.0.0 fails after the first file', async () => {
      const v1Zip = await createTestBundle(
        path.join(tempDir, 'v1'),
        mossManifest('1.0.0'),
        { 'styles.css': '.v1 { color: green; }' },
      );
      expect((await installThemeBundle(v1Zip)).success).toBe(true);

      const v2Zip = await createTestBundle(
        path.join(tempDir, 'v2'),
        mossManifest('2.0.0'),
        { 'styles.css': '.v2 { color: blue; }' },
      );

      const realWriteFile = fsSync.promises.writeFile.bind(fsSync.promises);
      const themesPrefix = `${path.resolve(mockThemesDir)}${path.sep}`;
      let writesUnderThemes = 0;
      jest.spyOn(fsSync.promises, 'writeFile').mockImplementation(async (file, data, opts) => {
        const resolved = typeof file === 'string' ? path.resolve(file) : '';
        if (resolved.startsWith(themesPrefix)) {
          writesUnderThemes++;
          if (writesUnderThemes >= 2) {
            throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
          }
        }
        return realWriteFile(file, data, opts);
      });

      const failed = await installThemeBundle(v2Zip);
      expect(failed.success).toBe(false);

      const manifestOnDisk = JSON.parse(await fs.readFile(path.join(mockThemesDir, 'moss', 'theme.json'), 'utf-8'));
      expect(manifestOnDisk.version).toBe('1.0.0');
      expect(await fs.readFile(path.join(mockThemesDir, 'moss', 'styles.css'), 'utf-8')).toBe('.v1 { color: green; }');

      const index = JSON.parse(await fs.readFile(path.join(mockThemesDir, 'themes-index.json'), 'utf-8'));
      expect(index.themes).toEqual([expect.objectContaining({ id: 'moss', version: '1.0.0' })]);
    });

    test('leaves 1.0.0 intact on disk and in the index when the index write fails during 2.0.0 install', async () => {
      const v1Zip = await createTestBundle(path.join(tempDir, 'v1'), mossManifest('1.0.0'));
      expect((await installThemeBundle(v1Zip)).success).toBe(true);

      const v2Zip = await createTestBundle(path.join(tempDir, 'v2'), mossManifest('2.0.0'));
      const indexPath = path.resolve(mockThemesDir, 'themes-index.json');
      const realRename = fsSync.promises.rename.bind(fsSync.promises);
      jest.spyOn(fsSync.promises, 'rename').mockImplementation(async (oldPath, newPath) => {
        if (path.resolve(String(newPath)) === indexPath) {
          throw Object.assign(new Error('EIO: index write failed'), { code: 'EIO' });
        }
        return realRename(oldPath, newPath);
      });

      const failed = await installThemeBundle(v2Zip);
      expect(failed.success).toBe(false);

      const manifestOnDisk = JSON.parse(await fs.readFile(path.join(mockThemesDir, 'moss', 'theme.json'), 'utf-8'));
      expect(manifestOnDisk.version).toBe('1.0.0');

      const index = JSON.parse(await fs.readFile(indexPath, 'utf-8'));
      expect(index.themes).toEqual([expect.objectContaining({ id: 'moss', version: '1.0.0' })]);
    });

    test('removes files that were only in 1.0.0 when 2.0.0 replaces it', async () => {
      const v1Zip = await createTestBundle(
        path.join(tempDir, 'v1'),
        mossManifest('1.0.0'),
        { 'extra.css': 'body {}' },
      );
      expect((await installThemeBundle(v1Zip)).success).toBe(true);
      expect(await exists(path.join(mockThemesDir, 'moss', 'extra.css'))).toBe(true);

      const v2Zip = await createTestBundle(path.join(tempDir, 'v2'), mossManifest('2.0.0'));
      expect((await installThemeBundle(v2Zip)).success).toBe(true);
      expect(await exists(path.join(mockThemesDir, 'moss', 'extra.css'))).toBe(false);
    });

    test('serializes two concurrent installs of different themes so both entries appear in the index', async () => {
      const mossZip = await createTestBundle(path.join(tempDir, 'moss'), mossManifest('1.0.0'));
      const fernZip = await createTestBundle(path.join(tempDir, 'fern'), fernManifest('1.0.0'));

      const indexPath = path.resolve(mockThemesDir, 'themes-index.json');
      const realRename = fsSync.promises.rename.bind(fsSync.promises);
      let firstHeld = false;
      let releaseFirst!: () => void;
      const firstPaused = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      let notifyFirstPaused!: () => void;
      const waitForFirstPause = new Promise<void>((resolve) => {
        notifyFirstPaused = resolve;
      });

      jest.spyOn(fsSync.promises, 'rename').mockImplementation(async (oldPath, newPath) => {
        if (!firstHeld && path.resolve(String(newPath)) === indexPath) {
          firstHeld = true;
          notifyFirstPaused();
          await firstPaused;
        }
        return realRename(oldPath, newPath);
      });

      const firstPromise = installThemeBundle(mossZip);
      await waitForFirstPause;
      const secondPromise = installThemeBundle(fernZip);
      await new Promise((resolve) => setTimeout(resolve, 40));
      releaseFirst();

      const [first, second] = await Promise.all([firstPromise, secondPromise]);
      expect(first.success).toBe(true);
      expect(second.success).toBe(true);

      const index = JSON.parse(await fs.readFile(indexPath, 'utf-8'));
      expect(index.themes.map((t: { id: string }) => t.id).sort()).toEqual(['fern', 'moss']);
    });

    test('fails install and leaves themes-index.json untouched when themes-index.json is unreadable (EACCES)', async () => {
      const indexPath = path.resolve(mockThemesDir, 'themes-index.json');
      const originalBytes = JSON.stringify({ version: 1, themes: [] }, null, 2);
      await fs.writeFile(indexPath, originalBytes);

      const mossZip = await createTestBundle(path.join(tempDir, 'moss'), mossManifest('1.0.0'));
      const realReadFile = fsSync.promises.readFile.bind(fsSync.promises);
      jest.spyOn(fsSync.promises, 'readFile').mockImplementation((async (file: unknown, opts?: unknown) => {
        if (typeof file === 'string' && path.resolve(file) === indexPath) {
          throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
        }
        return realReadFile(file as Parameters<typeof fs.readFile>[0], opts as Parameters<typeof fs.readFile>[1]);
      }) as typeof fs.readFile);

      const result = await installThemeBundle(mossZip);
      expect(result.success).toBe(false);
      expect(await exists(path.join(mockThemesDir, 'moss'))).toBe(false);

      jest.restoreAllMocks();
      expect(await fs.readFile(indexPath, 'utf-8')).toBe(originalBytes);
    });

    test('loadInstalledBundles still loads every installed theme when themes-index.json is unreadable (EACCES)', async () => {
      const mossZip = await createTestBundle(path.join(tempDir, 'moss'), mossManifest('1.0.0'));
      expect((await installThemeBundle(mossZip)).success).toBe(true);

      const indexPath = path.resolve(mockThemesDir, 'themes-index.json');
      const realReadFile = fsSync.promises.readFile.bind(fsSync.promises);
      jest.spyOn(fsSync.promises, 'readFile').mockImplementation((async (file: unknown, opts?: unknown) => {
        if (typeof file === 'string' && path.resolve(file) === indexPath) {
          throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
        }
        return realReadFile(file as Parameters<typeof fs.readFile>[0], opts as Parameters<typeof fs.readFile>[1]);
      }) as typeof fs.readFile);

      const { loaded } = await loadInstalledBundles();
      expect(loaded.map((t) => t.manifest.id)).toEqual(['moss']);
    });

    test('sets aside non-JSON themes-index.json and rebuilds it with all installed themes and the new one', async () => {
      const mossZip = await createTestBundle(path.join(tempDir, 'moss'), mossManifest('1.0.0'));
      expect((await installThemeBundle(mossZip)).success).toBe(true);

      const indexPath = path.join(mockThemesDir, 'themes-index.json');
      const badText = '{ definitely not valid json';
      await fs.writeFile(indexPath, badText);

      const fernZip = await createTestBundle(path.join(tempDir, 'fern'), fernManifest('1.0.0'));
      expect((await installThemeBundle(fernZip)).success).toBe(true);

      const files = await fs.readdir(mockThemesDir);
      const damaged = files.filter((f) => f.startsWith('themes-index.json.damaged-'));
      expect(damaged).toHaveLength(1);
      expect(await fs.readFile(path.join(mockThemesDir, damaged[0]), 'utf-8')).toBe(badText);

      const index = JSON.parse(await fs.readFile(indexPath, 'utf-8'));
      expect(index.themes.map((t: { id: string }) => t.id).sort()).toEqual(['fern', 'moss']);
    });

    test('rolls back uninstall when the index write fails', async () => {
      const mossZip = await createTestBundle(path.join(tempDir, 'moss'), mossManifest('1.0.0'));
      expect((await installThemeBundle(mossZip)).success).toBe(true);

      const indexPath = path.resolve(mockThemesDir, 'themes-index.json');
      const realRename = fsSync.promises.rename.bind(fsSync.promises);
      jest.spyOn(fsSync.promises, 'rename').mockImplementation(async (oldPath, newPath) => {
        if (path.resolve(String(newPath)) === indexPath) {
          throw Object.assign(new Error('EIO: index write failed'), { code: 'EIO' });
        }
        return realRename(oldPath, newPath);
      });

      const result = await uninstallThemeBundle('moss');
      expect(result.success).toBe(false);
      expect(await exists(path.join(mockThemesDir, 'moss', 'theme.json'))).toBe(true);

      const index = JSON.parse(await fs.readFile(indexPath, 'utf-8'));
      expect(index.themes).toEqual([expect.objectContaining({ id: 'moss', version: '1.0.0' })]);
    });

    test('refuses to uninstall .previous', async () => {
      const prevDir = path.join(mockThemesDir, '.previous');
      await fs.mkdir(prevDir, { recursive: true });
      await fs.writeFile(path.join(prevDir, 'keep.txt'), 'keep');

      const result = await uninstallThemeBundle('.previous');
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/Theme not found/i);
      expect(await exists(path.join(prevDir, 'keep.txt'))).toBe(true);
    });

    test('installThemeBundleFromUrl writes themes-index.json once with source url and sourceUrl', async () => {
      const mossZip = await createTestBundle(path.join(tempDir, 'moss'), mossManifest('1.0.0'));
      const zipBytes = await fs.readFile(mossZip);
      const url = 'https://themes.example.com/moss.qtap-theme';
      mockSafeFetch.mockResolvedValue({ ok: true, status: 200, body: zipBytes });

      const indexPath = path.resolve(mockThemesDir, 'themes-index.json');
      const realRename = fsSync.promises.rename.bind(fsSync.promises);
      let indexWrites = 0;
      jest.spyOn(fsSync.promises, 'rename').mockImplementation(async (oldPath, newPath) => {
        if (path.resolve(String(newPath)) === indexPath) indexWrites++;
        return realRename(oldPath, newPath);
      });

      const result = await installThemeBundleFromUrl(url);
      expect(result.success).toBe(true);
      expect(indexWrites).toBe(1);

      const index = JSON.parse(await fs.readFile(indexPath, 'utf-8'));
      expect(index.themes).toEqual([
        expect.objectContaining({ id: 'moss', version: '1.0.0', source: 'url', sourceUrl: url }),
      ]);
    });

    test('recovery restores .previous/moss over a half-written 2.0.0 and updates the index entry to 1.0.0', async () => {
      resetThemeSwapRecoveryForTest();

      await writeBundleDir(path.join(mockThemesDir, '.previous', 'moss'), mossManifest('1.0.0'));
      await fs.mkdir(path.join(mockThemesDir, 'moss'), { recursive: true });
      await fs.writeFile(path.join(mockThemesDir, 'moss', 'partial.txt'), 'half of 2.0.0');
      await fs.writeFile(
        path.join(mockThemesDir, 'themes-index.json'),
        JSON.stringify({
          version: 1,
          themes: [{
            id: 'moss',
            version: '2.0.0',
            installedAt: '2026-01-01T00:00:00.000Z',
            source: 'registry',
            sourceUrl: null,
            registrySource: 'Example',
            signatureVerified: true,
          }],
        }),
      );

      await recoverInterruptedThemeInstalls();

      const manifestOnDisk = JSON.parse(await fs.readFile(path.join(mockThemesDir, 'moss', 'theme.json'), 'utf-8'));
      expect(manifestOnDisk.version).toBe('1.0.0');
      expect(await exists(path.join(mockThemesDir, 'moss', 'partial.txt'))).toBe(false);

      const index = JSON.parse(await fs.readFile(path.join(mockThemesDir, 'themes-index.json'), 'utf-8'));
      expect(index.themes).toEqual([
        expect.objectContaining({ id: 'moss', version: '1.0.0', registrySource: 'Example' }),
      ]);
    });

    test('recovery adds an index entry for 1.0.0 when an interrupted uninstall had already dropped it', async () => {
      resetThemeSwapRecoveryForTest();

      await writeBundleDir(path.join(mockThemesDir, '.previous', 'moss'), mossManifest('1.0.0'));
      await fs.writeFile(path.join(mockThemesDir, 'themes-index.json'), JSON.stringify({ version: 1, themes: [] }));

      await recoverInterruptedThemeInstalls();

      const manifestOnDisk = JSON.parse(await fs.readFile(path.join(mockThemesDir, 'moss', 'theme.json'), 'utf-8'));
      expect(manifestOnDisk.version).toBe('1.0.0');

      const index = JSON.parse(await fs.readFile(path.join(mockThemesDir, 'themes-index.json'), 'utf-8'));
      expect(index.themes).toEqual([expect.objectContaining({ id: 'moss', version: '1.0.0' })]);
    });

    test('recovery runs only once per process', async () => {
      resetThemeSwapRecoveryForTest();

      await recoverInterruptedThemeInstalls();

      await writeBundleDir(path.join(mockThemesDir, '.previous', 'moss'), mossManifest('1.0.0'));
      await fs.mkdir(path.join(mockThemesDir, 'moss'), { recursive: true });
      await fs.writeFile(path.join(mockThemesDir, 'moss', 'marker.txt'), 'untouched');

      await recoverInterruptedThemeInstalls();

      expect(await exists(path.join(mockThemesDir, '.previous', 'moss', 'theme.json'))).toBe(true);
      expect(await fs.readFile(path.join(mockThemesDir, 'moss', 'marker.txt'), 'utf-8')).toBe('untouched');
    });

    test('recovery that skipped a held folder runs again on the next call, while one that skipped nothing does not (#1457)', async () => {
      resetThemeSwapRecoveryForTest();

      await writeBundleDir(path.join(mockThemesDir, '.previous', 'moss'), mossManifest('1.0.0'));
      await fs.mkdir(path.join(mockThemesDir, 'moss'), { recursive: true });
      await fs.writeFile(path.join(mockThemesDir, 'moss', 'partial.txt'), 'half');
      await fs.mkdir(path.join(mockThemesDir, '.locks'), { recursive: true });
      const now = new Date().toISOString();
      await fs.writeFile(
        path.join(mockThemesDir, '.locks', 'moss.lock'),
        JSON.stringify({ pid: process.ppid, hostname: os.hostname(), startedAt: now, lastHeartbeat: now }),
      );

      const first = (await recoverInterruptedThemeInstalls()) as {
        restored: string[];
        stagingRemoved: string[];
        skippedHeld?: string[];
      };
      expect(first.skippedHeld).toEqual(['moss']);
      expect(first.restored).toEqual([]);

      // Holder dies (lock replaced with a dead PID)
      const deadPid = 2 ** 22 + 4321;
      await fs.writeFile(
        path.join(mockThemesDir, '.locks', 'moss.lock'),
        JSON.stringify({ pid: deadPid, hostname: os.hostname(), startedAt: now, lastHeartbeat: now }),
      );

      const second = (await recoverInterruptedThemeInstalls()) as {
        restored: string[];
        stagingRemoved: string[];
        skippedHeld?: string[];
      };
      expect(second.restored).toEqual(['moss']);
      expect(second.skippedHeld).toEqual([]);

      // Now that nothing was skipped, a third call does nothing
      await writeBundleDir(path.join(mockThemesDir, '.previous', 'fern'), fernManifest('1.0.0'));
      const third = await recoverInterruptedThemeInstalls();
      expect(third.restored).toEqual([]);
      expect(await exists(path.join(mockThemesDir, '.previous', 'fern', 'theme.json'))).toBe(true);
    });

    test('installThemeBundle runs deferred recovery before installing when an earlier recovery skipped a folder (#1457)', async () => {
      resetThemeSwapRecoveryForTest();

      await writeBundleDir(path.join(mockThemesDir, '.previous', 'moss'), mossManifest('1.0.0'));
      await fs.mkdir(path.join(mockThemesDir, '.locks'), { recursive: true });
      const now = new Date().toISOString();
      await fs.writeFile(
        path.join(mockThemesDir, '.locks', 'moss.lock'),
        JSON.stringify({ pid: process.ppid, hostname: os.hostname(), startedAt: now, lastHeartbeat: now }),
      );

      const skipped = (await recoverInterruptedThemeInstalls()) as { skippedHeld?: string[] };
      expect(skipped.skippedHeld).toEqual(['moss']);

      // Holder dies before the next install (of fern)
      const deadPid = 2 ** 22 + 4321;
      await fs.writeFile(
        path.join(mockThemesDir, '.locks', 'moss.lock'),
        JSON.stringify({ pid: deadPid, hostname: os.hostname(), startedAt: now, lastHeartbeat: now }),
      );

      const fernZip = await createTestBundle(path.join(tempDir, 'fern'), fernManifest('1.0.0'));
      const res = await installThemeBundle(fernZip);
      expect(res.success).toBe(true);

      // moss was recovered before fern installed
      expect(await exists(path.join(mockThemesDir, 'moss', 'theme.json'))).toBe(true);
      expect(await exists(path.join(mockThemesDir, '.previous', 'moss'))).toBe(false);
    });

    test('two recoveries at once are one recovery (#1457)', async () => {
      resetThemeSwapRecoveryForTest();
      await writeBundleDir(path.join(mockThemesDir, '.previous', 'moss'), mossManifest('1.0.0'));

      const [one, two] = await Promise.all([recoverInterruptedThemeInstalls(), recoverInterruptedThemeInstalls()]);

      expect(two).toBe(one);
      expect(one.restored).toEqual(['moss']);
      expect(one.failed).toEqual([]);
      expect(await exists(path.join(mockThemesDir, 'moss', 'theme.json'))).toBe(true);
    });

    test('installThemeBundle returns busy: true and leaves installed moss untouched when another live process holds moss lock (#1457)', async () => {
      const v1Zip = await createTestBundle(path.join(tempDir, 'v1'), mossManifest('1.0.0'));
      expect((await installThemeBundle(v1Zip)).success).toBe(true);

      await fs.mkdir(path.join(mockThemesDir, '.locks'), { recursive: true });
      const now = new Date().toISOString();
      await fs.writeFile(
        path.join(mockThemesDir, '.locks', 'moss.lock'),
        JSON.stringify({ pid: process.ppid, hostname: os.hostname(), startedAt: now, lastHeartbeat: now }),
      );

      const v2Zip = await createTestBundle(path.join(tempDir, 'v2'), mossManifest('2.0.0'));
      const result = (await installThemeBundle(v2Zip)) as { success: boolean; busy?: boolean; fault?: boolean; error?: string };

      expect(result.success).toBe(false);
      expect(result.busy).toBe(true);
      expect(result.fault).toBeUndefined();
      expect(result.error).toMatch(/moss/i);

      const manifestOnDisk = JSON.parse(await fs.readFile(path.join(mockThemesDir, 'moss', 'theme.json'), 'utf-8'));
      expect(manifestOnDisk.version).toBe('1.0.0');
    });

    test('recoverInterruptedThemeInstalls does nothing in the job child (#1463)', async () => {
      resetThemeSwapRecoveryForTest();
      await writeBundleDir(path.join(mockThemesDir, '.previous', 'moss'), mossManifest('1.0.0'));

      jest.mocked(isJobChild).mockReturnValueOnce(true);
      const outcome = await recoverInterruptedThemeInstalls();

      expect(outcome).toEqual({ restored: [], stagingRemoved: [], skippedHeld: [], failed: [] });
      expect(await exists(path.join(mockThemesDir, '.previous', 'moss', 'theme.json'))).toBe(true);
      expect(await exists(path.join(mockThemesDir, 'moss'))).toBe(false);

      // The job-child skip did not mark recovery as run, so a normal call still recovers.
      const after = await recoverInterruptedThemeInstalls();
      expect(after.restored).toEqual(['moss']);
    });

    test('rebuilds a non-JSON index before swapping on install, so a failed update leaves folder and index at 1.0.0 (#1460)', async () => {
      const v1Zip = await createTestBundle(path.join(tempDir, 'v1'), mossManifest('1.0.0'));
      expect((await installThemeBundle(v1Zip)).success).toBe(true);

      const indexPath = path.resolve(mockThemesDir, 'themes-index.json');
      await fs.writeFile(indexPath, '{ not valid json');

      const v2Zip = await createTestBundle(path.join(tempDir, 'v2'), mossManifest('2.0.0'));
      const realRename = fsSync.promises.rename.bind(fsSync.promises);
      let indexWrites = 0;
      jest.spyOn(fsSync.promises, 'rename').mockImplementation(async (oldPath, newPath) => {
        if (path.resolve(String(newPath)) === indexPath) {
          indexWrites++;
          if (indexWrites === 2) {
            throw Object.assign(new Error('EIO: index update failed'), { code: 'EIO' });
          }
        }
        return realRename(oldPath, newPath);
      });

      const failed = await installThemeBundle(v2Zip);
      expect(failed.success).toBe(false);

      const manifestOnDisk = JSON.parse(await fs.readFile(path.join(mockThemesDir, 'moss', 'theme.json'), 'utf-8'));
      expect(manifestOnDisk.version).toBe('1.0.0');

      const index = JSON.parse(await fs.readFile(indexPath, 'utf-8'));
      expect(index.themes).toEqual([expect.objectContaining({ id: 'moss', version: '1.0.0' })]);
    });

    test('rebuilds a non-JSON index before moving out on uninstall, so a failed update leaves folder and index intact (#1460)', async () => {
      const v1Zip = await createTestBundle(path.join(tempDir, 'v1'), mossManifest('1.0.0'));
      expect((await installThemeBundle(v1Zip)).success).toBe(true);

      const indexPath = path.resolve(mockThemesDir, 'themes-index.json');
      await fs.writeFile(indexPath, '{ not valid json');

      const realRename = fsSync.promises.rename.bind(fsSync.promises);
      let indexWrites = 0;
      jest.spyOn(fsSync.promises, 'rename').mockImplementation(async (oldPath, newPath) => {
        if (path.resolve(String(newPath)) === indexPath) {
          indexWrites++;
          if (indexWrites === 2) {
            throw Object.assign(new Error('EIO: index update failed'), { code: 'EIO' });
          }
        }
        return realRename(oldPath, newPath);
      });

      const failed = await uninstallThemeBundle('moss');
      expect(failed.success).toBe(false);

      expect(await exists(path.join(mockThemesDir, 'moss', 'theme.json'))).toBe(true);
      const index = JSON.parse(await fs.readFile(indexPath, 'utf-8'));
      expect(index.themes).toEqual([expect.objectContaining({ id: 'moss', version: '1.0.0' })]);
    });

    test('leaves a damaged index untouched and swaps nothing when readdir fails with EACCES during rebuild (#1460)', async () => {
      const v1Zip = await createTestBundle(path.join(tempDir, 'v1'), mossManifest('1.0.0'));
      expect((await installThemeBundle(v1Zip)).success).toBe(true);

      const indexPath = path.resolve(mockThemesDir, 'themes-index.json');
      const damagedBody = '{ damaged index';
      await fs.writeFile(indexPath, damagedBody);

      const v2Zip = await createTestBundle(path.join(tempDir, 'v2'), mossManifest('2.0.0'));
      const realReaddir = fsSync.promises.readdir.bind(fsSync.promises);
      jest.spyOn(fsSync.promises, 'readdir').mockImplementation((async (dir: fsSync.PathLike, opts?: unknown) => {
        if (path.resolve(String(dir)) === path.resolve(mockThemesDir)) {
          throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
        }
        return realReaddir(dir, opts as never);
      }) as typeof fsSync.promises.readdir);

      const failed = await installThemeBundle(v2Zip);
      expect(failed.success).toBe(false);

      expect(await fs.readFile(indexPath, 'utf-8')).toBe(damagedBody);
      const manifestOnDisk = JSON.parse(await fs.readFile(path.join(mockThemesDir, 'moss', 'theme.json'), 'utf-8'));
      expect(manifestOnDisk.version).toBe('1.0.0');
    });

    test('a theme whose theme.json cannot be read stops the rebuild, so it is not dropped from the index (#1460)', async () => {
      const v1Zip = await createTestBundle(path.join(tempDir, 'unread-v1'), mossManifest('1.0.0'));
      expect((await installThemeBundle(v1Zip)).success).toBe(true);

      const indexPath = path.join(mockThemesDir, 'themes-index.json');
      await fs.writeFile(indexPath, '{ not json');
      const mossManifestPath = path.join(mockThemesDir, 'moss', 'theme.json');
      const realReadFile = fsSync.promises.readFile.bind(fsSync.promises);
      jest.spyOn(fsSync.promises, 'readFile').mockImplementation((async (file: unknown, opts?: unknown) => {
        if (String(file) === mossManifestPath) {
          throw Object.assign(new Error(`EACCES: permission denied, open '${mossManifestPath}'`), { code: 'EACCES' });
        }
        return realReadFile(file as never, opts as never);
      }) as typeof fsSync.promises.readFile);

      const fernZip = await createTestBundle(path.join(tempDir, 'unread-fern'), fernManifest('1.0.0'));
      const failed = await installThemeBundle(fernZip);

      expect(failed.success).toBe(false);
      expect(await fs.readFile(indexPath, 'utf-8')).toBe('{ not json');
      expect(await exists(path.join(mockThemesDir, 'fern'))).toBe(false);
    });

    test('rebuilding from a missing themes folder yields an empty index (#1460)', async () => {
      const missingDir = path.join(tempDir, 'does-not-exist');
      const index = await themeIndexStore(missingDir).read();
      expect(index).toEqual({ version: 1, themes: [] });
    });

    test('serializes two concurrent installs of the same theme id so folder and index agree and leave no staging/previous behind (#1463)', async () => {
      const v1Zip = await createTestBundle(path.join(tempDir, 'same-v1'), mossManifest('1.0.0'));
      const v2Zip = await createTestBundle(path.join(tempDir, 'same-v2'), mossManifest('2.0.0'));

      // Hold the first install between its swap and its index write, so the
      // second really does arrive while the first is under way.
      const indexPath = path.resolve(mockThemesDir, 'themes-index.json');
      const realRename = fsSync.promises.rename.bind(fsSync.promises);
      let firstHeld = false;
      let releaseFirst!: () => void;
      const firstPaused = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      let notifyFirstPaused!: () => void;
      const waitForFirstPause = new Promise<void>((resolve) => {
        notifyFirstPaused = resolve;
      });
      jest.spyOn(fsSync.promises, 'rename').mockImplementation(async (oldPath, newPath) => {
        if (!firstHeld && path.resolve(String(newPath)) === indexPath) {
          firstHeld = true;
          notifyFirstPaused();
          await firstPaused;
        }
        return realRename(oldPath, newPath);
      });

      const firstPromise = installThemeBundle(v1Zip);
      await waitForFirstPause;
      const secondPromise = installThemeBundle(v2Zip);
      await new Promise((resolve) => setTimeout(resolve, 40));
      // The second has not started its swap: it is waiting for the first.
      expect(await fs.readdir(path.join(mockThemesDir, '.staging')).catch(() => [])).toEqual([]);
      const heldManifest = JSON.parse(await fs.readFile(path.join(mockThemesDir, 'moss', 'theme.json'), 'utf-8'));
      expect(heldManifest.version).toBe('1.0.0');
      releaseFirst();

      const [first, second] = await Promise.all([firstPromise, secondPromise]);
      expect(first.success).toBe(true);
      expect(second.success).toBe(true);

      const diskManifest = JSON.parse(await fs.readFile(path.join(mockThemesDir, 'moss', 'theme.json'), 'utf-8'));
      const index = JSON.parse(await fs.readFile(path.join(mockThemesDir, 'themes-index.json'), 'utf-8'));
      const mossEntry = index.themes.find((t: { id: string }) => t.id === 'moss');
      expect(mossEntry).toBeDefined();
      expect(mossEntry.version).toBe(diskManifest.version);
      expect(diskManifest.version).toBe('2.0.0');

      const staging = await fs.readdir(path.join(mockThemesDir, '.staging')).catch(() => []);
      const previous = await fs.readdir(path.join(mockThemesDir, '.previous')).catch(() => []);
      expect(staging).toEqual([]);
      expect(previous).toEqual([]);
    });
  });
});
