/**
 * The CLI keeps the server it downloads in a per-version cache of its own
 * (#507).
 *
 * The CLI and the desktop shell used one folder and one `.version` file, and
 * each deleted the folder before extracting its own version, so switching
 * between them cost a full download every time and could delete the files of
 * a server that was running. The CLI now keeps `<root>/<version>/` under a
 * root the shell never uses (`…/Quilltap/cli-standalone`), installs each
 * version by extracting beside it and renaming it into place, keeps three
 * versions, and never removes one whose server is running.
 *
 * `HOME`, `XDG_CACHE_HOME` and `LOCALAPPDATA` point at a temporary folder.
 * The release host is a local server (the `https` module is replaced by one
 * that sends every request there over plain HTTP) and the extractor is a stub
 * that writes a fake `server.js`.
 *
 * @jest-environment node
 */

'use strict';

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

let mockTargetPort = 0;
const mockExtract = jest.fn();

jest.mock('https', () => {
  const realHttp = jest.requireActual('http');
  return {
    get: (url, opts, cb) => {
      const u = new URL(url);
      return realHttp.get(`http://127.0.0.1:${mockTargetPort}${u.pathname}${u.search}`, opts, cb);
    },
  };
});

jest.mock('../tar-extract', () => ({
  extractTarGz: (...args) => mockExtract(...args),
}));

const downloadManager = require('../download-manager');

const ENV_KEYS = ['HOME', 'XDG_CACHE_HOME', 'LOCALAPPDATA'];

let server;
let sockets;
let requests;
let tmp;
let savedEnv;

/** The platform cache folder the CLI and the shell both live under. */
function platformCacheBase() {
  if (process.platform === 'darwin') return path.join(tmp, 'Library', 'Caches', 'Quilltap');
  if (process.platform === 'win32') return path.join(tmp, 'Quilltap');
  return path.join(tmp, '.cache', 'quilltap');
}

/** A PID that belonged to a process which has already exited. */
function deadPid() {
  return spawnSync(process.execPath, ['-e', '0']).pid;
}

/** Write a complete cached version, optionally "last started" at `startedAt` (ms). */
function makeComplete(root, version, { startedAt, body = version } = {}) {
  const dir = path.join(root, version);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'server.js'), `// ${body}`);
  fs.writeFileSync(path.join(dir, '.version'), version);
  if (startedAt !== undefined) {
    const marker = path.join(dir, '.last-started');
    fs.writeFileSync(marker, '');
    const t = new Date(startedAt);
    fs.utimesSync(marker, t, t);
  }
  return dir;
}

/** Every file under `dir`, relative, with its contents. */
function snapshot(dir) {
  const out = {};
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) walk(p);
      else out[path.relative(dir, p)] = fs.readFileSync(p, 'utf8');
    }
  };
  walk(dir);
  return out;
}

beforeEach(async () => {
  sockets = [];
  requests = [];
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-cli-cache-'));
  savedEnv = {};
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  process.env.HOME = tmp;
  process.env.XDG_CACHE_HOME = path.join(tmp, '.cache');
  process.env.LOCALAPPDATA = tmp;

  // Never let a test reach the real cache.
  const root = downloadManager.getCacheRoot();
  if (!root.startsWith(tmp + path.sep)) {
    throw new Error(`The cache root ${root} is outside the test's temporary folder; refusing to run.`);
  }

  mockExtract.mockReset();
  mockExtract.mockImplementation(async (tarball, dest) => {
    fs.writeFileSync(path.join(dest, 'server.js'), '// fresh');
  });

  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});

  await new Promise((resolve) => {
    server = http.createServer((req, res) => {
      requests.push(req.url);
      res.writeHead(200, { 'Content-Length': '7' });
      res.end('tarball');
    });
    server.on('connection', (s) => sockets.push(s));
    server.listen(0, '127.0.0.1', () => {
      mockTargetPort = server.address().port;
      resolve();
    });
  });
});

afterEach(async () => {
  jest.restoreAllMocks();
  for (const s of sockets) s.destroy();
  await new Promise((resolve) => server.close(resolve));
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('the cache root', () => {
  it('is cli-standalone under the platform cache, not the shared standalone folder', () => {
    const root = downloadManager.getCacheRoot();
    expect(root).toBe(path.join(platformCacheBase(), 'cli-standalone'));
    expect(downloadManager.versionDir(root, '4.17.0')).toBe(path.join(root, '4.17.0'));
  });
});

describe('installing a version', () => {
  it('leaves an installed version in place when another is installed (the issue\'s check)', async () => {
    const root = downloadManager.getCacheRoot();
    const a = makeComplete(root, '4.16.0');

    const b = await downloadManager.ensureStandalone('4.17.0', root);

    expect(b).toBe(path.join(root, '4.17.0'));
    expect(fs.readFileSync(path.join(a, 'server.js'), 'utf8')).toBe('// 4.16.0');
    expect(fs.readFileSync(path.join(a, '.version'), 'utf8')).toBe('4.16.0');
    expect(downloadManager.isVersionComplete(a)).toBe(true);
    expect(downloadManager.isVersionComplete(b)).toBe(true);
  });

  it('never reads, writes or deletes the desktop shell\'s standalone folder', async () => {
    const shellDir = path.join(platformCacheBase(), 'standalone');
    fs.mkdirSync(shellDir, { recursive: true });
    fs.writeFileSync(path.join(shellDir, 'server.js'), '// the shell\'s server');
    fs.writeFileSync(path.join(shellDir, '.version'), '4.15.0');
    const before = snapshot(shellDir);

    const root = downloadManager.getCacheRoot();
    await downloadManager.ensureStandalone('4.17.0', root);
    makeComplete(root, '4.16.0', { startedAt: Date.now() - 1000 });
    await downloadManager.ensureStandalone('4.16.0', root, { force: true });
    downloadManager.pruneCache(root, '4.17.0');

    expect(snapshot(shellDir)).toEqual(before);
  });

  it('downloads and extracts beside the version folder, then renames it in with .version written last', async () => {
    const root = downloadManager.getCacheRoot();
    let seenDuringExtract;
    mockExtract.mockImplementation(async (tarball, dest) => {
      seenDuringExtract = {
        tarballDir: path.dirname(tarball),
        tarballName: path.basename(tarball),
        destDir: path.dirname(dest),
        destName: path.basename(dest),
        versionDirExists: fs.existsSync(path.join(root, '4.17.0')),
        versionFileInDest: fs.existsSync(path.join(dest, '.version')),
      };
      fs.writeFileSync(path.join(dest, 'server.js'), '// fresh');
    });

    await downloadManager.ensureStandalone('4.17.0', root);

    expect(seenDuringExtract).toEqual({
      tarballDir: root,
      tarballName: `.download-4.17.0-${process.pid}.tar.gz`,
      destDir: root,
      destName: `.extract-4.17.0-${process.pid}`,
      versionDirExists: false,
      versionFileInDest: false,
    });
    expect(fs.readFileSync(path.join(root, '4.17.0', '.version'), 'utf8')).toBe('4.17.0');
    expect(fs.readdirSync(root).filter((n) => n.startsWith('.'))).toEqual([]);
  });

  it('uses a complete cached version without downloading', async () => {
    const root = downloadManager.getCacheRoot();
    makeComplete(root, '4.17.0');
    await downloadManager.ensureStandalone('4.17.0', root);
    expect(requests).toEqual([]);
    expect(mockExtract).not.toHaveBeenCalled();
  });

  it('does not count a folder whose .version names another version', async () => {
    const root = downloadManager.getCacheRoot();
    const dir = makeComplete(root, '4.17.0');
    fs.writeFileSync(path.join(dir, '.version'), '4.16.0');
    expect(downloadManager.isVersionComplete(dir)).toBe(false);
    await downloadManager.ensureStandalone('4.17.0', root);
    expect(fs.readFileSync(path.join(dir, '.version'), 'utf8')).toBe('4.17.0');
    expect(fs.readFileSync(path.join(dir, 'server.js'), 'utf8')).toBe('// fresh');
  });

  it('leaves no version folder and no extract behind when extraction fails', async () => {
    const root = downloadManager.getCacheRoot();
    mockExtract.mockImplementation(async (tarball, dest) => {
      fs.writeFileSync(path.join(dest, 'server.js'), '// half');
      throw new Error('disk full');
    });

    await expect(downloadManager.ensureStandalone('4.17.0', root)).rejects.toThrow(/disk full/);

    expect(fs.existsSync(path.join(root, '4.17.0'))).toBe(false);
    expect(fs.readdirSync(root)).toEqual([]);
  }, 20000);

  it('does not treat an interrupted install as cached, and pruning clears its leftovers', async () => {
    const root = downloadManager.getCacheRoot();
    const dead = deadPid();
    fs.mkdirSync(path.join(root, `.extract-4.17.0-${dead}`), { recursive: true });
    fs.writeFileSync(path.join(root, `.extract-4.17.0-${dead}`, 'server.js'), '// half');
    fs.writeFileSync(path.join(root, `.download-4.17.0-${dead}.tar.gz.tmp`), 'part');
    fs.mkdirSync(path.join(root, `.stale-4.16.0-${dead}`));
    // A live process's install in progress is left alone.
    fs.mkdirSync(path.join(root, `.extract-4.18.0-${process.pid}`));

    await downloadManager.ensureStandalone('4.17.0', root);
    expect(requests.length).toBe(1);
    downloadManager.pruneCache(root, '4.17.0');

    expect(fs.readdirSync(root).sort()).toEqual([`.extract-4.18.0-${process.pid}`, '4.17.0']);
  });

  it('keeps the other process\'s complete copy when it finishes first', async () => {
    const root = downloadManager.getCacheRoot();
    mockExtract.mockImplementation(async (tarball, dest) => {
      // The other process renames its copy in while this one is extracting.
      makeComplete(root, '4.17.0', { body: 'winner' });
      fs.writeFileSync(path.join(dest, 'server.js'), '// loser');
    });

    const dir = await downloadManager.ensureStandalone('4.17.0', root);

    expect(fs.readFileSync(path.join(dir, 'server.js'), 'utf8')).toBe('// winner');
    expect(fs.readdirSync(root)).toEqual(['4.17.0']);
  });

  it('replaces an incomplete version folder and deletes the old one', async () => {
    const root = downloadManager.getCacheRoot();
    fs.mkdirSync(path.join(root, '4.17.0'), { recursive: true });
    fs.writeFileSync(path.join(root, '4.17.0', 'leftover.js'), '');

    const dir = await downloadManager.ensureStandalone('4.17.0', root);

    expect(fs.readdirSync(dir).sort()).toEqual(['.version', 'server.js']);
    expect(fs.readdirSync(root)).toEqual(['4.17.0']);
  });
});

describe('versions in use', () => {
  it('counts a marker only while its PID is alive', () => {
    const root = downloadManager.getCacheRoot();
    const dir = makeComplete(root, '4.17.0');
    downloadManager.markInUse(dir, deadPid());
    expect(downloadManager.livePidsInUse(dir)).toEqual([]);
    downloadManager.markInUse(dir, process.pid);
    expect(downloadManager.livePidsInUse(dir)).toEqual([process.pid]);
    expect(fs.existsSync(path.join(dir, '.last-started'))).toBe(true);
    downloadManager.clearInUse(dir, process.pid);
    expect(downloadManager.livePidsInUse(dir)).toEqual([]);
  });

  it('refuses --update while the version is running', async () => {
    const root = downloadManager.getCacheRoot();
    const dir = makeComplete(root, '4.17.0');
    downloadManager.markInUse(dir, process.pid);
    const before = fs.readFileSync(path.join(dir, 'server.js'), 'utf8');

    await expect(downloadManager.ensureStandalone('4.17.0', root, { force: true })).rejects.toThrow(
      `Quilltap 4.17.0 is running from this cache (PID ${process.pid}); stop it before --update.`
    );
    expect(requests).toEqual([]);
    expect(fs.readFileSync(path.join(dir, 'server.js'), 'utf8')).toBe(before);
  });

  it('--update swaps a fresh copy in when the version is not running', async () => {
    const root = downloadManager.getCacheRoot();
    makeComplete(root, '4.17.0', { body: 'old' });

    const dir = await downloadManager.ensureStandalone('4.17.0', root, { force: true });

    expect(fs.readFileSync(path.join(dir, 'server.js'), 'utf8')).toBe('// fresh');
    expect(fs.readdirSync(root)).toEqual(['4.17.0']);
  });
});

describe('pruning', () => {
  it('keeps the version just started and the two most recently started others', () => {
    const root = downloadManager.getCacheRoot();
    const now = Date.now();
    makeComplete(root, '4.13.0', { startedAt: now - 50_000 });
    makeComplete(root, '4.14.0', { startedAt: now - 40_000 });
    makeComplete(root, '4.15.0', { startedAt: now - 10_000 });
    makeComplete(root, '4.16.0', { startedAt: now - 20_000 });
    makeComplete(root, '4.12.0'); // never started
    makeComplete(root, '4.17.0', { startedAt: now - 90_000 });

    const removed = downloadManager.pruneCache(root, '4.17.0');

    expect(fs.readdirSync(root).sort()).toEqual(['4.15.0', '4.16.0', '4.17.0']);
    expect(removed.sort()).toEqual(['4.12.0', '4.13.0', '4.14.0']);
  });

  it('never removes a version whose server is running', () => {
    const root = downloadManager.getCacheRoot();
    const now = Date.now();
    // Marking touches .last-started, so the start times are set afterwards:
    // these two are the oldest.
    const running = makeComplete(root, '4.10.0');
    downloadManager.markInUse(running, process.pid);
    makeComplete(root, '4.10.0', { startedAt: now - 99_000 });
    const crashed = makeComplete(root, '4.11.0');
    downloadManager.markInUse(crashed, deadPid());
    makeComplete(root, '4.11.0', { startedAt: now - 98_000 });
    makeComplete(root, '4.15.0', { startedAt: now - 10_000 });
    makeComplete(root, '4.16.0', { startedAt: now - 20_000 });
    makeComplete(root, '4.17.0', { startedAt: now });

    downloadManager.pruneCache(root, '4.17.0');

    expect(fs.readdirSync(root).sort()).toEqual(['4.10.0', '4.15.0', '4.16.0', '4.17.0']);
    expect(fs.readFileSync(path.join(running, 'server.js'), 'utf8')).toBe('// 4.10.0');
  });
});
