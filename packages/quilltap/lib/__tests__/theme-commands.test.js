/**
 * `quilltap themes` against the bundled theme engine.
 *
 * The CLI validates, installs and exports through the same engine the app
 * uses (theme-engine.generated.js): version 2 bundles only, one extraction
 * routine that refuses symbolic links and escaping paths, and theme ids that
 * cannot name a directory outside the themes folder.
 */

'use strict';

const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const engine = require('../theme-engine.generated');
const { runLine } = require('./helpers/invoke');
const { validate: checkSchema } = require('./helpers/schema-validate');
const { loadSchemas } = require('../cli/catalogue/schemas');

const REPO_ROOT = path.resolve(__dirname, '../../../..');
const BUNDLED_THEMES = path.join(REPO_ROOT, 'themes/bundled');
const V1_FIXTURE = path.join(REPO_ROOT, '__tests__/fixtures/themes/v1-sample');

const MANIFEST = {
  format: 'qtap-theme',
  formatVersion: 2,
  id: 'cli-test-theme',
  name: 'CLI Test Theme',
  author: 'Test Author',
  version: '1.0.0',
  supportsDarkMode: true,
  tokensPath: 'tokens.json',
};
const TOKENS = { primitives: {}, tokens: { '--theme-primary': { value: '#3b82f6', dark: '#60a5fa' } }, choices: {} };

let tempDir;
let dataDir;

function zip(dir, out, args = ['-r', '-q']) {
  execFileSync('zip', [...args, out, '.'], { cwd: dir, stdio: 'pipe' });
}

async function writeBundleDir(dir, manifest = MANIFEST) {
  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(path.join(dir, 'theme.json'), JSON.stringify(manifest, null, 2));
  await fsp.writeFile(path.join(dir, 'tokens.json'), JSON.stringify(TOKENS, null, 2));
  return dir;
}

async function makeBundle(name = 'theme', manifest = MANIFEST) {
  const dir = await writeBundleDir(path.join(tempDir, `${name}-src`), manifest);
  const out = path.join(tempDir, `${name}.qtap-theme`);
  zip(dir, out);
  return out;
}

/**
 * Run a themes subcommand through the real dispatcher; returns its exit code,
 * its printed output (stdout then stderr) and the envelope under --json.
 */
async function run(args) {
  const res = await runLine(['themes', ...args, '--data-dir', dataDir]);
  // Strip colour codes so assertions read the words.
  return { code: res.code, output: `${res.stdout}\n${res.stderr}`.replace(/\x1b\[[0-9;]*m/g, ''), json: res.json, stderr: res.stderr };
}

function themesDir() {
  return path.join(dataDir, 'themes');
}

beforeEach(async () => {
  tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'qtap-cli-themes-'));
  dataDir = path.join(tempDir, 'instance');
  await fsp.mkdir(dataDir, { recursive: true });
});

afterEach(async () => {
  await fsp.rm(tempDir, { recursive: true, force: true });
});

describe('the bundled theme engine', () => {
  const bundled = fs.readdirSync(BUNDLED_THEMES).filter(d => fs.existsSync(path.join(BUNDLED_THEMES, d, 'theme.json')));

  it.each(bundled)('validates the bundled theme %s with no warnings', async (dir) => {
    const result = await engine.validateThemeDirectory(path.join(BUNDLED_THEMES, dir));
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.valid).toBe(true);
  });

  it('refuses a symbolic link inside an archive', async () => {
    const dir = await writeBundleDir(path.join(tempDir, 'linked'));
    await fsp.symlink('/etc/hosts', path.join(dir, 'hosts.txt'));
    const out = path.join(tempDir, 'linked.qtap-theme');
    zip(dir, out, ['-r', '-q', '--symlinks']);

    const result = await engine.validateThemeBundle(out);
    expect(result.valid).toBe(false);
    expect(result.errors).toContain('Symbolic links are not allowed in theme bundles: hosts.txt');

    const installed = await run(['install', out]);
    expect(installed.code).toBe(8); // PROBLEMS_FOUND
    expect(fs.existsSync(path.join(themesDir(), 'cli-test-theme'))).toBe(false);
  });

  it('refuses an archive entry that climbs out of the bundle', async () => {
    // A stored entry named "../escape.txt": built by hand, since zip will not.
    const dir = await writeBundleDir(path.join(tempDir, 'escaping', 'inner'));
    await fsp.writeFile(path.join(tempDir, 'escaping', 'escape.txt'), 'out');
    const out = path.join(tempDir, 'escaping.qtap-theme');
    execFileSync('zip', ['-q', out, 'theme.json', 'tokens.json', '../escape.txt'], { cwd: dir, stdio: 'pipe' });

    const result = await engine.validateThemeBundle(out);
    expect(result.valid).toBe(false);
    expect(fs.existsSync(path.join(os.tmpdir(), 'escape.txt'))).toBe(false);
  });
});

describe('quilltap themes validate', () => {
  it('accepts a valid .qtap-theme file', async () => {
    const { code, output } = await run(['validate', await makeBundle()]);
    expect(code).toBe(0);
    expect(output).toContain('Valid version 2 theme bundle');
    expect(output).toContain('cli-test-theme');
  });

  it('accepts a bundle directory', async () => {
    const dir = await writeBundleDir(path.join(tempDir, 'as-dir'));
    const { code, output } = await run(['validate', dir]);
    expect(code).toBe(0);
    expect(output).toContain('Valid version 2 theme bundle');
  });

  it('refuses a version 1 bundle with the earlier-theme message', async () => {
    const { code, output } = await run(['validate', V1_FIXTURE]);
    expect(code).toBe(8); // PROBLEMS_FOUND
    expect(output).toContain(engine.earlierThemeMessage('Version 1 Sample'));
    expect(output).toContain('Only version 2 theme bundles are accepted.');
  });

  it('reports a missing path', async () => {
    const { code, output } = await run(['validate', path.join(tempDir, 'nope.qtap-theme')]);
    expect(code).toBe(3); // NOT_FOUND
    // One error, on stderr (the review's #10): no report for a path with nothing at it.
    expect(output).toContain('No theme bundle at');
    expect(output).not.toContain('Invalid theme bundle');
  });
});

describe('quilltap themes install / uninstall / export', () => {
  it('installs a valid bundle and records it in the index', async () => {
    const { code } = await run(['install', await makeBundle()]);
    expect(code).toBe(0);
    expect(fs.existsSync(path.join(themesDir(), 'cli-test-theme', 'theme.json'))).toBe(true);
    const index = JSON.parse(await fsp.readFile(path.join(themesDir(), 'themes-index.json'), 'utf-8'));
    expect(index.themes.map(t => t.id)).toEqual(['cli-test-theme']);
  });

  it('refuses a version 1 bundle at install before anything is written', async () => {
    const out = path.join(tempDir, 'v1.qtap-theme');
    zip(V1_FIXTURE, out);
    const { code, output } = await run(['install', out]);
    expect(code).toBe(8); // PROBLEMS_FOUND
    expect(output).toContain(engine.earlierThemeMessage('Version 1 Sample'));
    expect(fs.existsSync(path.join(themesDir(), 'v1-sample'))).toBe(false);
    expect(fs.existsSync(path.join(themesDir(), 'themes-index.json'))).toBe(false);
  });

  it('exports an installed theme to a bundle that validates', async () => {
    await run(['install', await makeBundle()]);
    const out = path.join(tempDir, 'exported.qtap-theme');
    const { code } = await run(['export', 'cli-test-theme', '--output', out]);
    expect(code).toBe(0);
    const result = await engine.validateThemeBundle(out);
    expect(result.valid).toBe(true);
    expect(result.manifest.id).toBe('cli-test-theme');
  });

  it('refuses to export a version 1 theme found among the installed themes', async () => {
    await fsp.cp(V1_FIXTURE, path.join(themesDir(), 'v1-sample'), { recursive: true });
    const out = path.join(tempDir, 'v1-out.qtap-theme');
    const { code, output } = await run(['export', 'v1-sample', '--output', out]);
    expect(code).toBe(8); // PROBLEMS_FOUND
    expect(output).toContain(engine.earlierThemeMessage('Version 1 Sample'));
    expect(fs.existsSync(out)).toBe(false);
  });

  it('will not uninstall or export a theme id that names a path', async () => {
    const outside = path.join(dataDir, 'precious');
    await fsp.mkdir(outside, { recursive: true });
    await fsp.writeFile(path.join(outside, 'theme.json'), JSON.stringify(MANIFEST));

    const uninstalled = await run(['uninstall', '../precious']);
    expect(uninstalled.code).toBe(3); // NOT_FOUND
    expect(fs.existsSync(outside)).toBe(true);

    const exported = await run(['export', '../precious', '--output', path.join(tempDir, 'x.qtap-theme')]);
    expect(exported.code).toBe(3); // NOT_FOUND
  });

  it('leaves 1.0.0 intact on disk and listed when unpacking 2.0.0 fails (S15.P10)', async () => {
    const v1 = await makeBundle('moss-v1', { ...MANIFEST, id: 'moss', name: 'Moss', version: '1.0.0' });
    expect((await run(['install', v1])).code).toBe(0);

    const v2 = await makeBundle('moss-v2', { ...MANIFEST, id: 'moss', name: 'Moss', version: '2.0.0' });
    const realWriteFile = fsp.writeFile.bind(fsp);
    const themesPrefix = `${path.resolve(themesDir())}${path.sep}`;
    let writesUnderThemes = 0;
    const writeSpy = jest.spyOn(fsp, 'writeFile').mockImplementation(async (file, data, opts) => {
      const resolved = typeof file === 'string' ? path.resolve(file) : '';
      if (resolved.startsWith(themesPrefix)) {
        writesUnderThemes++;
        if (writesUnderThemes >= 2) {
          throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
        }
      }
      return realWriteFile(file, data, opts);
    });

    try {
      const failed = await run(['install', v2, '--json']);
      expect(failed.code).toBe(1);
      expect(failed.json.error.code).toBe('ERROR');
    } finally {
      writeSpy.mockRestore();
    }

    const onDisk = JSON.parse(await fsp.readFile(path.join(themesDir(), 'moss', 'theme.json'), 'utf-8'));
    expect(onDisk.version).toBe('1.0.0');
    const listed = await run(['list', '--json']);
    expect(listed.code).toBe(0);
    expect(listed.json.data).toEqual([expect.objectContaining({ id: 'moss', version: '1.0.0' })]);
  });

  it('refuses install when themes-index.json is a directory, and sets aside non-JSON index and rebuilds it (S15.P10)', async () => {
    const mossV1 = await makeBundle('moss-v1', { ...MANIFEST, id: 'moss', name: 'Moss', version: '1.0.0' });
    expect((await run(['install', mossV1])).code).toBe(0);

    // Case A: themes-index.json is a directory -> fails and leaves moss untouched
    const indexPath = path.join(themesDir(), 'themes-index.json');
    await fsp.rm(indexPath, { force: true });
    await fsp.mkdir(indexPath, { recursive: true });

    const fernBundle = await makeBundle('fern-v1', { ...MANIFEST, id: 'fern', name: 'Fern', version: '1.0.0' });
    const dirResult = await run(['install', fernBundle, '--json']);
    expect(dirResult.code).toBe(1);
    expect(fs.existsSync(path.join(themesDir(), 'fern'))).toBe(false);
    expect((await fsp.stat(indexPath)).isDirectory()).toBe(true);

    // Case B: themes-index.json holds non-JSON text -> set aside and rebuilt with moss + fern
    await fsp.rm(indexPath, { recursive: true, force: true });
    const badText = '{ corrupt cli index';
    await fsp.writeFile(indexPath, badText);

    const rebuiltResult = await run(['install', fernBundle, '--json']);
    expect(rebuiltResult.code).toBe(0);

    const files = await fsp.readdir(themesDir());
    const damaged = files.filter((f) => f.startsWith('themes-index.json.damaged-'));
    expect(damaged).toHaveLength(1);
    expect(await fsp.readFile(path.join(themesDir(), damaged[0]), 'utf-8')).toBe(badText);

    const index = JSON.parse(await fsp.readFile(indexPath, 'utf-8'));
    expect(index.themes.map((t) => t.id).sort()).toEqual(['fern', 'moss']);
  });

  it('install of an invalid bundle returns PROBLEMS_FOUND with the validation report (S15.P10)', async () => {
    const badBundle = await makeBundle('bad-manifest', { ...MANIFEST, format: 'wrong' });
    const res = await run(['install', badBundle, '--json']);
    expect(res.code).toBe(8);
    expect(res.json.error.code).toBe('PROBLEMS_FOUND');
    expect(res.json.error.details).toMatchObject({ valid: false });
  });

  it('offline install exits 7 (CONFLICT) and changes nothing when another live process holds the theme lock (#1457)', async () => {
    const v1 = await makeBundle('moss-v1', { ...MANIFEST, id: 'moss', name: 'Moss', version: '1.0.0' });
    expect((await run(['install', v1])).code).toBe(0);

    const lockDir = path.join(themesDir(), '.locks');
    await fsp.mkdir(lockDir, { recursive: true });
    const now = new Date().toISOString();
    await fsp.writeFile(
      path.join(lockDir, 'moss.lock'),
      JSON.stringify({ pid: process.ppid, hostname: os.hostname(), startedAt: now, lastHeartbeat: now }),
    );

    const listDir = (dir) => {
      const entries = [];
      const walk = (curr) => {
        for (const e of fs.readdirSync(curr, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
          const full = path.join(curr, e.name);
          const stat = fs.lstatSync(full);
          if (e.isDirectory()) {
            entries.push({ rel: path.relative(dir, full), dir: true });
            walk(full);
          } else {
            entries.push({ rel: path.relative(dir, full), size: stat.size, mtimeMs: stat.mtimeMs });
          }
        }
      };
      walk(dir);
      return entries;
    };

    const before = listDir(themesDir());
    const v2 = await makeBundle('moss-v2', { ...MANIFEST, id: 'moss', name: 'Moss', version: '2.0.0' });
    const res = await run(['install', v2, '--json']);
    const after = listDir(themesDir());

    expect(res.code).toBe(7);
    expect(res.json.error.code).toBe('CONFLICT');
    expect(after).toEqual(before);
  });

  it('update of a registry theme records the registry name and download address (S15.P10)', async () => {
    const v1 = await makeBundle('moss-v1', { ...MANIFEST, id: 'moss', name: 'Moss', version: '1.0.0' });
    const regUrl = 'https://reg.example.com/index.json';
    const dlUrl = 'https://reg.example.com/moss-2.0.0.qtap-theme';
    await run(['registry', 'add', regUrl, '--name', 'reg']);
    const installedV1 = await engine.installThemeBundleIntoDir(themesDir(), v1, {
      kind: 'registry',
      name: 'reg',
      url: 'https://reg.example.com/moss-1.0.0.qtap-theme',
      signatureVerified: false,
    });
    expect(installedV1.ok).toBe(true);

    const v2 = await makeBundle('moss-v2', { ...MANIFEST, id: 'moss', name: 'Moss', version: '2.0.0' });
    const v2Bytes = await fsp.readFile(v2);
    const v2Sha = require('crypto').createHash('sha256').update(v2Bytes).digest('hex');
    await engine.registryCache(themesDir()).write(
      { name: 'reg', url: regUrl },
      {
        registry: { name: 'reg', url: regUrl, version: 1 },
        themes: [{
          id: 'moss',
          name: 'Moss',
          version: '2.0.0',
          author: 'Test Author',
          downloadUrl: dlUrl,
          sha256: v2Sha,
          publishedAt: '2026-01-01T00:00:00.000Z',
        }],
      },
      new Date().toISOString(),
    );

    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      arrayBuffer: async () => v2Bytes.buffer.slice(v2Bytes.byteOffset, v2Bytes.byteOffset + v2Bytes.byteLength),
    });
    try {
      const updated = await run(['update', 'moss', '--json']);
      expect(updated.code).toBe(0);
      expect(updated.json.data.updates).toEqual([
        expect.objectContaining({ id: 'moss', from: '1.0.0', to: '2.0.0', status: 'updated' }),
      ]);
    } finally {
      fetchSpy.mockRestore();
    }

    const index = JSON.parse(await fsp.readFile(path.join(themesDir(), 'themes-index.json'), 'utf-8'));
    expect(index.themes).toEqual([
      expect.objectContaining({
        id: 'moss',
        version: '2.0.0',
        source: 'registry',
        sourceUrl: dlUrl,
        registrySource: 'reg',
      }),
    ]);
  });

  it('offline update exits 7 (CONFLICT) when the only thing in the way is another process working on the theme (#1457)', async () => {
    const v1 = await makeBundle('moss-v1', { ...MANIFEST, id: 'moss', name: 'Moss', version: '1.0.0' });
    const regUrl = 'https://reg.example.com/index.json';
    await run(['registry', 'add', regUrl, '--name', 'reg']);
    // Installed from the registry, as an update needs.
    const installedV1 = await engine.installThemeBundleIntoDir(themesDir(), v1, {
      kind: 'registry',
      name: 'reg',
      url: 'https://reg.example.com/moss-1.0.0.qtap-theme',
      signatureVerified: false,
    });
    expect(installedV1.ok).toBe(true);

    const v2 = await makeBundle('moss-v2', { ...MANIFEST, id: 'moss', name: 'Moss', version: '2.0.0' });
    const v2Bytes = await fsp.readFile(v2);
    await engine.registryCache(themesDir()).write(
      { name: 'reg', url: regUrl },
      {
        registry: { name: 'reg', url: regUrl, version: 1 },
        themes: [{
          id: 'moss',
          name: 'Moss',
          version: '2.0.0',
          author: 'Test Author',
          downloadUrl: 'https://reg.example.com/moss-2.0.0.qtap-theme',
          sha256: require('crypto').createHash('sha256').update(v2Bytes).digest('hex'),
          publishedAt: '2026-01-01T00:00:00.000Z',
        }],
      },
      new Date().toISOString(),
    );

    const lockDir = path.join(themesDir(), '.locks');
    await fsp.mkdir(lockDir, { recursive: true });
    const now = new Date().toISOString();
    await fsp.writeFile(
      path.join(lockDir, 'moss.lock'),
      JSON.stringify({ pid: process.ppid, hostname: os.hostname(), startedAt: now, lastHeartbeat: now }),
    );

    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      arrayBuffer: async () => v2Bytes.buffer.slice(v2Bytes.byteOffset, v2Bytes.byteOffset + v2Bytes.byteLength),
    });
    try {
      const res = await run(['update', 'moss', '--json']);
      expect(res.code).toBe(7);
      expect(res.json.error.code).toBe('CONFLICT');
    } finally {
      fetchSpy.mockRestore();
    }
    const manifest = JSON.parse(await fsp.readFile(path.join(themesDir(), 'moss', 'theme.json'), 'utf-8'));
    expect(manifest.version).toBe('1.0.0');
  });

  it('update does not offer a lower version than the installed registry theme (#1455)', async () => {
    const v2 = await makeBundle('moss-v2', { ...MANIFEST, id: 'moss', name: 'Moss', version: '2.0.0' });
    const regUrl = 'https://reg.example.com/index.json';
    await run(['registry', 'add', regUrl, '--name', 'reg']);
    const installed = await engine.installThemeBundleIntoDir(themesDir(), v2, {
      kind: 'registry',
      name: 'reg',
      url: 'https://reg.example.com/moss-2.0.0.qtap-theme',
      signatureVerified: false,
    });
    expect(installed.ok).toBe(true);

    await engine.registryCache(themesDir()).write(
      { name: 'reg', url: regUrl },
      {
        registry: { name: 'reg', url: regUrl, version: 1 },
        themes: [{
          id: 'moss',
          name: 'Moss',
          version: '1.0.0',
          author: 'Test Author',
          downloadUrl: 'https://reg.example.com/moss-1.0.0.qtap-theme',
          sha256: '0'.repeat(64),
          publishedAt: '2026-01-01T00:00:00.000Z',
        }],
      },
      new Date().toISOString(),
    );

    const res = await run(['update', '--json']);
    expect(res.code).toBe(0);
    expect(res.json.data.updates).toEqual([]);
  });

  it('update takes, for each theme, the first registry entry this Quilltap can wear, as the app does', async () => {
    const v1 = await makeBundle('moss-v1', { ...MANIFEST, id: 'moss', name: 'Moss', version: '1.0.0' });
    const urlA = 'https://a.example.com/index.json';
    const urlB = 'https://b.example.com/index.json';
    await run(['registry', 'add', urlA, '--name', 'reg-a']);
    await run(['registry', 'add', urlB, '--name', 'reg-b']);
    const installed = await engine.installThemeBundleIntoDir(themesDir(), v1, {
      kind: 'registry',
      name: 'reg-a',
      url: 'https://a.example.com/moss-1.0.0.qtap-theme',
      signatureVerified: false,
    });
    expect(installed.ok).toBe(true);

    const v2 = await makeBundle('moss-v2', { ...MANIFEST, id: 'moss', name: 'Moss', version: '2.0.0' });
    const v2Bytes = await fsp.readFile(v2);
    const entry = (version, extra = {}) => ({
      id: 'moss',
      name: 'Moss',
      version,
      author: 'Test Author',
      downloadUrl: `https://a.example.com/moss-${version}.qtap-theme`,
      sha256: require('crypto').createHash('sha256').update(v2Bytes).digest('hex'),
      publishedAt: '2026-01-01T00:00:00.000Z',
      ...extra,
    });
    const cache = engine.registryCache(themesDir());
    // reg-a lists an entry for an earlier theme format first (never offered), then 2.0.0.
    await cache.write(
      { name: 'reg-a', url: urlA },
      { registry: { name: 'reg-a', url: urlA, version: 1 }, themes: [entry('3.0.0', { formatVersion: 1 }), entry('2.0.0')] },
      new Date().toISOString(),
    );
    // reg-b, listed later, has only the installed version: it must not hide reg-a's.
    await cache.write(
      { name: 'reg-b', url: urlB },
      { registry: { name: 'reg-b', url: urlB, version: 1 }, themes: [entry('1.0.0')] },
      new Date().toISOString(),
    );

    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      arrayBuffer: async () => v2Bytes.buffer.slice(v2Bytes.byteOffset, v2Bytes.byteOffset + v2Bytes.byteLength),
    });
    try {
      const updated = await run(['update', '--json']);
      expect(updated.code).toBe(0);
      expect(updated.json.data.updates).toEqual([
        expect.objectContaining({ id: 'moss', from: '1.0.0', to: '2.0.0', status: 'updated' }),
      ]);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('update does not offer a theme installed from a file; update <id> says why and exits 0 (#1455)', async () => {
    const v1 = await makeBundle('moss-v1', { ...MANIFEST, id: 'moss', name: 'Moss', version: '1.0.0' });
    expect((await run(['install', v1])).code).toBe(0);

    const regUrl = 'https://reg.example.com/index.json';
    await run(['registry', 'add', regUrl, '--name', 'reg']);
    await engine.registryCache(themesDir()).write(
      { name: 'reg', url: regUrl },
      {
        registry: { name: 'reg', url: regUrl, version: 1 },
        themes: [{
          id: 'moss',
          name: 'Moss',
          version: '2.0.0',
          author: 'Test Author',
          downloadUrl: 'https://reg.example.com/moss-2.0.0.qtap-theme',
          sha256: '0'.repeat(64),
          publishedAt: '2026-01-01T00:00:00.000Z',
        }],
      },
      new Date().toISOString(),
    );

    const all = await run(['update', '--json']);
    expect(all.code).toBe(0);
    expect(all.json.data.updates).toEqual([]);

    const one = await run(['update', 'moss']);
    expect(one.code).toBe(0);
    expect(one.output).toContain('"moss" was installed from a file, so it has no registry to update from.');
  });
});

describe('--json: the envelope and the exit-code table', () => {
  const schemas = loadSchemas();

  function expectData(res, schemaName) {
    expect(res.code).toBe(0);
    expect(res.json).toMatchObject({ ok: true });
    expect(checkSchema(schemas[schemaName], res.json.data)).toEqual([]);
    return res.json.data;
  }

  it('list, install, export and uninstall return their records', async () => {
    expect(expectData(await run(['list', '--json']), 'ThemeList')).toEqual([]);

    const installed = expectData(await run(['install', await makeBundle(), '--json']), 'ThemeInstalled');
    expect(installed).toMatchObject({ id: 'cli-test-theme', name: 'CLI Test Theme', version: '1.0.0' });

    const listed = expectData(await run(['list', '--json']), 'ThemeList');
    expect(listed).toEqual([expect.objectContaining({ id: 'cli-test-theme', name: 'CLI Test Theme', version: '1.0.0', source: 'file' })]);

    const out = path.join(tempDir, 'out.qtap-theme');
    expect(expectData(await run(['export', 'cli-test-theme', '-o', out, '--json']), 'ThemeExported')).toEqual({ id: 'cli-test-theme', output: out });

    expect(expectData(await run(['uninstall', 'cli-test-theme', '--json']), 'ThemeUninstalled')).toMatchObject({ id: 'cli-test-theme' });
  });

  it('prints nothing but the envelope on stdout', async () => {
    const res = await runLine(['themes', 'validate', await makeBundle(), '--json']);
    expect(() => JSON.parse(res.stdout)).not.toThrow();
    expect(res.json.data).toMatchObject({ valid: true, manifest: expect.objectContaining({ id: 'cli-test-theme' }) });
    expect(checkSchema(schemas.ThemeValidation, res.json.data)).toEqual([]);
  });

  it('an invalid bundle is PROBLEMS_FOUND with the report as details', async () => {
    const res = await run(['validate', V1_FIXTURE, '--json']);
    expect(res.code).toBe(8);
    expect(res.json.error.code).toBe('PROBLEMS_FOUND');
    expect(res.json.error.details).toMatchObject({ valid: false, refused: true });
    expect(checkSchema(schemas.ThemeValidation, res.json.error.details)).toEqual([]);
  });

  // L321: the help page offered an address, which was looked up as a path under the current folder.
  it.each([
    ['install', 'https://example.com/a.qtap-theme'],
    ['install', 'HTTP://example.com/a.qtap-theme'],
    ['validate', 'https://example.com/a.qtap-theme'],
  ])('%s refuses the address %s and asks for a file', async (command, address) => {
    const res = await run([command, address, '--json']);
    expect(res.code).toBe(2);
    expect(res.json.error).toMatchObject({ code: 'BAD_VALUE', message: expect.stringMatching(/takes a \.qtap-theme file, not a web address/) });
    expect(res.output).not.toContain(process.cwd());
    expect(fs.existsSync(themesDir())).toBe(false);
  });

  it('an unknown theme is NOT_FOUND', async () => {
    const res = await run(['uninstall', 'no-such-theme', '--json']);
    expect(res.code).toBe(3);
    expect(res.json.error).toMatchObject({ code: 'NOT_FOUND', message: 'Theme "no-such-theme" not found.' });
  });

  it('a missing argument is MISSING_ARGUMENT (2)', async () => {
    const res = await run(['registry', 'remove']);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain('Error: registry remove requires a registry name');
    expect(res.stderr).toContain('Usage: quilltap themes registry remove <name>');
  });

  it('registry add, list and remove; a taken name is CONFLICT (7)', async () => {
    const url = 'https://themes.example.com/index.json';
    const added = expectData(await run(['registry', 'add', url, '--name', 'example', '--json']), 'ThemeRegistry');
    expect(added).toEqual({ name: 'example', url, enabled: true, publicKey: null, lastFetched: null });

    const again = await run(['registry', 'add', url, '--name', 'example']);
    expect(again.code).toBe(7);
    expect(again.stderr).toContain('Error: A registry named "example" already exists.');
    expect(again.stderr).toContain('Hint: Use "quilltap themes registry remove example" first');

    expect(expectData(await run(['registry', 'list', '--json']), 'ThemeRegistryList')).toEqual([added]);
    expect(expectData(await run(['registry', 'remove', 'example', '--json']), 'ThemeRegistry')).toEqual(added);
    expect((await run(['registry', 'remove', 'example'])).code).toBe(3);
  });

  it('registry refresh and search; a registry that fails is ERROR (1) after the rest are saved', async () => {
    const good = 'https://good.example.com/index.json';
    const bad = 'https://bad.example.com/index.json';
    await run(['registry', 'add', good, '--name', 'good']);
    await run(['registry', 'add', bad, '--name', 'bad']);
    const fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
      if (url === bad) return { ok: false, status: 503 };
      const body = {
        registry: { name: 'good', url: good, version: 1 },
        themes: [{
          id: 'brass-lamp',
          name: 'Brass Lamp',
          version: '2.0.0',
          author: 'Maker',
          description: 'A warm parlour glow',
          downloadUrl: 'https://good.example.com/brass-lamp.qtap-theme',
          sha256: 'a'.repeat(64),
          publishedAt: '2026-01-01T00:00:00.000Z',
        }],
      };
      return { ok: true, status: 200, text: async () => JSON.stringify(body) };
    });
    try {
      const res = await run(['registry', 'refresh', '--json']);
      expect(res.code).toBe(1);
      expect(res.json.error.code).toBe('ERROR');
      expect(checkSchema(schemas.ThemeRegistryRefresh, res.json.error.details)).toEqual([]);
      expect(res.json.error.details).toEqual([
        { name: 'good', url: good, ok: true, themeCount: 1, error: null },
        { name: 'bad', url: bad, ok: false, themeCount: null, error: 'HTTP 503' },
      ]);
    } finally {
      fetchSpy.mockRestore();
    }

    const found = expectData(await run(['search', 'parlour', '--json']), 'ThemeSearchResults');
    expect(found).toEqual([expect.objectContaining({ id: 'brass-lamp', registry: 'good' })]);
  });

  it('update of a theme that is not installed is NOT_FOUND', async () => {
    await fsp.mkdir(path.join(themesDir(), '.cache'), { recursive: true });
    const res = await run(['update', 'no-such-theme', '--json']);
    expect(res.code).toBe(3);
    expect(res.json.error.message).toBe('Theme "no-such-theme" is not installed.');
  });

  it('search with no cached registry data returns no rows and a warning', async () => {
    const res = await run(['search', 'anything', '--json']);
    expect(expectData(res, 'ThemeSearchResults')).toEqual([]);
    expect(res.json.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'NO_REGISTRY_CACHE' })]));
  });

  it('registry refresh prints per-registry results with a warning when recording fetch dates fails (S15.P8)', async () => {
    const url = 'https://good.example.com/index.json';
    await run(['registry', 'add', url, '--name', 'good']);
    const validIndex = {
      registry: { name: 'good', url, version: 1 },
      themes: [{
        id: 'brass-lamp',
        name: 'Brass Lamp',
        version: '2.0.0',
        author: { name: 'Maker' },
        description: 'A warm parlour glow',
        downloadUrl: 'https://good.example.com/brass-lamp.qtap-theme',
        sha256: 'a'.repeat(64),
        publishedAt: '2026-01-01T00:00:00.000Z',
      }],
    };
    const fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(async () => {
      // Corrupt sources.json before markThemeSourcesFetched runs so saving dates fails.
      await fsp.writeFile(path.join(themesDir(), 'sources.json'), '{ damaged');
      return { ok: true, status: 200, text: async () => JSON.stringify(validIndex) };
    });
    try {
      const res = await run(['registry', 'refresh', '--json']);
      expect(res.code).toBe(0);
      expect(res.json.data).toEqual([
        { name: 'good', url, ok: true, themeCount: 1, error: null },
      ]);
      expect(res.json.warnings.length).toBeGreaterThan(0);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('registry refresh fails a registry whose index does not fit the schema and leaves its older cache unchanged (S15.P8)', async () => {
    const url = 'https://good.example.com/index.json';
    await run(['registry', 'add', url, '--name', 'good']);
    const validIndex = {
      registry: { name: 'good', url, version: 1 },
      themes: [{
        id: 'brass-lamp',
        name: 'Brass Lamp',
        version: '2.0.0',
        author: 'Maker',
        description: 'A warm parlour glow',
        downloadUrl: 'https://good.example.com/brass-lamp.qtap-theme',
        sha256: 'a'.repeat(64),
        publishedAt: '2026-01-01T00:00:00.000Z',
      }],
    };
    const fetchSpy = jest.spyOn(global, 'fetch')
      .mockResolvedValueOnce({ ok: true, status: 200, text: async () => JSON.stringify(validIndex) })
      .mockResolvedValueOnce({ ok: true, status: 200, text: async () => JSON.stringify({ themes: [{ id: 'bad' }] }) });
    try {
      expect((await run(['registry', 'refresh'])).code).toBe(0);
      const cacheDir = path.join(themesDir(), '.cache');
      const files = (await fsp.readdir(cacheDir)).filter((f) => f.endsWith('.json'));
      expect(files).toHaveLength(1);
      const before = await fsp.readFile(path.join(cacheDir, files[0]), 'utf-8');

      const badRes = await run(['registry', 'refresh', '--json']);
      expect(badRes.code).toBe(1);
      expect(badRes.json.error.details[0].ok).toBe(false);
      expect(await fsp.readFile(path.join(cacheDir, files[0]), 'utf-8')).toBe(before);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('registry refresh refuses an index that does not verify under the registry key, and search does not use a cached one', async () => {
    const url = 'https://keyed.example.com/index.json';
    const keys = expectData(await run(['registry', 'keygen', '--json']), 'ThemeRegistryKeys');
    await run(['registry', 'add', url, '--name', 'keyed', '--key', keys.publicKey]);
    const unsignedIndex = {
      registry: { name: 'keyed', url, version: 1 },
      themes: [{
        id: 'brass-lamp',
        name: 'Brass Lamp',
        version: '2.0.0',
        author: 'Maker',
        description: 'A warm parlour glow',
        downloadUrl: 'https://keyed.example.com/brass-lamp.qtap-theme',
        sha256: 'a'.repeat(64),
        publishedAt: '2026-01-01T00:00:00.000Z',
      }],
    };
    const cacheDir = path.join(themesDir(), '.cache');
    const fetchSpy = jest.spyOn(global, 'fetch')
      .mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify(unsignedIndex) });
    try {
      const refreshed = await run(['registry', 'refresh', '--json']);
      expect(refreshed.code).toBe(1);
      expect(refreshed.json.error.details[0]).toMatchObject({ name: 'keyed', ok: false, themeCount: null });
      expect(refreshed.json.error.details[0].error).toContain('does not verify');
      const written = await fsp.readdir(cacheDir).catch(() => []);
      expect(written.filter((f) => f.endsWith('.json'))).toEqual([]);
    } finally {
      fetchSpy.mockRestore();
    }

    // The same index put into the shared cache by some other writer is not used.
    await engine.registryCache(themesDir()).write({ name: 'keyed', url }, unsignedIndex, new Date().toISOString());
    const found = await run(['search', 'parlour', '--json']);
    expect(expectData(found, 'ThemeSearchResults')).toEqual([]);
    expect(JSON.stringify(found.json)).toContain('REGISTRY_NOT_VERIFIED');
  });

  it('search ignores an old-format cache file and reads only the new shared cache format (S15.P8)', async () => {
    const url = 'https://good.example.com/index.json';
    await run(['registry', 'add', url, '--name', 'good']);
    const cacheDir = path.join(themesDir(), '.cache');
    await fsp.mkdir(cacheDir, { recursive: true });
    await fsp.writeFile(
      path.join(cacheDir, 'good.json'),
      JSON.stringify({ themes: [{ id: 'old-only', name: 'Old Only', version: '1.0.0', description: 'parlour' }] }),
    );

    const oldSearch = await run(['search', 'parlour', '--json']);
    expect(expectData(oldSearch, 'ThemeSearchResults')).toEqual([]);
  });

  it('registry keygen and sign; a bad key is BAD_VALUE (2)', async () => {
    const keys = expectData(await run(['registry', 'keygen', '--json']), 'ThemeRegistryKeys');
    expect(keys.privateKey).toMatch(/^ed25519:/);

    const regDir = path.join(tempDir, 'registry');
    await fsp.mkdir(regDir, { recursive: true });
    await fsp.writeFile(path.join(regDir, 'index.json'), '{"themes":[]}');
    const signed = expectData(await run(['registry', 'sign', regDir, '--key', keys.privateKey, '--json']), 'ThemeRegistrySignature');
    expect(signed).toMatchObject({ dir: regDir, fileCount: 1 });

    const notAKey = path.join(tempDir, 'not-a-key.txt');
    await fsp.writeFile(notAKey, 'hello');
    const bad = await run(['registry', 'sign', regDir, '--key', notAKey]);
    expect(bad.code).toBe(2);
    expect(bad.stderr).toContain('Error: Invalid key format. Expected "ed25519:<base64>".');
  });
});

describe('registry keygen and sign address no instance (#566)', () => {
  let savedEnv;
  let homedirSpy;
  let scratchHome;

  beforeEach(() => {
    savedEnv = { HOME: process.env.HOME, QUILLTAP_DATA_DIR: process.env.QUILLTAP_DATA_DIR, APPDATA: process.env.APPDATA };
    scratchHome = path.join(tempDir, 'empty-home');
    fs.mkdirSync(scratchHome);
    process.env.HOME = scratchHome;
    process.env.APPDATA = path.join(scratchHome, 'AppData', 'Roaming');
    delete process.env.QUILLTAP_DATA_DIR;
    homedirSpy = jest.spyOn(os, 'homedir').mockReturnValue(scratchHome);
  });

  afterEach(() => {
    homedirSpy.mockRestore();
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('writes and signs with an empty home folder, with no instance warning', async () => {
    const keyDir = path.join(tempDir, 'keys');
    const keygen = await runLine(['themes', 'registry', 'keygen', '--output', keyDir, '--json']);
    expect(keygen.code).toBe(0);
    expect(keygen.json.instance).toBeNull();
    expect(keygen.json.warnings.map((w) => w.code)).not.toContain('DEFAULT_INSTANCE');
    expect(fs.readdirSync(keyDir).length).toBeGreaterThan(0);

    const regDir = path.join(tempDir, 'registry');
    await fsp.mkdir(regDir, { recursive: true });
    await fsp.writeFile(path.join(regDir, 'index.json'), '{"themes":[]}');
    const sign = await runLine(['themes', 'registry', 'sign', regDir, '--key', keygen.json.data.privateKeyPath, '--json']);
    expect(sign.code).toBe(0);
    expect(sign.json.instance).toBeNull();
    expect(sign.json.warnings.map((w) => w.code)).not.toContain('DEFAULT_INSTANCE');

    // Nothing was created under the empty home: no registry, no platform default.
    expect(fs.readdirSync(scratchHome)).toEqual([]);
  });
});

describe('icon overrides', () => {
  async function iconBundle(icons) {
    const dir = await writeBundleDir(path.join(tempDir, 'icons'), { ...MANIFEST, icons });
    await fsp.mkdir(path.join(dir, 'icons'), { recursive: true });
    await fsp.writeFile(path.join(dir, 'icons/chat.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    await fsp.writeFile(path.join(dir, 'icons/chat.png'), 'not really');
    return engine.validateThemeDirectory(dir);
  }

  it('accepts an .svg override of an app icon', async () => {
    const result = await iconBundle({ chat: 'icons/chat.svg' });
    expect(result.errors).toEqual([]);
    expect(result.valid).toBe(true);
  });

  it.each([
    ['an asset that is not .svg or .webp', { chat: 'icons/chat.png' }, 'must be .svg or .webp'],
    ['a climbing path', { chat: '../../../etc/passwd.svg' }, 'Must be a path inside the bundle'],
    ['an absolute path', { chat: '/etc/passwd.svg' }, 'Must be a path inside the bundle'],
    ['a name that is no app icon', { 'not-an-icon-zz': 'icons/chat.svg' }, 'not an app icon'],
  ])('refuses %s', async (_label, icons, message) => {
    const result = await iconBundle(icons);
    expect(result.valid).toBe(false);
    expect(result.errors.join(' ')).toContain(message);
  });
});

describe('which instance `themes` addresses (#505)', () => {
  let scratchHome;
  let homedirSpy;
  let savedEnv;

  /** Run a themes subcommand with exactly these arguments (no --data-dir added). */
  async function runBare(args) {
    const res = await runLine(['themes', ...args]);
    return { code: res.code, output: `${res.stdout}\n${res.stderr}`.replace(/\x1b\[[0-9;]*m/g, '') };
  }

  beforeEach(() => {
    savedEnv = {
      QUILLTAP_DATA_DIR: process.env.QUILLTAP_DATA_DIR,
      APPDATA: process.env.APPDATA,
      HOME: process.env.HOME,
    };
    delete process.env.QUILLTAP_DATA_DIR;
    scratchHome = path.join(tempDir, 'home');
    fs.mkdirSync(scratchHome, { recursive: true });
    process.env.HOME = scratchHome;
    process.env.APPDATA = path.join(scratchHome, 'AppData', 'Roaming');
    // Under Jest on macOS os.homedir() ignores a test's HOME, so the registry
    // (and the platform default) are pointed at the scratch folder directly.
    homedirSpy = jest.spyOn(os, 'homedir').mockReturnValue(scratchHome);

    const { getInstancesPath } = require('../instances');
    const { platformAppDir } = require('../cli-core.generated');
    for (const p of [getInstancesPath(), platformAppDir(process.platform, process.env, os.homedir())]) {
      if (!path.resolve(p).startsWith(tempDir + path.sep)) {
        throw new Error(`Refusing to run: ${p} is outside the test folder ${tempDir}`);
      }
    }
  });

  afterEach(() => {
    homedirSpy.mockRestore();
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  function registerScratchInstances() {
    const { upsertInstance, setDefaultInstance } = require('../instances');
    const alpha = path.join(tempDir, 'alpha');
    const beta = path.join(tempDir, 'beta');
    fs.mkdirSync(alpha, { recursive: true });
    fs.mkdirSync(beta, { recursive: true });
    upsertInstance('Alpha', { instancePath: alpha });
    upsertInstance('Beta', { instancePath: beta });
    setDefaultInstance('Alpha');
    return { alpha, beta };
  }

  it('installs into and lists the registered default instance when no flag names one', async () => {
    const { alpha, beta } = registerScratchInstances();
    const bundle = await makeBundle();

    const installed = await runBare(['install', bundle]);
    expect(installed.code).toBe(0);
    expect(fs.existsSync(path.join(alpha, 'themes', MANIFEST.id, 'theme.json'))).toBe(true);
    expect(fs.existsSync(path.join(beta, 'themes'))).toBe(false);
    expect(fs.existsSync(path.join(scratchHome, 'Library', 'Application Support', 'Quilltap', 'themes'))).toBe(false);
    expect(fs.existsSync(path.join(scratchHome, '.quilltap', 'themes'))).toBe(false);

    const listed = await runBare(['list']);
    expect(listed.code).toBe(0);
    expect(listed.output).toContain(MANIFEST.id);
  });

  it('agrees with the resolver every other subcommand uses', async () => {
    registerScratchInstances();
    const { resolveDataDirAndPassphrase } = require('../db-helpers');
    const { dataDir: resolvedData } = resolveDataDirAndPassphrase({});
    const bundle = await makeBundle();

    expect((await runBare(['install', bundle])).code).toBe(0);
    expect(fs.existsSync(path.join(path.dirname(resolvedData), 'themes', MANIFEST.id))).toBe(true);
  });

  it('--instance and --data-dir still win over the default', async () => {
    const { alpha, beta } = registerScratchInstances();
    const bundle = await makeBundle();

    expect((await runBare(['install', bundle, '--instance', 'Beta'])).code).toBe(0);
    expect(fs.existsSync(path.join(beta, 'themes', MANIFEST.id))).toBe(true);

    expect((await runBare(['install', bundle, '--data-dir', dataDir])).code).toBe(0);
    expect(fs.existsSync(path.join(dataDir, 'themes', MANIFEST.id))).toBe(true);
    expect(fs.existsSync(path.join(alpha, 'themes'))).toBe(false);
  });

  it('QUILLTAP_DATA_DIR still wins over the default', async () => {
    const { alpha } = registerScratchInstances();
    process.env.QUILLTAP_DATA_DIR = dataDir;
    const bundle = await makeBundle();

    expect((await runBare(['install', bundle])).code).toBe(0);
    expect(fs.existsSync(path.join(dataDir, 'themes', MANIFEST.id))).toBe(true);
    expect(fs.existsSync(path.join(alpha, 'themes'))).toBe(false);
  });

  it('refuses --instance together with --data-dir', async () => {
    registerScratchInstances();
    const result = await runBare(['list', '--instance', 'Beta', '--data-dir', dataDir]);
    expect(result.code).toBe(2); // FLAG_CONFLICT, a usage error
    expect(result.output).toContain('not both');
  });
});

describe('when a server is running for the instance (S15.P18)', () => {
  const { writeServerLock, fetchWithStatus, jsonResponse, apiCalls } = require('./helpers/server-stub');

  let savedFetch;

  beforeEach(() => {
    savedFetch = global.fetch;
  });

  afterEach(() => {
    if (savedFetch === undefined) delete global.fetch;
    else global.fetch = savedFetch;
  });

  function snapshotTree(dir) {
    if (!fs.existsSync(dir)) return null;
    const out = [];
    const walk = (curr) => {
      for (const entry of fs.readdirSync(curr, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const full = path.join(curr, entry.name);
        const stat = fs.lstatSync(full);
        out.push({
          rel: path.relative(dir, full),
          kind: entry.isDirectory() ? 'dir' : 'file',
          size: stat.size,
          mtimeMs: stat.mtimeMs,
        });
        if (entry.isDirectory()) walk(full);
      }
    };
    walk(dir);
    return out;
  }

  async function runServer(args, root = dataDir) {
    const res = await runLine(['themes', ...args, '--data-dir', root, '-p', '3999']);
    return {
      code: res.code,
      stdout: res.stdout.replace(/\x1b\[[0-9;]*m/g, ''),
      stderr: res.stderr.replace(/\x1b\[[0-9;]*m/g, ''),
      json: res.json,
    };
  }

  async function runOffline(args, root) {
    const res = await runLine(['themes', ...args, '--data-dir', root]);
    return {
      code: res.code,
      stdout: res.stdout.replace(/\x1b\[[0-9;]*m/g, ''),
      stderr: res.stderr.replace(/\x1b\[[0-9;]*m/g, ''),
      json: res.json,
    };
  }

  it('install delegates multipart upload to POST ?action=install, writes nothing locally, and matches offline output', async () => {
    const bundle = await makeBundle('moss', { ...MANIFEST, id: 'moss', name: 'Moss', version: '1.0.0' });
    const offlineRoot = path.join(tempDir, 'offline-install');
    await fsp.mkdir(offlineRoot, { recursive: true });
    const offline = await runOffline(['install', bundle], offlineRoot);

    const lock = writeServerLock(dataDir);
    let capturedForm = null;
    global.fetch = fetchWithStatus(lock, async (url, init) => {
      const u = new URL(url);
      if (u.pathname === '/api/v1/themes' && u.searchParams.get('action') === 'install' && init.method === 'POST') {
        capturedForm = init.body;
        return jsonResponse(201, { message: 'Theme installed successfully', themeId: 'moss', version: '1.0.0' });
      }
      return jsonResponse(404, { error: 'unexpected route' });
    });

    const before = snapshotTree(themesDir());
    const online = await runServer(['install', bundle]);
    const after = snapshotTree(themesDir());

    expect(online.code).toBe(0);
    expect(online.code).toBe(offline.code);
    expect(online.stdout).toBe(offline.stdout.replace(offlineRoot, dataDir));
    expect(after).toEqual(before);
    expect(apiCalls(global.fetch)).toHaveLength(1);
    expect(capturedForm).toBeInstanceOf(FormData);
    const uploaded = capturedForm.get('theme');
    expect(uploaded).toBeTruthy();
    expect(uploaded.name).toBe('moss.qtap-theme');
  });

  it('uninstall delegates to DELETE /api/v1/themes/<id>, writes nothing locally, and matches offline output', async () => {
    const bundle = await makeBundle('moss', { ...MANIFEST, id: 'moss', name: 'Moss', version: '1.0.0' });
    const offlineRoot = path.join(tempDir, 'offline-uninstall');
    await fsp.mkdir(offlineRoot, { recursive: true });
    await runOffline(['install', bundle], offlineRoot);
    await runOffline(['install', bundle], dataDir);

    const offline = await runOffline(['uninstall', 'moss'], offlineRoot);

    const lock = writeServerLock(dataDir);
    global.fetch = fetchWithStatus(lock, async (url, init) => {
      const u = new URL(url);
      if (u.pathname === '/api/v1/themes/moss' && init.method === 'DELETE') {
        return jsonResponse(200, { message: 'Theme "Moss" uninstalled successfully' });
      }
      return jsonResponse(404, { error: 'unexpected route' });
    });

    const before = snapshotTree(themesDir());
    const online = await runServer(['uninstall', 'moss']);
    const after = snapshotTree(themesDir());

    expect(online.code).toBe(0);
    expect(online.code).toBe(offline.code);
    expect(online.stdout).toBe(offline.stdout);
    expect(after).toEqual(before);
    expect(apiCalls(global.fetch)).toHaveLength(1);
  });

  it('update delegates to POST ?action=install-registry, uses the server version, writes nothing locally, and matches offline output', async () => {
    const v1 = await makeBundle('moss-v1', { ...MANIFEST, id: 'moss', name: 'Moss', version: '1.0.0' });
    const v2 = await makeBundle('moss-v2', { ...MANIFEST, id: 'moss', name: 'Moss', version: '2.0.0' });
    const v2Bytes = await fsp.readFile(v2);
    const v2Sha = require('crypto').createHash('sha256').update(v2Bytes).digest('hex');
    const regUrl = 'https://reg.example.com/index.json';
    const dlUrl = 'https://reg.example.com/moss-2.0.0.qtap-theme';
    const indexDoc = {
      registry: { name: 'reg', url: regUrl, version: 1 },
      themes: [{
        id: 'moss',
        name: 'Moss',
        version: '2.0.0',
        author: 'Test Author',
        downloadUrl: dlUrl,
        sha256: v2Sha,
        publishedAt: '2026-01-01T00:00:00.000Z',
      }],
    };

    const offlineRoot = path.join(tempDir, 'offline-update');
    await fsp.mkdir(offlineRoot, { recursive: true });
    for (const root of [offlineRoot, dataDir]) {
      await engine.installThemeBundleIntoDir(path.join(root, 'themes'), v1, {
        kind: 'registry',
        name: 'reg',
        url: 'https://reg.example.com/moss-1.0.0.qtap-theme',
        signatureVerified: false,
      });
      await runOffline(['registry', 'add', regUrl, '--name', 'reg'], root);
      await engine.registryCache(path.join(root, 'themes')).write({ name: 'reg', url: regUrl }, indexDoc, new Date().toISOString());
    }

    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => v2Bytes.buffer.slice(v2Bytes.byteOffset, v2Bytes.byteOffset + v2Bytes.byteLength),
    }));
    const offline = await runOffline(['update', 'moss'], offlineRoot);

    const lock = writeServerLock(dataDir);
    const bodies = [];
    global.fetch = fetchWithStatus(lock, async (url, init) => {
      const u = new URL(url);
      if (u.pathname === '/api/v1/themes' && u.searchParams.get('action') === 'install-registry' && init.method === 'POST') {
        bodies.push(JSON.parse(init.body));
        return jsonResponse(201, { message: 'Theme installed from registry', themeId: 'moss', version: '2.0.0' });
      }
      return jsonResponse(404, { error: 'unexpected route' });
    });

    const before = snapshotTree(themesDir());
    const online = await runServer(['update', 'moss']);
    const after = snapshotTree(themesDir());

    expect(online.code).toBe(0);
    expect(online.code).toBe(offline.code);
    expect(online.stdout).toBe(offline.stdout);
    expect(after).toEqual(before);
    expect(bodies).toEqual([{ themeId: 'moss', registryUrl: regUrl }]);

    // Verify update reports the version the server answered (e.g. 2.1.0), not just the cached 2.0.0
    global.fetch = fetchWithStatus(lock, async (url, init) => {
      const u = new URL(url);
      if (u.pathname === '/api/v1/themes' && u.searchParams.get('action') === 'install-registry' && init.method === 'POST') {
        return jsonResponse(201, { message: 'Theme installed from registry', themeId: 'moss', version: '2.1.0' });
      }
      return jsonResponse(404, { error: 'unexpected route' });
    });
    const bumped = await runServer(['update', 'moss', '--json']);
    expect(bumped.code).toBe(0);
    expect(bumped.json.data.updates).toEqual([
      expect.objectContaining({ id: 'moss', from: '1.0.0', to: '2.1.0', status: 'updated' }),
    ]);
  });

  it('registry add delegates to POST ?action=add-source with derived name, writes nothing locally, and matches offline output', async () => {
    const url = 'https://themes.example.com/index.json';
    const offlineRoot = path.join(tempDir, 'offline-reg-add');
    await fsp.mkdir(offlineRoot, { recursive: true });
    const offline = await runOffline(['registry', 'add', url], offlineRoot);

    const lock = writeServerLock(dataDir);
    const bodies = [];
    global.fetch = fetchWithStatus(lock, async (reqUrl, init) => {
      const u = new URL(reqUrl);
      if (u.pathname === '/api/v1/themes' && u.searchParams.get('action') === 'add-source' && init.method === 'POST') {
        const body = JSON.parse(init.body);
        bodies.push(body);
        return jsonResponse(201, {
          message: 'Registry source added',
          source: { name: body.name, url: body.url, enabled: true, publicKey: body.publicKey || null, lastFetched: null },
        });
      }
      return jsonResponse(404, { error: 'unexpected route' });
    });

    const before = snapshotTree(themesDir());
    const online = await runServer(['registry', 'add', url]);
    const after = snapshotTree(themesDir());

    expect(online.code).toBe(0);
    expect(online.code).toBe(offline.code);
    expect(online.stdout).toBe(offline.stdout);
    expect(after).toEqual(before);
    expect(bodies).toEqual([{ url, name: 'themes-example-com' }]);
  });

  it('registry remove delegates to POST ?action=remove-source, writes nothing locally, and matches offline output', async () => {
    const url = 'https://themes.example.com/index.json';
    const offlineRoot = path.join(tempDir, 'offline-reg-remove');
    await fsp.mkdir(offlineRoot, { recursive: true });
    await runOffline(['registry', 'add', url, '--name', 'example'], offlineRoot);
    const offline = await runOffline(['registry', 'remove', 'example'], offlineRoot);

    const lock = writeServerLock(dataDir);
    const bodies = [];
    global.fetch = fetchWithStatus(lock, async (reqUrl, init) => {
      const u = new URL(reqUrl);
      if (u.pathname === '/api/v1/themes' && u.searchParams.get('action') === 'remove-source' && init.method === 'POST') {
        const body = JSON.parse(init.body);
        bodies.push(body);
        return jsonResponse(200, {
          message: `Registry source "${body.name}" removed`,
          source: { name: 'example', url, enabled: true, publicKey: null, lastFetched: null },
        });
      }
      return jsonResponse(404, { error: 'unexpected route' });
    });

    const before = snapshotTree(themesDir());
    const online = await runServer(['registry', 'remove', 'example']);
    const after = snapshotTree(themesDir());

    expect(online.code).toBe(0);
    expect(online.code).toBe(offline.code);
    expect(online.stdout).toBe(offline.stdout);
    expect(after).toEqual(before);
    expect(bodies).toEqual([{ name: 'example' }]);
  });

  it('registry refresh delegates to POST ?action=refresh, writes nothing locally, and matches offline output', async () => {
    const url = 'https://good.example.com/index.json';
    const offlineRoot = path.join(tempDir, 'offline-reg-refresh');
    await fsp.mkdir(offlineRoot, { recursive: true });
    await runOffline(['registry', 'add', url, '--name', 'good'], offlineRoot);
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        registry: { name: 'good', url, version: 1 },
        themes: [{
          id: 'moss',
          name: 'Moss',
          version: '1.0.0',
          author: 'Maker',
          downloadUrl: 'https://good.example.com/moss.qtap-theme',
          sha256: 'a'.repeat(64),
          publishedAt: '2026-01-01T00:00:00.000Z',
        }],
      }),
    }));
    const offline = await runOffline(['registry', 'refresh'], offlineRoot);

    const lock = writeServerLock(dataDir);
    global.fetch = fetchWithStatus(lock, async (reqUrl, init) => {
      const u = new URL(reqUrl);
      if (u.pathname === '/api/v1/themes' && u.searchParams.get('action') === 'refresh' && init.method === 'POST') {
        return jsonResponse(200, {
          message: 'Refreshed registries, found 1 themes',
          themeCount: 1,
          registries: [{ name: 'good', url, ok: true, themeCount: 1, error: null }],
        });
      }
      return jsonResponse(404, { error: 'unexpected route' });
    });

    const before = snapshotTree(themesDir());
    const online = await runServer(['registry', 'refresh']);
    const after = snapshotTree(themesDir());

    expect(online.code).toBe(0);
    expect(online.code).toBe(offline.code);
    expect(online.stdout).toBe(offline.stdout);
    expect(after).toEqual(before);
    expect(apiCalls(global.fetch)).toHaveLength(1);
  });

  it('fails without writing anything when a server is located and unreachable, or answers 500', async () => {
    const bundle = await makeBundle('moss', { ...MANIFEST, id: 'moss', name: 'Moss', version: '1.0.0' });
    const regUrl = 'https://reg.example.com/index.json';
    const dlUrl = 'https://reg.example.com/moss-2.0.0.qtap-theme';
    await engine.installThemeBundleIntoDir(themesDir(), bundle, {
      kind: 'registry',
      name: 'reg',
      url: 'https://reg.example.com/moss-1.0.0.qtap-theme',
      signatureVerified: false,
    });
    await runOffline(['registry', 'add', regUrl, '--name', 'reg'], dataDir);
    await engine.registryCache(themesDir()).write(
      { name: 'reg', url: regUrl },
      {
        registry: { name: 'reg', url: regUrl, version: 1 },
        themes: [{
          id: 'moss',
          name: 'Moss',
          version: '2.0.0',
          author: 'Maker',
          downloadUrl: dlUrl,
          sha256: 'a'.repeat(64),
          publishedAt: '2026-01-01T00:00:00.000Z',
        }],
      },
      new Date().toISOString(),
    );
    const lock = writeServerLock(dataDir);

    const commands = [
      ['install', bundle],
      ['uninstall', 'moss'],
      ['update', 'moss'],
      ['registry', 'add', 'https://other.example.com/index.json', '--name', 'other'],
      ['registry', 'remove', 'reg'],
      ['registry', 'refresh'],
    ];

    global.fetch = jest.fn(async () => {
      const err = new Error('connect ECONNREFUSED');
      err.cause = { code: 'ECONNREFUSED' };
      throw err;
    });
    const beforeUnreachable = snapshotTree(themesDir());
    for (const cmd of commands) {
      const res = await runServer(cmd);
      expect(res.code).toBe(6);
      expect(res.stderr).toMatch(/Nothing answered|connection was refused/i);
    }
    expect(snapshotTree(themesDir())).toEqual(beforeUnreachable);

    global.fetch = fetchWithStatus(lock, async () => jsonResponse(500, { error: 'Server refused theme write' }));
    const before500 = snapshotTree(themesDir());
    for (const cmd of commands) {
      const res = await runServer(cmd);
      expect(res.code).toBe(1);
      expect(res.stderr).toContain('Server refused theme write');
    }
    expect(snapshotTree(themesDir())).toEqual(before500);
  });

  it('refuses to write beside a held lock that records no address', async () => {
    const bundle = await makeBundle('moss', { ...MANIFEST, id: 'moss', name: 'Moss', version: '1.0.0' });
    await runOffline(['install', bundle], dataDir);
    await runOffline(['registry', 'add', 'https://reg.example.com/index.json', '--name', 'reg'], dataDir);
    // Another live process holds the lock (this process's own id reads as stale).
    writeServerLock(dataDir, { pid: process.ppid });
    global.fetch = jest.fn(async () => { throw new Error('no request is expected'); });
    const before = snapshotTree(themesDir());

    for (const cmd of [
      ['install', bundle],
      ['uninstall', 'moss'],
      ['registry', 'add', 'https://other.example.com/index.json', '--name', 'other'],
      ['registry', 'remove', 'reg'],
      ['registry', 'refresh'],
    ]) {
      const res = await runOffline(cmd, dataDir);
      expect(res.code).toBe(7);
      expect(res.stderr).toContain('appears to be running');
    }
    expect(global.fetch).not.toHaveBeenCalled();
    expect(snapshotTree(themesDir())).toEqual(before);
  });

  it('update says which themes were already updated when the server then fails', async () => {
    const regUrl = 'https://reg.example.com/index.json';
    for (const id of ['fern', 'moss']) {
      const bundle = await makeBundle(id, { ...MANIFEST, id, name: id, version: '1.0.0' });
      await engine.installThemeBundleIntoDir(themesDir(), bundle, {
        kind: 'registry',
        name: 'reg',
        url: `https://reg.example.com/${id}-1.0.0.qtap-theme`,
        signatureVerified: false,
      });
    }
    await runOffline(['registry', 'add', regUrl, '--name', 'reg'], dataDir);
    const offered = (id) => ({
      id,
      name: id,
      version: '2.0.0',
      author: 'Maker',
      downloadUrl: `https://reg.example.com/${id}-2.0.0.qtap-theme`,
      sha256: 'a'.repeat(64),
      publishedAt: '2026-01-01T00:00:00.000Z',
    });
    await engine.registryCache(themesDir()).write(
      { name: 'reg', url: regUrl },
      { registry: { name: 'reg', url: regUrl, version: 1 }, themes: [offered('fern'), offered('moss')] },
      new Date().toISOString(),
    );
    const lock = writeServerLock(dataDir);
    let installs = 0;
    global.fetch = fetchWithStatus(lock, async () => {
      installs += 1;
      return installs === 1
        ? jsonResponse(200, { success: true, themeId: 'fern', version: '2.0.0' })
        : jsonResponse(500, { error: 'Registry installation failed: no space left' });
    });

    const res = await runServer(['update', '--json']);

    expect(res.code).toBe(1);
    expect(res.json.error.details.updates).toEqual([
      expect.objectContaining({ id: 'fern', status: 'updated', to: '2.0.0' }),
      expect.objectContaining({ id: 'moss', status: 'failed', error: expect.stringContaining('no space left') }),
    ]);
  });

  it('maps 409 on registry add to exit 7 and 404 on registry remove to exit 3', async () => {
    const lock = writeServerLock(dataDir);
    global.fetch = fetchWithStatus(lock, async (reqUrl) => {
      const u = new URL(reqUrl);
      if (u.searchParams.get('action') === 'add-source') {
        return jsonResponse(409, { error: 'A registry source named "dup" already exists' });
      }
      if (u.searchParams.get('action') === 'remove-source') {
        return jsonResponse(404, { error: 'Registry source "ghost" not found' });
      }
      return jsonResponse(404, { error: 'unexpected' });
    });

    const dup = await runServer(['registry', 'add', 'https://dup.example.com/index.json', '--name', 'dup']);
    expect(dup.code).toBe(7);

    const ghost = await runServer(['registry', 'remove', 'ghost']);
    expect(ghost.code).toBe(3);
  });

  it('fails with an older-server message when registry refresh answers without registries', async () => {
    const lock = writeServerLock(dataDir);
    global.fetch = fetchWithStatus(lock, async () => jsonResponse(200, { message: 'Refreshed', themeCount: 2 }));

    const res = await runServer(['registry', 'refresh']);
    expect(res.code).toBe(1);
    expect(res.stderr).toMatch(/older than this CLI/i);
  });

  it('fails install of an invalid bundle with PROBLEMS_FOUND without calling any server route', async () => {
    const bad = await makeBundle('bad', { ...MANIFEST, format: 'wrong' });
    const lock = writeServerLock(dataDir);
    global.fetch = fetchWithStatus(lock, async () => jsonResponse(201, { themeId: 'bad', version: '1.0.0' }));

    const res = await runServer(['install', bad]);
    expect(res.code).toBe(8);
    expect(apiCalls(global.fetch)).toEqual([]);
  });

  it('gate: every mutating command succeeds against a stub server even when themes/ is read-only', async () => {
    if (typeof process.getuid === 'function' && process.getuid() === 0) return;

    const v1 = await makeBundle('moss', { ...MANIFEST, id: 'moss', name: 'Moss', version: '1.0.0' });
    const regUrl = 'https://reg.example.com/index.json';
    const dlUrl = 'https://reg.example.com/moss-2.0.0.qtap-theme';
    await runOffline(['install', v1], dataDir);
    await runOffline(['registry', 'add', regUrl, '--name', 'reg'], dataDir);
    await engine.registryCache(themesDir()).write(
      { name: 'reg', url: regUrl },
      {
        registry: { name: 'reg', url: regUrl, version: 1 },
        themes: [{
          id: 'moss',
          name: 'Moss',
          version: '2.0.0',
          author: 'Maker',
          downloadUrl: dlUrl,
          sha256: 'a'.repeat(64),
          publishedAt: '2026-01-01T00:00:00.000Z',
        }],
      },
      new Date().toISOString(),
    );

    const lock = writeServerLock(dataDir);
    global.fetch = fetchWithStatus(lock, async (reqUrl, init) => {
      const u = new URL(reqUrl);
      const action = u.searchParams.get('action');
      if (u.pathname === '/api/v1/themes' && init.method === 'POST') {
        if (action === 'install') return jsonResponse(201, { message: 'ok', themeId: 'moss', version: '1.0.0' });
        if (action === 'install-registry') return jsonResponse(201, { message: 'ok', themeId: 'moss', version: '2.0.0' });
        if (action === 'add-source') {
          const b = JSON.parse(init.body);
          return jsonResponse(201, { message: 'ok', source: { name: b.name, url: b.url, enabled: true, publicKey: null, lastFetched: null } });
        }
        if (action === 'remove-source') {
          const b = JSON.parse(init.body);
          return jsonResponse(200, { message: 'ok', source: { name: b.name, url: regUrl, enabled: true, publicKey: null, lastFetched: null } });
        }
        if (action === 'refresh') {
          return jsonResponse(200, {
            message: 'ok',
            themeCount: 1,
            registries: [{ name: 'reg', url: regUrl, ok: true, themeCount: 1, error: null }],
          });
        }
      }
      if (u.pathname === '/api/v1/themes/moss' && init.method === 'DELETE') {
        return jsonResponse(200, { message: 'ok' });
      }
      return jsonResponse(404, { error: 'unexpected' });
    });

    const chmodTree = (dir, dirMode, fileMode) => {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
          chmodTree(full, dirMode, fileMode);
          fs.chmodSync(full, dirMode);
        } else {
          fs.chmodSync(full, fileMode);
        }
      }
      fs.chmodSync(dir, dirMode);
    };

    const restoreTree = (dir) => {
      fs.chmodSync(dir, 0o755);
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) restoreTree(full);
        else fs.chmodSync(full, 0o644);
      }
    };

    chmodTree(themesDir(), 0o555, 0o444);
    try {
      expect((await runServer(['install', v1])).code).toBe(0);
      expect((await runServer(['uninstall', 'moss'])).code).toBe(0);
      expect((await runServer(['update', 'moss'])).code).toBe(0);
      expect((await runServer(['registry', 'add', 'https://new.example.com/index.json', '--name', 'added'])).code).toBe(0);
      expect((await runServer(['registry', 'remove', 'reg'])).code).toBe(0);
      expect((await runServer(['registry', 'refresh'])).code).toBe(0);
    } finally {
      restoreTree(themesDir());
    }
  });
});
