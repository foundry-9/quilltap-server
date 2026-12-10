'use strict';

/**
 * `quilltap start` (and bare `quilltap`): download this version's server files
 * into the CLI's cache, link the native modules into them, and fork the
 * Next.js standalone server.
 *
 * The handler resolves when the server exits: with nothing when it exits 0 or
 * dies of a signal, and with a CliError carrying the server's own exit status
 * when it exits with any other status, so `quilltap` ends as the server did.
 * It prints through the CLI's sink (lib/cli/output.js) and never exits the
 * process itself.
 */

const { fork, exec } = require('child_process');
const path = require('path');
const fs = require('fs');
const {
  getCacheRoot,
  ensureStandalone,
  markInUse,
  clearInUse,
  pruneCache,
} = require('./download-manager');
const { serverStartTarget } = require('./db-helpers');
const { resolveModuleDir, ensureNativeModules } = require('./native-modules');
const { out } = require('./cli/output');
const { localBaseUrl, waitForServer } = require('./cli/server-client');
const { CliError, CliUsageError } = require('./cli/errors');

const PACKAGE_DIR = path.resolve(__dirname, '..');

// The port the server listens on when -p/--port is not given.
const DEFAULT_PORT = 3000;

// How long -o waits for the server to answer before giving up on the browser.
const OPEN_WAIT_MS = 120000;

function getVersion() {
  const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE_DIR, 'package.json'), 'utf-8'));
  return pkg.version;
}

function openBrowser(url) {
  const platform = process.platform;
  let cmd;
  if (platform === 'darwin') {
    cmd = `open "${url}"`;
  } else if (platform === 'win32') {
    cmd = `start "" "${url}"`;
  } else {
    cmd = `xdg-open "${url}"`;
  }
  // The browser opener needs none of the variables no child inherits.
  exec(cmd, { env: require('./db-helpers').cliCore().withoutWithheldEnv(process.env) }, (err) => {
    if (err) {
      out().line(`Could not open browser automatically. Visit: ${url}`);
    }
  });
}

// Symlink native modules into the standalone directory's node_modules
// so that standard Node.js resolution finds them without relying on NODE_PATH.
function linkNativeModules(standaloneDir) {
  const standaloneNodeModules = path.join(standaloneDir, 'node_modules');

  // Ensure top-level node_modules exists in standalone dir
  if (!fs.existsSync(standaloneNodeModules)) {
    fs.mkdirSync(standaloneNodeModules, { recursive: true });
  }

  const symlinkType = process.platform === 'win32' ? 'junction' : 'dir';

  // Link a single module directory into standaloneDir/node_modules/<name>
  function linkModule(name, sourceDir) {
    if (!sourceDir) return;
    const targetPath = path.join(standaloneNodeModules, name);

    // If already exists and points to the right place, skip
    if (fs.existsSync(targetPath)) {
      try {
        const existing = fs.realpathSync(targetPath);
        const source = fs.realpathSync(sourceDir);
        if (existing === source) return; // already linked correctly
      } catch {
        // If we can't resolve, remove and re-link
      }
      // Remove stale link/dir
      fs.rmSync(targetPath, { recursive: true, force: true });
    }

    // Ensure parent directory exists (for scoped packages like @img/sharp-*)
    const parentDir = path.dirname(targetPath);
    if (!fs.existsSync(parentDir)) {
      fs.mkdirSync(parentDir, { recursive: true });
    }

    try {
      fs.symlinkSync(sourceDir, targetPath, symlinkType);
    } catch (err) {
      // If symlink fails (e.g. permissions), try copying as fallback
      out().warn('SYMLINK_FAILED', `Could not symlink ${name}: ${err.message}`, {
        text: `  Warning: Could not symlink ${name}: ${err.message}`,
      });
    }
  }

  // Link better-sqlite3-multiple-ciphers as 'better-sqlite3' (the app imports it
  // via npm alias). Prefer the SQLCipher build; fall back to plain better-sqlite3.
  const betterSqlite3Dir = resolveModuleDir('better-sqlite3-multiple-ciphers')
                        || resolveModuleDir('better-sqlite3');
  linkModule('better-sqlite3', betterSqlite3Dir);

  // Link node-pty — but only when we have to. The standalone tarball ships
  // node-pty intact with cross-platform prebuilds (darwin-arm64, darwin-x64,
  // win32-arm64, win32-x64). On those platforms the tarball-shipped copy is
  // already correct, and we MUST NOT replace it with a symlink to the
  // npm-installed copy: `sudo npm install -g quilltap` on macOS can strip the
  // executable bit off `spawn-helper`, and we can't chmod a root-owned file
  // back as a non-root runtime user — pty.spawn() then fails with
  // `posix_spawnp failed`. Only Linux (which has no node-pty prebuild) and
  // rebuild-failure cases need the symlink.
  const standaloneNodePtyPath = path.join(standaloneNodeModules, 'node-pty');
  const standaloneHasUsablePty = (() => {
    try {
      const stat = fs.lstatSync(standaloneNodePtyPath);
      if (stat.isSymbolicLink()) return false; // prior broken-symlink state — replace it
      if (!stat.isDirectory()) return false;
    } catch {
      return false;
    }
    const platformPrebuildDir = path.join(
      standaloneNodePtyPath,
      'prebuilds',
      `${process.platform}-${process.arch}`,
    );
    return fs.existsSync(platformPrebuildDir);
  })();

  if (!standaloneHasUsablePty) {
    const nodePtyDir = resolveModuleDir('node-pty');
    linkModule('node-pty', nodePtyDir);
    if (nodePtyDir) {
      // Some npm cache extractions (notably `sudo npm install -g`) strip the
      // executable bit on spawn-helper. Restore it where we can. If chmod
      // fails because we don't own the file (typical when the CLI was
      // installed with sudo and is run as a non-root user), warn loudly —
      // silent failure here produces the `posix_spawnp failed` runtime error
      // with no actionable hint.
      const prebuildsDir = path.join(nodePtyDir, 'prebuilds');
      if (fs.existsSync(prebuildsDir)) {
        try {
          for (const entry of fs.readdirSync(prebuildsDir, { withFileTypes: true })) {
            if (!entry.isDirectory()) continue;
            const helper = path.join(prebuildsDir, entry.name, 'spawn-helper');
            if (!fs.existsSync(helper)) continue;
            try {
              fs.chmodSync(helper, 0o755);
            } catch (err) {
              if (err && err.code === 'EPERM') {
                out().warn(
                  'SPAWN_HELPER_NOT_EXECUTABLE',
                  `Could not make node-pty spawn-helper executable: ${helper}. Terminal sessions will fail to spawn ` +
                    `with "posix_spawnp failed" until this is fixed. Run: sudo chmod 755 "${helper}"`,
                  {
                    text: [
                      '',
                      `  Warning: Could not make node-pty spawn-helper executable:`,
                      `    ${helper}`,
                      `  The file is owned by another user (likely root from a sudo'd`,
                      `  global install). Terminal sessions will fail to spawn with`,
                      `  "posix_spawnp failed" until this is fixed. Run:`,
                      `    sudo chmod 755 "${helper}"`,
                      '',
                    ].join('\n'),
                  },
                );
              }
              // Other errors are non-fatal — node-pty may still work if the bit was already set.
            }
          }
        } catch { /* best-effort */ }
      }
    }
  }

  // Link sharp
  const sharpDir = resolveModuleDir('sharp');
  linkModule('sharp', sharpDir);

  // Link a scoped native's platform-specific siblings (@img/sharp-*,
  // @napi-rs/canvas-*). Both wrappers require their binary as a SCOPE-SIBLING
  // — `@img/sharp-darwin-arm64` from inside `@img/sharp` — so the binary has to
  // sit in the same node_modules the wrapper was resolved from. It cannot be
  // inherited: the standalone tree lives in the download cache
  // (~/Library/Caches/Quilltap/cli-standalone/<version> and friends), far outside this
  // package's node_modules, so Node's upward walk never reaches the copy npm
  // installed for us. Linking the wrapper without its siblings therefore
  // produces a wrapper that resolves and then throws at first use.
  function linkScopedPlatformSiblings(scope, prefix, wrapperName, wrapperDir) {
    if (!wrapperDir) return;
    // Walk back exactly as many segments as the wrapper's own name has, so this
    // works whether the wrapper is unscoped ('sharp' -> one) or scoped
    // ('@napi-rs/canvas' -> two). Counting fixed levels would silently resolve
    // one directory too high for sharp and miss @img entirely.
    let nodeModulesDir = wrapperDir;
    for (let i = 0; i < wrapperName.split('/').length; i++) {
      nodeModulesDir = path.dirname(nodeModulesDir);
    }
    const scopeDir = path.join(nodeModulesDir, scope);
    if (!fs.existsSync(scopeDir)) return;
    try {
      for (const name of fs.readdirSync(scopeDir)) {
        if (!name.startsWith(prefix)) continue;
        linkModule(`${scope}/${name}`, path.join(scopeDir, name));
      }
    } catch {
      // Non-fatal — the wrapper may still find a binary by another route.
    }
  }

  linkScopedPlatformSiblings('@img', 'sharp-', 'sharp', sharpDir);

  // Link @napi-rs/canvas (pdfjs-dist's PDF rasteriser) the same way sharp is
  // handled: build-standalone-tarball.mjs strips every @napi-rs/canvas-* binary
  // from the tarball, so without this the standalone tree keeps only the JS
  // wrapper and PDF rendering dies on a missing native. The wrapper is scoped,
  // so it needs its siblings linked alongside it.
  const canvasDir = resolveModuleDir('@napi-rs/canvas');
  linkModule('@napi-rs/canvas', canvasDir);
  linkScopedPlatformSiblings('@napi-rs', 'canvas-', '@napi-rs/canvas', canvasDir);
}

/** What `start` reads: its own flags, and the global --port as the port to listen on. */
function options(input, globals) {
  return {
    port: globals.port !== undefined ? globals.port : DEFAULT_PORT,
    host: input.flags.host !== undefined ? input.flags.host : '',
    open: Boolean(input.flags.open),
    update: Boolean(input.flags.update),
  };
}

async function start(input, ctx) {
  const opts = options(input, ctx.globals);
  if (input.flags.host !== undefined && !opts.host) {
    throw new CliUsageError('BAD_VALUE', '--host needs an address (e.g. 127.0.0.1 or 0.0.0.0)');
  }

  const version = getVersion();

  // Ensure this version's server files are downloaded into the CLI's own
  // per-version cache (<root>/<version>/; see lib/download-manager.js).
  const cacheRoot = getCacheRoot();
  let standaloneDir;

  try {
    standaloneDir = await ensureStandalone(version, cacheRoot, { force: opts.update });
  } catch (err) {
    // The download's own failure text, after a blank line as before.
    out().errorLine('');
    throw new CliError('ERROR', err.message);
  }

  // Hold the version with this launcher's PID until the server's own marker
  // is written, so a pruning launcher of another version cannot remove it in
  // between. Every marker this process wrote goes when it exits.
  const inUsePids = [process.pid];
  markInUse(standaloneDir, process.pid);
  process.once('exit', () => {
    for (const pid of inUsePids) clearInUse(standaloneDir, pid);
  });

  const serverJs = path.join(standaloneDir, 'server.js');

  if (!fs.existsSync(serverJs)) {
    throw new CliError('ERROR', 'server.js not found in cached standalone directory.', {
      hint: 'Try running "quilltap --update" to re-download.',
    });
  }

  // Ensure native modules load under the current Node.js version
  ensureNativeModules();

  // Symlink native modules into standalone dir so standard resolution finds them
  linkNativeModules(standaloneDir);

  // Set up environment
  const env = {
    ...process.env,
    NODE_ENV: 'production',
    PORT: String(opts.port),
  };
  // Loopback unless asked otherwise: Quilltap has no login.
  const bindHost = opts.host || process.env.QUILLTAP_HOST || '127.0.0.1';
  env.QUILLTAP_HOST = bindHost;
  env.HOSTNAME = bindHost;

  // Which instance: flags only, never the registered default (the catalogue
  // entry resolves with 'no-registered-default'). The server gets
  // QUILLTAP_DATA_DIR from here only when a flag named the instance; otherwise
  // it applies its own rule to the environment it inherits.
  // A failure here is the resolver's own CliError, or an unexpected error
  // (ERROR, exit 1) the dispatcher prints as `Error: <message>`.
  const startInstance = serverStartTarget(ctx.instance());
  if (startInstance.childDataDir) {
    env.QUILLTAP_DATA_DIR = startInstance.childDataDir;
  }

  // Set NODE_PATH as a fallback — native modules are symlinked into standaloneDir
  // but NODE_PATH covers any other dependencies. Include the parent node_modules
  // to handle npm hoisting (e.g. npx installs where deps are hoisted up a level).
  const packageNodeModules = path.join(PACKAGE_DIR, 'node_modules');
  const parentNodeModules = path.resolve(PACKAGE_DIR, '..');
  env.NODE_PATH = [packageNodeModules, parentNodeModules, env.NODE_PATH]
    .filter(Boolean)
    .join(path.delimiter);

  const url = localBaseUrl(opts.port);

  out().line('');
  out().line(`  Quilltap v${version}`);
  out().line('');
  out().line(`  URL:       ${url}`);
  if (bindHost !== '127.0.0.1' && bindHost !== 'localhost' && bindHost !== '::1') {
    out().line(`  Bind:      ${bindHost} — reachable from the network; Quilltap has no login`);
  }
  if (startInstance.childDataDir) {
    out().line(`  Data dir:  ${startInstance.childDataDir}`);
  }
  out().line('');
  out().line('  Starting server...');
  out().line('');

  // Fork the Next.js standalone server. It is the one child given the whole
  // environment: it reads ENCRYPTION_MASTER_PEPPER from it when that is set.
  const child = fork(serverJs, [], {
    cwd: standaloneDir,
    env,
    stdio: 'inherit',
  });

  // The version is in use while the server runs: mark it with the server's
  // PID, then prune the versions this start leaves unused.
  if (child.pid) {
    markInUse(standaloneDir, child.pid);
    inUsePids.push(child.pid);
    clearInUse(standaloneDir, process.pid);
    try {
      for (const removed of pruneCache(cacheRoot, version)) {
        out().line(`  Removed the cached files of Quilltap ${removed}.`);
      }
    } catch (err) {
      out().errorLine(`  Could not tidy the server cache: ${err.message}`);
    }
  }

  // -o: open the browser once the server answers its status endpoint (up to
  // two minutes; a first start runs its migrations first), not after a fixed
  // wait. The wait ends early if the server exits.
  const openWait = opts.open ? new AbortController() : null;
  if (openWait) {
    waitForServer(url, { timeoutMs: OPEN_WAIT_MS, signal: openWait.signal }).then((answered) => {
      if (openWait.signal.aborted) return;
      if (answered) openBrowser(url);
      else out().line(`  The server did not answer within ${OPEN_WAIT_MS / 1000} seconds; open ${url} when it is ready.`);
    });
  }

  // Forward stop signals for a graceful shutdown. A terminal's Ctrl-C has
  // already reached the server (it shares our process group), so SIGINT is
  // not sent twice; see lib/signal-forwarding.js.
  const { installSignalForwarding } = require('./signal-forwarding');
  const forwarders = installSignalForwarding(child);

  // Wait for the server to end. Then nothing of the launcher's may hold the
  // process open: the browser's wait is cancelled and the forwarders removed, so
  // the launcher ends once the dispatcher has set its status.
  await new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      if (openWait) openWait.abort();
      for (const [signal, handler] of Object.entries(forwarders)) process.removeListener(signal, handler);
      if (err) reject(err);
      else resolve();
    };

    child.on('exit', (code, signal) => {
      // A server stopped by a signal, or one that exits 0, ends the launcher
      // with 0, as before.
      if (signal || !code) {
        finish(null);
        return;
      }
      // The server's own exit status passes through unchanged.
      const err = new CliError('ERROR', `The Quilltap server exited with status ${code}.`);
      err.exitCode = code;
      finish(err);
    });

    child.on('error', (err) => {
      finish(new CliError('ERROR', `Failed to start server: ${err.message}`));
    });
  });
  return null;
}

module.exports = { handlers: { start }, options };
