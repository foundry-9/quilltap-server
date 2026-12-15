'use strict';

/**
 * Download manager for the Quilltap standalone tarball.
 *
 * The first run of each version downloads the pre-built standalone output
 * from GitHub Releases into `<root>/<version>/`, under a cache root that
 * belongs to the CLI alone (`getCacheRoot`); later runs start from the cache.
 * A version is installed by extracting beside it and renaming it into place,
 * three versions are kept, and a version a server is running from is never
 * removed. The rules are written down for the desktop shell in
 * docs/developer/features/complete/standalone-cache-shell-contract.md.
 */

const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { extractTarGz } = require('./tar-extract');
const { isPidAlive } = require('./lock-helpers');
const { out } = require('./cli/output');

const MAX_RETRIES = 3;
const PROGRESS_THROTTLE_MS = 250;
// A download that receives nothing for this long has stalled (#498).
const DOWNLOAD_INACTIVITY_MS = 30_000;
const MAX_REDIRECTS = 5;
const GITHUB_REPO = 'foundry-9/quilltap-server';

// The CLI's own cache root, beside the desktop shell's `standalone` (#507).
const CACHE_ROOT_NAME = 'cli-standalone';
// The version just started plus the two most recently started others.
const KEEP_VERSIONS = 3;
const IN_USE_DIR = '.in-use';
const LAST_STARTED_FILE = '.last-started';
// `.download-<version>-<pid>.tar.gz[.tmp]`, `.extract-<version>-<pid>`,
// `.stale-<version>-<pid>`: in-progress or abandoned work of process <pid>.
const TEMP_ENTRY_PATTERN = /^\.(?:download|extract|stale)-.+-(\d+)(?:\.tar\.gz(?:\.tmp)?)?$/;
// What renaming a folder onto an existing non-empty one fails with (POSIX
// gives ENOTEMPTY or EEXIST; Windows gives EPERM or EACCES).
const TARGET_EXISTS_CODES = new Set(['ENOTEMPTY', 'EEXIST', 'EPERM', 'EACCES']);
const MAX_INSTALL_ATTEMPTS = 5;
const VERSION_IN_USE = 'QUILLTAP_VERSION_IN_USE';
// A download, or a redirect hop of one, to an address that is not https.
const NOT_HTTPS = 'QUILLTAP_DOWNLOAD_NOT_HTTPS';

/**
 * The root of the CLI's own server cache. The desktop shell keeps its copy in
 * the sibling `standalone` folder; the CLI never reads, writes or deletes that
 * folder (#507). Each version lives in `<root>/<version>/` (see
 * docs/developer/features/complete/standalone-cache-shell-contract.md).
 * @returns {string}
 */
function getCacheRoot() {
  const platform = process.platform;
  // On macOS and Linux `os.homedir()` is `$HOME` when it is set; reading the
  // variable here as well lets a caller (or a test, whose `process.env` Jest
  // copies) point the cache at another home.
  const home = (platform !== 'win32' && process.env.HOME) || os.homedir();

  if (platform === 'darwin') {
    return path.join(home, 'Library', 'Caches', 'Quilltap', CACHE_ROOT_NAME);
  }

  if (platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(localAppData, 'Quilltap', CACHE_ROOT_NAME);
  }

  // Linux and others: XDG_CACHE_HOME or ~/.cache
  const cacheHome = process.env.XDG_CACHE_HOME || path.join(home, '.cache');
  return path.join(cacheHome, 'quilltap', CACHE_ROOT_NAME);
}

/**
 * The folder one version is kept in.
 * @param {string} root
 * @param {string} version
 * @returns {string}
 */
function versionDir(root, version) {
  return path.join(root, version);
}

/**
 * Is this version folder complete: it holds `server.js` and a `.version` file
 * whose content is the folder's own name. Nothing else counts as cached.
 * @param {string} dir
 * @returns {boolean}
 */
function isVersionComplete(dir) {
  if (!fs.existsSync(path.join(dir, 'server.js'))) {
    return false;
  }
  try {
    return fs.readFileSync(path.join(dir, '.version'), 'utf-8').trim() === path.basename(dir);
  } catch {
    return false;
  }
}

/**
 * Record that process `pid` runs a server from this version folder, and touch
 * `.last-started`, which pruning orders versions by.
 * @param {string} dir
 * @param {number} pid
 */
function markInUse(dir, pid) {
  const markers = path.join(dir, IN_USE_DIR);
  fs.mkdirSync(markers, { recursive: true });
  fs.writeFileSync(path.join(markers, String(pid)), '');
  const lastStarted = path.join(dir, LAST_STARTED_FILE);
  const now = new Date();
  try {
    fs.utimesSync(lastStarted, now, now);
  } catch {
    fs.writeFileSync(lastStarted, '');
  }
}

/**
 * Remove process `pid`'s marker from this version folder. Never throws: it
 * runs while the launcher exits.
 * @param {string} dir
 * @param {number} pid
 */
function clearInUse(dir, pid) {
  try {
    fs.unlinkSync(path.join(dir, IN_USE_DIR, String(pid)));
  } catch {
    // Already gone, or the folder was never marked.
  }
}

/**
 * The PIDs named by this version's markers that are still alive. A version is
 * in use while this list is not empty.
 * @param {string} dir
 * @returns {number[]}
 */
function livePidsInUse(dir) {
  let names;
  try {
    names = fs.readdirSync(path.join(dir, IN_USE_DIR));
  } catch {
    return [];
  }
  return names
    .filter((name) => /^\d+$/.test(name))
    .map((name) => parseInt(name, 10))
    .filter((pid) => isPidAlive(pid));
}

/** The `.last-started` time of a version folder, 0 when it was never started. */
function lastStartedMs(dir) {
  try {
    return fs.statSync(path.join(dir, LAST_STARTED_FILE)).mtimeMs;
  } catch {
    return 0;
  }
}

/**
 * Remove a folder or file in the cache root. A folder is first renamed to a
 * `.stale-*` name so that no other process ever sees it half deleted.
 * @param {string} root
 * @param {string} name
 */
function removeEntry(root, name) {
  const full = path.join(root, name);
  let target = full;
  if (!name.startsWith('.')) {
    target = path.join(root, `.stale-${name}-${process.pid}`);
    fs.renameSync(full, target);
  }
  fs.rmSync(target, { recursive: true, force: true });
}

/**
 * Prune the cache after a successful start of `keepVersion`: keep it and the
 * two most recently started other versions, delete the rest that are not in
 * use, and delete any `.download-*`, `.extract-*` or `.stale-*` entry whose
 * process is no longer alive.
 *
 * @param {string} root
 * @param {string} keepVersion - the version just started
 * @returns {string[]} the names of the versions removed
 */
function pruneCache(root, keepVersion) {
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }

  for (const entry of entries) {
    const match = TEMP_ENTRY_PATTERN.exec(entry.name);
    if (!match) continue;
    if (isPidAlive(parseInt(match[1], 10))) continue;
    fs.rmSync(path.join(root, entry.name), { recursive: true, force: true });
  }

  const others = entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== keepVersion)
    .map((entry) => ({ name: entry.name, startedMs: lastStartedMs(path.join(root, entry.name)) }))
    .sort((a, b) => b.startedMs - a.startedMs);

  const removed = [];
  for (const candidate of others.slice(KEEP_VERSIONS - 1)) {
    if (livePidsInUse(path.join(root, candidate.name)).length > 0) continue;
    try {
      removeEntry(root, candidate.name);
      removed.push(candidate.name);
    } catch (err) {
      out().errorLine(`  Could not remove cached Quilltap ${candidate.name}: ${err.message}`);
    }
  }
  return removed;
}

/** The error for `--update` on a version a server is running from. */
function inUseError(version, pids) {
  const err = new Error(`Quilltap ${version} is running from this cache (PID ${pids.join(', ')}); stop it before --update.`);
  err.code = VERSION_IN_USE;
  return err;
}

/**
 * Rename a finished extract into `<root>/<version>/`.
 *
 * If a complete folder is already there (another process won), the extract is
 * deleted and that folder is used, unless `replace` is set (`--update`). An
 * incomplete folder, or a complete one being replaced, is renamed aside to
 * `.stale-<version>-<pid>`, the extract is renamed in, and the aside copy is
 * deleted.
 *
 * @param {string} extractDir
 * @param {string} target
 * @param {string} version
 * @param {boolean} replace
 */
function installExtract(extractDir, target, version, replace) {
  const root = path.dirname(target);
  const stale = path.join(root, `.stale-${version}-${process.pid}`);

  for (let attempt = 0; attempt < MAX_INSTALL_ATTEMPTS; attempt++) {
    try {
      fs.renameSync(extractDir, target);
      return;
    } catch (err) {
      if (!TARGET_EXISTS_CODES.has(err.code) || !fs.existsSync(target)) throw err;
    }

    if (isVersionComplete(target) && !replace) {
      fs.rmSync(extractDir, { recursive: true, force: true });
      return;
    }
    if (replace) {
      const pids = livePidsInUse(target);
      if (pids.length > 0) throw inUseError(version, pids);
    }
    try {
      fs.renameSync(target, stale);
    } catch (err) {
      // Another process moved it first; try again with whatever is there now.
      if (err.code !== 'ENOENT') throw err;
      continue;
    }
    fs.rmSync(stale, { recursive: true, force: true });
  }
  throw new Error(`Could not put Quilltap ${version} in place at ${target}: another process kept replacing it.`);
}

/**
 * Build the download URL for a given version.
 * @param {string} version
 * @returns {string}
 */
function getDownloadUrl(version) {
  return `https://github.com/${GITHUB_REPO}/releases/download/${version}/quilltap-standalone-${version}.tar.gz`;
}

/**
 * Format bytes into a human-readable string.
 * @param {number} bytes
 * @returns {string}
 */
function formatBytes(bytes) {
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${bytes} B`;
}

/**
 * Format bytes/second into a speed string.
 * @param {number} bytesPerSecond
 * @returns {string}
 */
function formatSpeed(bytesPerSecond) {
  if (bytesPerSecond >= 1024 * 1024) {
    return `${(bytesPerSecond / (1024 * 1024)).toFixed(1)} MB/s`;
  }
  if (bytesPerSecond >= 1024) {
    return `${(bytesPerSecond / 1024).toFixed(1)} KB/s`;
  }
  return `${Math.round(bytesPerSecond)} B/s`;
}

/**
 * Render a terminal progress bar on stderr. The sink draws it only when stderr
 * is a terminal (and not under --quiet): in a pipe, a container log or a
 * service journal the carriage-return frames would pile up as lines.
 * @param {number} percent
 * @param {number} received
 * @param {number} total
 * @param {string} speed
 */
function renderProgress(percent, received, total, speed) {
  const barWidth = 30;
  const filled = Math.round((percent / 100) * barWidth);
  const empty = barWidth - filled;
  const bar = '\u2588'.repeat(filled) + '\u2591'.repeat(empty);

  const totalStr = total > 0 ? formatBytes(total) : '?';
  const line = `  Downloading: ${bar} ${percent}% (${formatBytes(received)}/${totalStr}) ${speed}`;

  // Clear line and write progress
  out().progress('\r' + line + '   ');
}

/**
 * The error for an address that is not https: it names only the host (or the
 * scheme, when there is no host), never the path or the query.
 * @param {URL} target
 * @param {boolean} redirected - whether a redirect pointed there
 * @returns {Error}
 */
function notHttpsError(target, redirected) {
  const where = target.host ? target.host : `a ${target.protocol.replace(/:$/, '')} address`;
  const err = new Error(
    `Refused to download from ${where}: ${redirected ? 'the release download was redirected to an address that is not https' : 'the address is not https'}.`,
  );
  err.code = NOT_HTTPS;
  return err;
}

/**
 * Download a file from a URL, following redirects.
 *
 * Every hop is https: a first URL or a redirect target with any other scheme
 * is refused (code `QUILLTAP_DOWNLOAD_NOT_HTTPS`) before anything is
 * requested from it, and nothing is left at `destPath`.
 *
 * A download that goes quiet fails rather than hanging: when no data arrives
 * for `inactivityMs` (connecting, waiting for headers, or mid-body) the
 * request is destroyed and the promise rejects, so `ensureStandalone`'s retry
 * loop can try again. At most `MAX_REDIRECTS` redirects are followed.
 *
 * @param {string} url
 * @param {string} destPath - Path to save the downloaded file
 * @param {object} [options]
 * @param {number} [options.inactivityMs] - silence that counts as a stall
 *   (default 30 s)
 * @param {number} [options.redirectsLeft] - internal: redirects still allowed
 * @param {boolean} [options.redirected] - internal: a redirect pointed here
 * @returns {Promise<void>}
 */
function downloadFile(url, destPath, options = {}) {
  const inactivityMs = options.inactivityMs || DOWNLOAD_INACTIVITY_MS;
  const redirectsLeft = options.redirectsLeft === undefined ? MAX_REDIRECTS : options.redirectsLeft;

  let target;
  try {
    target = new URL(url);
  } catch {
    return Promise.reject(new Error('The download address could not be read as a URL.'));
  }
  if (target.protocol !== 'https:') {
    return Promise.reject(notHttpsError(target, Boolean(options.redirected)));
  }

  return new Promise((resolve, reject) => {
    const tempPath = destPath + '.tmp';
    let settled = false;
    let fileStream = null;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      request.destroy();
      const cleanUp = () => {
        try { fs.unlinkSync(tempPath); } catch { /* not created, or already gone */ }
        reject(err);
      };
      if (fileStream) fileStream.destroy();
      if (fileStream && !fileStream.closed) fileStream.once('close', cleanUp);
      else cleanUp();
    };
    const stalled = () => fail(new Error(`No data received for ${Math.round(inactivityMs / 1000)} s; the download stalled.`));

    const request = https.get(target, { headers: { 'User-Agent': 'quilltap-cli' } }, (response) => {
      // Handle redirects (GitHub releases redirect to S3)
      if (
        response.statusCode &&
        response.statusCode >= 300 &&
        response.statusCode < 400 &&
        response.headers.location
      ) {
        response.resume();
        settled = true;
        if (redirectsLeft <= 0) {
          reject(new Error(`Too many redirects (more than ${MAX_REDIRECTS}) downloading ${url}`));
          return;
        }
        let next;
        try {
          next = new URL(response.headers.location, target).toString();
        } catch {
          reject(new Error(`A redirect from ${target.host} pointed at an address that could not be read.`));
          return;
        }
        // downloadFile refuses the next hop unless it is https.
        downloadFile(next, destPath, { inactivityMs, redirectsLeft: redirectsLeft - 1, redirected: true }).then(resolve, reject);
        return;
      }

      if (response.statusCode !== 200) {
        response.resume();
        fail(new Error(`HTTP ${response.statusCode}: ${response.statusMessage}`));
        return;
      }

      response.setTimeout(inactivityMs, stalled);

      const totalBytes = parseInt(response.headers['content-length'] || '0', 10);
      let bytesReceived = 0;
      let lastProgressTime = 0;
      let lastProgressBytes = 0;
      const startTime = Date.now();

      fileStream = fs.createWriteStream(tempPath);

      response.on('data', (chunk) => {
        bytesReceived += chunk.length;

        const now = Date.now();
        if (now - lastProgressTime >= PROGRESS_THROTTLE_MS) {
          const elapsed = (now - lastProgressTime) / 1000;
          const bytesInPeriod = bytesReceived - lastProgressBytes;
          const speedBps = elapsed > 0 ? bytesInPeriod / elapsed : 0;
          const percent = totalBytes > 0 ? Math.round((bytesReceived / totalBytes) * 100) : 0;

          renderProgress(percent, bytesReceived, totalBytes, formatSpeed(speedBps));

          lastProgressTime = now;
          lastProgressBytes = bytesReceived;
        }
      });

      response.pipe(fileStream);

      fileStream.on('finish', () => {
        fileStream.close(() => {
          if (settled) return;
          settled = true;
          // Clear progress line
          out().progress('\r' + ' '.repeat(80) + '\r');

          const totalTime = ((Date.now() - startTime) / 1000).toFixed(1);
          out().line(`  Downloaded ${formatBytes(bytesReceived)} in ${totalTime}s`);

          // Move temp file to final location
          fs.renameSync(tempPath, destPath);
          resolve();
        });
      });

      fileStream.on('error', fail);
      response.on('error', fail);
      response.on('aborted', () => fail(new Error('The connection closed before the download finished.')));
    });

    // Covers connecting and waiting for the response headers; the response's
    // own timeout above covers the body.
    request.setTimeout(inactivityMs, stalled);
    request.on('error', fail);
  });
}

/**
 * Make sure `<root>/<version>/` holds a complete copy of the standalone server,
 * downloading and extracting it if not. Retries with exponential backoff on
 * failure.
 *
 * The tarball goes to `<root>/.download-<version>-<pid>.tar.gz` and is
 * extracted to `<root>/.extract-<version>-<pid>/`; `.version` is written last
 * and the folder is renamed into place (see `installExtract`), so no other
 * process ever sees a half-written version and no other version is touched.
 *
 * @param {string} version - The version to download
 * @param {string} root - The cache root (`getCacheRoot()`)
 * @param {object} [options]
 * @param {boolean} [options.force] - Download again and swap the fresh copy in
 *   (`--update`); refused while a server runs from this version
 * @param {number} [options.inactivityMs] - Passed to downloadFile (tests)
 * @returns {Promise<string>} Path to the version's folder
 */
async function ensureStandalone(version, root, options = {}) {
  const target = versionDir(root, version);

  if (options.force) {
    const pids = livePidsInUse(target);
    if (pids.length > 0) throw inUseError(version, pids);
  } else if (isVersionComplete(target)) {
    return target;
  }

  const url = getDownloadUrl(version);
  const tarballPath = path.join(root, `.download-${version}-${process.pid}.tar.gz`);
  const extractDir = path.join(root, `.extract-${version}-${process.pid}`);

  out().line('');
  out().line(`  Quilltap v${version} — first-run setup`);
  out().line('');
  out().line('  The application files need to be downloaded. This only');
  out().line('  happens once per version and takes about a minute.');
  out().line('');

  fs.mkdirSync(root, { recursive: true });

  let lastError;

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      await downloadFile(url, tarballPath, { inactivityMs: options.inactivityMs });

      fs.rmSync(extractDir, { recursive: true, force: true });
      fs.mkdirSync(extractDir);

      out().line('  Extracting...');
      await extractTarGz(tarballPath, extractDir);

      // The version sidecar last: until it is written the folder is incomplete.
      fs.writeFileSync(path.join(extractDir, '.version'), version, 'utf-8');

      try { fs.unlinkSync(tarballPath); } catch { /* ignore */ }

      installExtract(extractDir, target, version, Boolean(options.force));

      out().line('  Ready!');
      out().line('');

      return target;
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));

      // Clean up this attempt's download and extract
      try { fs.unlinkSync(tarballPath); } catch { /* ignore */ }
      fs.rmSync(extractDir, { recursive: true, force: true });

      // A server started from this version meanwhile, or an address that is
      // not https: retrying cannot help.
      if (lastError.code === VERSION_IN_USE || lastError.code === NOT_HTTPS) {
        throw lastError;
      }

      out().errorLine(`  Download attempt ${attempt}/${MAX_RETRIES} failed: ${lastError.message}`);

      if (attempt < MAX_RETRIES) {
        const delayMs = Math.pow(2, attempt) * 1000;
        out().line(`  Retrying in ${delayMs / 1000}s...`);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }

  throw new Error(
    `Failed to download Quilltap standalone after ${MAX_RETRIES} attempts.\n` +
    `  URL: ${url}\n` +
    `  Error: ${lastError ? lastError.message : 'Unknown error'}\n\n` +
    `  Please check your internet connection and try again.\n` +
    `  If the problem persists, you can download manually from:\n` +
    `  https://github.com/${GITHUB_REPO}/releases`
  );
}

module.exports = {
  getCacheRoot,
  versionDir,
  isVersionComplete,
  markInUse,
  clearInUse,
  livePidsInUse,
  pruneCache,
  ensureStandalone,
  getDownloadUrl,
  downloadFile,
};
