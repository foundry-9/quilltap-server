/**
 * Restored themes are loaded immediately, theme indexes are merged by id,
 * Import as New Data preserves existing installed themes, dot-folders are
 * skipped in backup and restore, and theme registries travel in backups (S15.P5).
 */

import '../../../helpers/real-instance-mocks';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { createBackup } from '@/lib/backup/backup-service';
import { restore } from '@/lib/backup/restore/restore';
import { getNpmPluginsDir, getThemesDir } from '@/lib/paths';
import { themeIndexStore } from '@/lib/themes/theme-files';
import { addSource, getSources, removeSource } from '@/lib/themes/registry-client';
import { initializeThemeRegistry, themeRegistry } from '@/lib/themes/theme-registry';

const readIndex = () => themeIndexStore(getThemesDir()).read();
const writeIndex = (next: { version: 1; themes: ReturnType<typeof registryIndexEntry>[] }) =>
  themeIndexStore(getThemesDir()).update(() => ({ next, result: undefined }));

const VALID_TOKENS = {
  primitives: {},
  tokens: { '--theme-primary': { value: '#3b82f6', dark: '#60a5fa' } },
  choices: {},
};

function writeThemeFolder(themesDir: string, id: string, version: string): void {
  const dir = path.join(themesDir, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'theme.json'),
    JSON.stringify(
      {
        format: 'qtap-theme',
        formatVersion: 2,
        id,
        name: `Theme ${id}`,
        description: `Fixture theme ${id}`,
        version,
        author: 'Test Author',
        supportsDarkMode: true,
        tags: ['test'],
        tokensPath: 'tokens.json',
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(path.join(dir, 'tokens.json'), JSON.stringify(VALID_TOKENS, null, 2));
}

function readThemeVersion(themesDir: string, id: string): string | null {
  const file = path.join(themesDir, id, 'theme.json');
  if (!fs.existsSync(file)) return null;
  return (JSON.parse(fs.readFileSync(file, 'utf-8')) as { version?: string }).version ?? null;
}

function registryIndexEntry(id: string, version: string, registrySource: string) {
  return {
    id,
    version,
    installedAt: '2026-06-01T00:00:00.000Z',
    source: 'registry' as const,
    sourceUrl: null,
    registrySource,
    signatureVerified: false,
  };
}

let instance: RealInstance;
const tempDirs: string[] = [];

async function makeBackupZip(): Promise<string> {
  const made = await createBackup(SINGLE_USER_ID);
  tempDirs.push(path.dirname(made.zipPath));
  return made.zipPath;
}

function clearThemesDir(): void {
  const themesDir = getThemesDir();
  fs.rmSync(themesDir, { recursive: true, force: true });
  fs.mkdirSync(themesDir, { recursive: true });
  themeRegistry.reset();
}

beforeAll(async () => {
  instance = await startRealInstance('backup-restored-themes', { template: true });
}, 240_000);

beforeEach(() => {
  clearThemesDir();
  fs.rmSync(getNpmPluginsDir(), { recursive: true, force: true });
});

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

afterAll(async () => {
  await instance?.stop();
});

describe('restored themes and theme registries (S15.P5)', () => {
  it('loads restored themes into themeRegistry immediately after replace restore and keeps registry provenance', async () => {
    const themesDir = getThemesDir();
    writeThemeFolder(themesDir, 'moss', '1.0.0');
    await writeIndex({ version: 1, themes: [registryIndexEntry('moss', '1.0.0', 'Example')] });

    const zipPath = await makeBackupZip();
    clearThemesDir();
    expect(themeRegistry.has('moss')).toBe(false);

    await restore(zipPath, { mode: 'replace' });

    expect(themeRegistry.has('moss')).toBe(true);
    const index = await readIndex();
    expect(index.themes).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'moss', registrySource: 'Example' })]),
    );
  }, 120_000);

  it('merges themes-index.json in new-account mode without losing local theme entries', async () => {
    const themesDir = getThemesDir();
    writeThemeFolder(themesDir, 'moss', '1.0.0');
    await writeIndex({ version: 1, themes: [registryIndexEntry('moss', '1.0.0', 'Example')] });
    const zipPath = await makeBackupZip();

    clearThemesDir();
    writeThemeFolder(themesDir, 'fern', '1.0.0');
    await writeIndex({ version: 1, themes: [registryIndexEntry('fern', '1.0.0', 'Example')] });

    await restore(zipPath, { mode: 'new-account' });

    expect(themeRegistry.has('moss')).toBe(true);
    expect(themeRegistry.has('fern')).toBe(true);
    const index = await readIndex();
    expect(index.themes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'fern', registrySource: 'Example' }),
        expect.objectContaining({ id: 'moss', registrySource: 'Example' }),
      ]),
    );
  }, 120_000);

  it('keeps an already-installed theme untouched in new-account mode', async () => {
    const themesDir = getThemesDir();
    writeThemeFolder(themesDir, 'moss', '1.0.0');
    await writeIndex({ version: 1, themes: [registryIndexEntry('moss', '1.0.0', 'Example')] });
    const zipPath = await makeBackupZip();

    clearThemesDir();
    writeThemeFolder(themesDir, 'moss', '2.0.0');
    await writeIndex({ version: 1, themes: [registryIndexEntry('moss', '2.0.0', 'LocalReg')] });

    await restore(zipPath, { mode: 'new-account' });

    expect(readThemeVersion(themesDir, 'moss')).toBe('2.0.0');
    const index = await readIndex();
    expect(index.themes).toEqual([expect.objectContaining({ id: 'moss', version: '2.0.0', registrySource: 'LocalReg' })]);
  }, 120_000);

  it('replaces an already-installed theme in replace mode', async () => {
    const themesDir = getThemesDir();
    writeThemeFolder(themesDir, 'moss', '1.0.0');
    await writeIndex({ version: 1, themes: [registryIndexEntry('moss', '1.0.0', 'Example')] });
    const zipPath = await makeBackupZip();

    clearThemesDir();
    writeThemeFolder(themesDir, 'moss', '2.0.0');
    await writeIndex({ version: 1, themes: [registryIndexEntry('moss', '2.0.0', 'LocalReg')] });

    await restore(zipPath, { mode: 'replace' });

    expect(readThemeVersion(themesDir, 'moss')).toBe('1.0.0');
    const index = await readIndex();
    expect(index.themes).toEqual([expect.objectContaining({ id: 'moss', version: '1.0.0', registrySource: 'Example' })]);
  }, 120_000);

  it('swaps the restored copy in for one that was already loaded', async () => {
    const themesDir = getThemesDir();
    writeThemeFolder(themesDir, 'moss', '1.0.0');
    const zipPath = await makeBackupZip();

    clearThemesDir();
    writeThemeFolder(themesDir, 'moss', '2.0.0');
    await initializeThemeRegistry();
    expect(themeRegistry.get('moss')?.version).toBe('2.0.0');

    const summary = await restore(zipPath, { mode: 'replace' });

    expect(themeRegistry.get('moss')?.version).toBe('1.0.0');
    expect(summary.warnings.filter((w) => /could not be loaded/.test(w))).toEqual([]);
  }, 120_000);

  it('warns, and stops serving the old copy, when a restored theme that was already loaded does not load', async () => {
    const themesDir = getThemesDir();
    writeThemeFolder(themesDir, 'moss', '1.0.0');
    fs.writeFileSync(path.join(themesDir, 'moss', 'tokens.json'), '{ not valid json');
    const zipPath = await makeBackupZip();

    clearThemesDir();
    writeThemeFolder(themesDir, 'moss', '2.0.0');
    await initializeThemeRegistry();
    expect(themeRegistry.has('moss')).toBe(true);

    const summary = await restore(zipPath, { mode: 'replace' });

    expect(summary.warnings).toContain('Theme "moss" was restored but could not be loaded.');
    expect(themeRegistry.has('moss')).toBe(false);
  }, 120_000);

  it('removes files that only the replaced installed copy had in replace mode (S15.P10)', async () => {
    const themesDir = getThemesDir();
    writeThemeFolder(themesDir, 'moss', '1.0.0');
    await writeIndex({ version: 1, themes: [registryIndexEntry('moss', '1.0.0', 'Example')] });
    const zipPath = await makeBackupZip();

    fs.writeFileSync(path.join(themesDir, 'moss', 'stray.css'), '/* only in current install */');
    expect(fs.existsSync(path.join(themesDir, 'moss', 'stray.css'))).toBe(true);

    await restore(zipPath, { mode: 'replace' });

    expect(fs.existsSync(path.join(themesDir, 'moss', 'stray.css'))).toBe(false);
    expect(readThemeVersion(themesDir, 'moss')).toBe('1.0.0');
  }, 120_000);

  it('backs up and restores added theme registries', async () => {
    await addSource({ name: 'Example', url: 'https://example.com/themes.json' });
    const zipPath = await makeBackupZip();

    await removeSource('Example');
    expect((await getSources()).some((s) => s.name === 'Example')).toBe(false);

    await restore(zipPath, { mode: 'replace' });

    expect(await getSources()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'Example', url: 'https://example.com/themes.json' }),
      ]),
    );
  }, 120_000);

  it('leaves an existing registry with the same name untouched when restoring registries', async () => {
    await addSource({ name: 'Example', url: 'https://backup.example.com/themes.json' });
    const zipPath = await makeBackupZip();

    await removeSource('Example');
    await addSource({ name: 'Example', url: 'https://local.example.com/themes.json' });

    await restore(zipPath, { mode: 'replace' });

    const exampleSources = (await getSources()).filter((s) => s.name === 'Example');
    expect(exampleSources).toHaveLength(1);
    expect(exampleSources[0].url).toBe('https://local.example.com/themes.json');
  }, 120_000);

  it('warns and completes restore when the archive carries non-JSON themes/sources.json', async () => {
    const themesDir = getThemesDir();
    writeThemeFolder(themesDir, 'moss', '1.0.0');
    const zipPath = await makeBackupZip();

    // Repack the archive with invalid JSON in themes/sources.json
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-repack-sources-'));
    tempDirs.push(work);
    execFileSync('unzip', ['-q', zipPath, '-d', work]);
    const rootFolder = fs.readdirSync(work)[0];
    fs.writeFileSync(path.join(work, rootFolder, 'themes', 'sources.json'), '{ not valid json');
    const badZip = path.join(work, 'bad-sources.zip');
    execFileSync('zip', ['-r', '-q', badZip, rootFolder], { cwd: work });

    clearThemesDir();
    const summary = await restore(badZip, { mode: 'replace' });

    expect(summary.warnings.some((w) => /theme registr/i.test(w))).toBe(true);
  }, 120_000);

  it('omits dot-folders (.staging, .previous) from backups', async () => {
    const themesDir = getThemesDir();
    fs.mkdirSync(path.join(themesDir, '.staging', 'x'), { recursive: true });
    fs.writeFileSync(path.join(themesDir, '.staging', 'x', 'a.txt'), 'temp');
    const npmDir = getNpmPluginsDir();
    fs.mkdirSync(path.join(npmDir, '.previous', 'y'), { recursive: true });
    fs.writeFileSync(path.join(npmDir, '.previous', 'y', 'b.txt'), 'prev');

    const zipPath = await makeBackupZip();
    const entries = execFileSync('unzip', ['-Z1', zipPath], { encoding: 'utf-8' }).split('\n');

    expect(entries.some((e) => e.includes('.staging'))).toBe(false);
    expect(entries.some((e) => e.includes('.previous'))).toBe(false);
  }, 120_000);

  it('skips dot-folders (.staging, .previous) inside a backup archive during restore (#1463)', async () => {
    const themesDir = getThemesDir();
    writeThemeFolder(themesDir, 'moss', '1.0.0');
    const zipPath = await makeBackupZip();

    // Repack the archive with .staging/moss-1a2b3c and .previous/moss inside themes/
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-repack-dots-'));
    tempDirs.push(work);
    execFileSync('unzip', ['-q', zipPath, '-d', work]);
    const rootFolder = fs.readdirSync(work)[0];
    const archiveThemes = path.join(work, rootFolder, 'themes');
    writeThemeFolder(path.join(archiveThemes, '.staging'), 'moss-1a2b3c', '0.9.0');
    writeThemeFolder(path.join(archiveThemes, '.previous'), 'moss', '0.8.0');
    const dotZip = path.join(work, 'with-dot-folders.zip');
    execFileSync('zip', ['-r', '-q', dotZip, rootFolder], { cwd: work });

    clearThemesDir();
    const summary = await restore(dotZip, { mode: 'replace' });

    // Skipped, not tried and refused: no warning names either folder.
    expect(summary.warnings.filter((w) => /\.staging|\.previous/.test(w))).toEqual([]);
    expect(fs.existsSync(path.join(themesDir, '.staging', 'moss-1a2b3c'))).toBe(false);
    expect(fs.existsSync(path.join(themesDir, '.previous', 'moss'))).toBe(false);
    expect(readThemeVersion(themesDir, 'moss')).toBe('1.0.0');
    const index = JSON.parse(fs.readFileSync(path.join(themesDir, 'themes-index.json'), 'utf-8'));
    expect(index.themes.filter((t: { id: string }) => t.id === 'moss')).toHaveLength(1);
  }, 120_000);

  it('adds a warning when the instance themes folder cannot be created during restore', async () => {
    const themesDir = getThemesDir();
    writeThemeFolder(themesDir, 'moss', '1.0.0');
    const zipPath = await makeBackupZip();

    // Put a plain file where the themes directory should be so mkdir fails with EEXIST
    fs.rmSync(themesDir, { recursive: true, force: true });
    fs.writeFileSync(themesDir, 'not a directory');
    try {
      const summary = await restore(zipPath, { mode: 'replace' });
      expect(summary.warnings.some((w) => /theme/i.test(w))).toBe(true);
    } finally {
      fs.rmSync(themesDir, { force: true });
      fs.mkdirSync(themesDir, { recursive: true });
    }
  }, 120_000);
});
