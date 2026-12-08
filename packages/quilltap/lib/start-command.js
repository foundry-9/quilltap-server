'use strict';

/**
 * `quilltap start` (and bare `quilltap`): download this version's server files
 * into the CLI's cache, link the native modules into them, and fork the
 * Next.js standalone server.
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

const PACKAGE_DIR = path.resolve(__dirname, '..');

// The port the server listens on when -p/--port is not given.
const DEFAULT_PORT = 3000;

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
  exec(cmd, (err) => {
    if (err) {
      console.log(`Could not open browser automatically. Visit: ${url}`);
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
      console.error(`  Warning: Could not symlink ${name}: ${err.message}`);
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
                console.error('');
                console.error(`  Warning: Could not make node-pty spawn-helper executable:`);
                console.error(`    ${helper}`);
                console.error(`  The file is owned by another user (likely root from a sudo'd`);
                console.error(`  global install). Terminal sessions will fail to spawn with`);
                console.error(`  "posix_spawnp failed" until this is fixed. Run:`);
                console.error(`    sudo chmod 755 "${helper}"`);
                console.error('');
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
    console.error('Error: --host needs an address (e.g. 127.0.0.1 or 0.0.0.0)');
    process.exit(1);
  }

  const version = getVersion();

  // Ensure this version's server files are downloaded into the CLI's own
  // per-version cache (<root>/<version>/; see lib/download-manager.js).
  const cacheRoot = getCacheRoot();
  let standaloneDir;

  try {
    standaloneDir = await ensureStandalone(version, cacheRoot, { force: opts.update });
  } catch (err) {
    console.error('');
    console.error(err.message);
    process.exit(1);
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
    console.error('Error: server.js not found in cached standalone directory.');
    console.error('Try running "quilltap --update" to re-download.');
    process.exit(1);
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
  let startInstance;
  try {
    startInstance = serverStartTarget(ctx.instance());
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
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

  const url = `http://localhost:${opts.port}`;

  console.log('');
  console.log(`  Quilltap v${version}`);
  console.log('');
  console.log(`  URL:       ${url}`);
  if (bindHost !== '127.0.0.1' && bindHost !== 'localhost' && bindHost !== '::1') {
    console.log(`  Bind:      ${bindHost} — reachable from the network; Quilltap has no login`);
  }
  if (startInstance.childDataDir) {
    console.log(`  Data dir:  ${startInstance.childDataDir}`);
  }
  console.log('');
  console.log('  Starting server...');
  console.log('');

  // Fork the Next.js standalone server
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
        console.log(`  Removed the cached files of Quilltap ${removed}.`);
      }
    } catch (err) {
      console.error(`  Could not tidy the server cache: ${err.message}`);
    }
  }

  // Open browser once server is listening
  if (opts.open) {
    setTimeout(() => openBrowser(url), 2000);
  }

  // Forward stop signals for a graceful shutdown. A terminal's Ctrl-C has
  // already reached the server (it shares our process group), so SIGINT is
  // not sent twice; see lib/signal-forwarding.js.
  const { installSignalForwarding } = require('./signal-forwarding');
  installSignalForwarding(child);

  child.on('exit', (code, signal) => {
    if (signal) {
      process.exit(0);
    }
    process.exit(code || 0);
  });

  child.on('error', (err) => {
    console.error('Failed to start server:', err.message);
    process.exit(1);
  });
}

module.exports = { handlers: { start }, options };
