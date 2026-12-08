#!/usr/bin/env node
'use strict';

const { fork, exec, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const {
  getCacheRoot,
  ensureStandalone,
  markInUse,
  clearInUse,
  pruneCache,
} = require('../lib/download-manager');
const {
  resolveDataDir,
  resolveDataDirAndPassphrase,
  printDefaultInstanceHint,
  promptPassphrase,
  loadDbKey,
  openEncryptedDb,
  decodeCompressedTextInRows,
} = require('../lib/db-helpers');
const { resolveInstance } = require('../lib/instances');
const { resolveModuleDir, ensureNativeModules, ensureDatabaseNativeModule } = require('../lib/native-modules');
const { palette, disableColour, extractNoColorFlag } = require('../lib/cli/colour');

const PACKAGE_DIR = path.resolve(__dirname, '..');

// Read version from package.json
function getVersion() {
  const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE_DIR, 'package.json'), 'utf-8'));
  return pkg.version;
}

// Parse CLI arguments (process.argv with --no-color already taken off)
function parseArgs(args) {
  const opts = {
    port: 3000,
    host: '',
    dataDir: '',
    instance: '',
    open: false,
    help: false,
    version: false,
    update: false,
  };

  let i = 0;
  while (i < args.length) {
    switch (args[i]) {
      case '--port':
      case '-p':
        opts.port = parseInt(args[++i], 10);
        if (isNaN(opts.port) || opts.port < 1 || opts.port > 65535) {
          console.error('Error: --port must be a number between 1 and 65535');
          process.exit(1);
        }
        break;
      case '--host':
        opts.host = args[++i];
        if (!opts.host) {
          console.error('Error: --host needs an address (e.g. 127.0.0.1 or 0.0.0.0)');
          process.exit(1);
        }
        break;
      case '--data-dir':
      case '-d':
        opts.dataDir = args[++i];
        break;
      case '--instance':
      case '-i':
        opts.instance = args[++i];
        break;
      case '--open':
      case '-o':
        opts.open = true;
        break;
      case '--version':
      case '-v':
        opts.version = true;
        break;
      case '--update':
        opts.update = true;
        break;
      case '--help':
      case '-h':
        opts.help = true;
        break;
      default:
        // Allow subcommands to pass through (they're handled before parseArgs)
        console.error(`Unknown argument: ${args[i]}`);
        console.error('Run "quilltap --help" for usage information.');
        process.exit(1);
    }
    i++;
  }

  return opts;
}

function printHelp() {
  console.log(`
Quilltap - Self-hosted AI workspace

Usage: quilltap [options]
       quilltap <subcommand> [options]

Subcommands:
  db                            Query encrypted databases
  themes                        Manage theme bundles
  docs                          Inspect, read, and export document mounts
  sync <store> <path>           Mirror a database-backed store to a directory
  memories                      Search, browse, and graph memories
  instances                     Register / inspect named Quilltap instances
  logs                          Tail or print an instance log file
  migrations                    Inspect migration status (status / pending / run)
  maintenance                   Run retention / cleanup sweeps (status / run)
  file-verify                   Force-download cloud-evicted data files (iCloud, etc.)
  memory-diff <chatId>          Dump existing memories and dry-run re-extraction for a chat
  recall-replay <chatId>        Replay a turn's memory recall, old vs episodic ranking
  anchor-probe <characterId>    Probe whether episodic anchor lines suppress reinforcement at admission
  completion <shell>            Generate a shell completion script (bash / zsh / fish)

Options:
  -p, --port <number>     Port to listen on (default: 3000)
  --host <address>        Address to bind (default: 127.0.0.1; 0.0.0.0 for every
                          interface — there is no login, so only on a trusted network)
  -d, --data-dir <path>   Data directory (default: platform-specific)
  -i, --instance <name>   Use a registered instance (see 'quilltap instances')
  -o, --open              Open browser after server starts
  -v, --version           Show version number
  --update                Force re-download of application files
  --no-color              Print no colour (also: set NO_COLOR). Colour is only
                          ever used when the output is a terminal
  -h, --help              Show this help message

Data directory defaults:
  macOS:    ~/Library/Application Support/Quilltap
  Linux:    ~/.quilltap
  Windows:  %APPDATA%\\Quilltap

Examples:
  quilltap                              # Start on port 3000
  quilltap -p 8080                      # Start on port 8080
  quilltap -d /mnt/data/quilltap        # Custom data directory
  quilltap -o                           # Start and open browser
  quilltap --update                     # Re-download app files
  quilltap --instance Sandbox db schema # -i/--instance, -d/--data-dir and --passphrase
                                        #   work before or after the subcommand, for
                                        #   every subcommand that reads an instance;
                                        #   --no-color works anywhere

More info: https://quilltap.ai
`);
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

// Main
async function main(args) {
  const opts = parseArgs(args);

  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  const version = getVersion();

  if (opts.version) {
    console.log(version);
    process.exit(0);
  }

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

  if (opts.dataDir && opts.instance) {
    console.error('Error: Specify either --instance or --data-dir, not both.');
    process.exit(1);
  }
  if (opts.instance) {
    try {
      const inst = resolveInstance(opts.instance);
      env.QUILLTAP_DATA_DIR = inst.path;
      opts.dataDir = inst.path; // surfaced in the startup banner below
    } catch (err) {
      console.error(`Error: ${err.message}`);
      process.exit(1);
    }
  } else if (opts.dataDir) {
    env.QUILLTAP_DATA_DIR = path.resolve(opts.dataDir);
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
  if (opts.dataDir) {
    console.log(`  Data dir:  ${env.QUILLTAP_DATA_DIR}`);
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
  const { installSignalForwarding } = require('../lib/signal-forwarding');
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

// ============================================================================
// db subcommand helpers (resolveDataDir, promptPassphrase, loadDbKey) live in
// ../lib/db-helpers.js so the docs subcommand can share them.
// ============================================================================

// ============================================================================
// Instance Lock CLI Commands
// ============================================================================

// The lock is read and judged in ../lib/lock-helpers.js. `assessLock` there is
// the one predicate for "is this lock held", shared with the commands that
// write (`db --write`, `db optimize`, `instances restore-key`, `maintenance
// run`, each of which holds the lock while it runs); nothing in this file probes a PID or measures a heartbeat itself.
//
// The arms below word their output from the verdict it returns (`state`,
// `reason`) and the facts behind it (`alive`, `isNode`, `heartbeatFresh`,
// ...). In one case they are more cautious than its verdict: a fresh heartbeat
// over a dead PID recorded under our own hostname. The verdict there is stale
// — the server and the writers claim such a lock at once — but `--lock-status`
// shows it as ACTIVE by heartbeat and `--lock-clean` refuses to remove it
// until the heartbeat has aged out (lock-clean-refusal.test.ts pins that
// wording). `--lock-override` forces whatever the verdict, and words its
// warning from it.
const {
  HEARTBEAT_FRESH_MS,
  CORRUPT_LOCK_SETTLE_MS,
  assessLock,
  readLockRecord,
  removeLockUnderClaimMutex,
} = require('../lib/lock-helpers');

/** The record's identity: the same holder, the same run, the same last beat. */
function sameLockRecord(a, b, { heartbeat }) {
  return Boolean(a && b) &&
    a.pid === b.pid &&
    a.startedAt === b.startedAt &&
    (!heartbeat || a.lastHeartbeat === b.lastHeartbeat);
}

/**
 * Remove the lock under the claim mutex the server takes when it claims one,
 * so a server starting at this moment cannot lose its fresh lock to us.
 * `stillRemovable` re-reads and re-judges the lock inside the mutex. Exits 1
 * when the lock changed, another process is mid-claim, or the unlink fails.
 */
function removeLockExclusively(lockPath, finalRecord, stillRemovable, removedMessage) {
  let outcome;
  try {
    outcome = removeLockUnderClaimMutex(lockPath, finalRecord, stillRemovable);
  } catch (err) {
    console.error(`Failed to remove lock file: ${err.message}`);
    process.exit(1);
  }
  if (outcome === 'removed') {
    console.log(removedMessage);
    return;
  }
  if (outcome === 'busy') {
    console.error('Another process is claiming the lock right now, so it was left alone. Check `quilltap db --lock-status` and try again.');
  } else {
    console.error('The lock changed while it was being removed (another process took or refreshed it), so it was left alone.');
    console.error('Check `quilltap db --lock-status` and try again.');
  }
  process.exit(1);
}

/**
 * The freshness window in words, derived from the constant the check actually
 * uses — so the sentence `--lock-clean` prints cannot drift away from the
 * behaviour it describes.
 */
function describeFreshWindow() {
  const seconds = Math.round(HEARTBEAT_FRESH_MS / 1000);
  if (seconds % 60 !== 0) return `${seconds} seconds`;
  const minutes = seconds / 60;
  return minutes === 1 ? '1 minute' : `${minutes} minutes`;
}

/**
 * Handle --lock-status, --lock-clean, --lock-override commands.
 */
function handleLockCommand(dataDir, opts) {
  const lockPath = path.join(dataDir, 'quilltap.lock');
  const hostname = require('os').hostname();

  // Read lock file
  const read = readLockRecord(lockPath);
  if (read.state === 'corrupt') {
    if (opts.lockStatus) {
      console.log('Lock file exists but is corrupt or unreadable.');
      console.log(`  Path: ${lockPath}`);
    }
    // `--lock-clean` works on its own here too: it is what `db --write` tells
    // the operator to run when it meets a corrupt lock, and it used to do
    // nothing unless `--lock-status` came with it.
    if (opts.lockClean) {
      // A file that could not be read at all (permissions, an I/O error) may be
      // a live holder's lock, so it is not ours to remove. Only a file that
      // was read and is not a lock record is a crash's leftover.
      if (read.error && read.error.code) {
        console.error(`Lock file could not be read (${read.error.code}), so it will not be removed: ${lockPath}`);
        console.error('Fix what is stopping the read, or delete the file yourself once nothing is using the instance.');
        process.exit(1);
      }
      // A file written moments ago may be a lock some process is still filling
      // in (the same grace the server gives before it claims one).
      let ageMs = Infinity;
      try { ageMs = Date.now() - fs.statSync(lockPath).mtimeMs; } catch { /* gone, or not ours to stat */ }
      if (ageMs < CORRUPT_LOCK_SETTLE_MS) {
        console.error(
          `Lock file is corrupt but was written ${Math.round(ageMs / 1000)}s ago; another process may still be creating it.`
        );
        console.error(`Run --lock-clean again in a few seconds. Path: ${lockPath}`);
        process.exit(1);
      }
      // Still the same unreadable file, under the mutex: a server that has
      // since replaced it with a real lock keeps it.
      let judgedMtimeMs = null;
      try { judgedMtimeMs = fs.statSync(lockPath).mtimeMs; } catch { /* gone */ }
      removeLockExclusively(
        lockPath,
        null,
        () => {
          if (readLockRecord(lockPath).state !== 'corrupt') return false;
          try { return fs.statSync(lockPath).mtimeMs === judgedMtimeMs; } catch { return false; }
        },
        opts.lockStatus ? '  Removed corrupt lock file.' : `Removed corrupt lock file: ${lockPath}`,
      );
    } else if (!opts.lockStatus) {
      console.error(`Lock file exists but is corrupt or unreadable: ${lockPath}`);
      console.error('Remove it with `quilltap db --lock-clean` once nothing is using the instance.');
      process.exit(1);
    }
    return;
  }
  const lock = read.state === 'ok' ? read.lock : null;

  // --lock-status: display current lock state
  if (opts.lockStatus) {
    const C = palette(process.stdout);
    if (!lock) {
      console.log('No instance lock found. Database is not currently claimed.');
      console.log(`  Lock path: ${lockPath}`);
      return;
    }

    const { state, sameHost, alive, isNode, heartbeatAgeMs, heartbeatFresh } =
      assessLock(lock, hostname);

    // Status line
    let status;
    if (alive && isNode) {
      status = `${C.green}ACTIVE${C.reset} (process confirmed running)`;
    } else if (state === 'suspect') {
      const ageStr = Math.round(heartbeatAgeMs / 1000) + 's';
      status = `${C.yellow}SUSPECT${C.reset} (PID alive but does not look like Quilltap — possible PID reuse; heartbeat ${ageStr} ago)` +
        ` — will be auto-claimed once the heartbeat is ${describeFreshWindow()} stale`;
    } else if (heartbeatFresh) {
      const ageStr = Math.round(heartbeatAgeMs / 1000) + 's';
      status = `${C.green}ACTIVE${C.reset} (${lock.environment || 'unknown'}, heartbeat ${ageStr} ago)`;
    } else if (!sameHost) {
      status = `${C.yellow}STALE (${lock.environment || 'unknown'} on ${lock.hostname}, no recent heartbeat)${C.reset} — will be auto-claimed on next startup`;
    } else if (alive) {
      status = `${C.yellow}STALE (PID alive but does not look like Quilltap, and no recent heartbeat — PID reused)${C.reset} — will be auto-claimed on next startup`;
    } else {
      status = `${C.red}STALE (process dead)${C.reset} — will be auto-claimed on next startup`;
    }

    console.log(`Instance Lock Status: ${status}`);
    console.log();
    console.log(`  PID:          ${lock.pid}`);
    console.log(`  Hostname:     ${lock.hostname}${sameHost ? ' (this host)' : ` (recorded name differs from ours: ${hostname})`}`);
    console.log(`  Environment:  ${lock.environment || 'unknown'}`);
    console.log(`  Process:      ${lock.processTitle || 'unknown'}`);
    console.log(`  Started:      ${lock.startedAt || 'unknown'}`);
    if (Number.isInteger(lock.port)) {
      console.log(`  Port:         ${lock.port}`);
    }

    // Show heartbeat age if available
    if (lock.lastHeartbeat) {
      const heartbeatAge = Math.round((Date.now() - new Date(lock.lastHeartbeat).getTime()) / 1000);
      let heartbeatDisplay;
      if (heartbeatAge < 120) {
        heartbeatDisplay = `${heartbeatAge}s ago`;
      } else if (heartbeatAge < 7200) {
        heartbeatDisplay = `${Math.round(heartbeatAge / 60)}m ago`;
      } else {
        heartbeatDisplay = `${Math.round(heartbeatAge / 3600)}h ago`;
      }
      // Warn if a Quilltap-shaped holder's heartbeat is older than the
      // freshness window (process may be hung). A PID that is not Quilltap's
      // is a reused one, not a hung server.
      if (alive && isNode && heartbeatAge > Math.round(HEARTBEAT_FRESH_MS / 1000)) {
        heartbeatDisplay = `${C.yellow}${heartbeatDisplay} (stale — process may be hung)${C.reset}`;
      }
      console.log(`  Heartbeat:    ${heartbeatDisplay}`);
    }

    console.log(`  Lock file:    ${lockPath}`);

    if (lock.history && lock.history.length > 0) {
      console.log();
      console.log(`  Recent history (${lock.history.length} entries):`);
      const recent = lock.history.slice(-10);
      for (const entry of recent) {
        const ts = entry.timestamp ? entry.timestamp.replace('T', ' ').replace(/\.\d+Z$/, 'Z') : '?';
        const detail = entry.detail ? ` — ${entry.detail}` : '';
        console.log(`    [${ts}] ${entry.event} (PID ${entry.pid})${detail}`);
      }
      if (lock.history.length > 10) {
        console.log(`    ... and ${lock.history.length - 10} earlier entries`);
      }
    }
    return;
  }

  // --lock-clean: remove stale locks only
  if (opts.lockClean) {
    if (!lock) {
      console.log('No lock file found. Nothing to clean.');
      return;
    }

    const { sameHost, alive, isNode, heartbeatAgeMs, heartbeatFresh } =
      assessLock(lock, hostname);

    if (alive && isNode) {
      console.log(`Lock is held by a live Quilltap process (PID ${lock.pid}). Cannot clean.`);
      console.log('Stop the running instance first, or use --lock-override to force.');
      process.exit(1);
    } else if (heartbeatFresh) {
      // Reached only when `alive` is false — the arm above has already claimed
      // every confirmed-live case — so this must not assert that anything is
      // running. Freshness alone is the deliberate fallback (bug 126) for
      // environments where PID checks are unreliable; the refusal is right,
      // and what it says is simply what was tested.
      const ageStr = Math.round(heartbeatAgeMs / 1000) + 's';
      console.log(`Lock heartbeat is still fresh (${ageStr} ago). Cannot clean.`);
      console.log(
        `A lock counts as held until its heartbeat is ${describeFreshWindow()} stale, even if its process has gone. ` +
          'Wait it out, or use --lock-override to force.'
      );
      process.exit(1);
    } else if (alive && !isNode) {
      console.log(`Lock references PID ${lock.pid} which is alive but does NOT look like a Quilltap process.`);
      console.log('This is likely a stale lock with a reused PID. Removing.');
    } else if (!sameHost) {
      console.log(`Lock was held by ${lock.environment || 'unknown'} on ${lock.hostname} with no recent heartbeat. Removing stale lock.`);
    } else {
      console.log(`Lock was held by PID ${lock.pid} which is no longer running. Removing stale lock.`);
    }

    // Write a final history entry before deleting
    const finalRecord = { ...lock, history: [...(lock.history || [])] };
    finalRecord.history.push({
      event: 'stale-claimed',
      pid: process.pid,
      hostname: hostname,
      timestamp: new Date().toISOString(),
      detail: `Cleaned via CLI (quilltap db --lock-clean)`,
    });

    // Write final state then remove, under the claim mutex, and only if the
    // lock is still the stale one judged above (same holder, run and last
    // heartbeat, and still not live or fresh). The record is replaced whole,
    // never rewritten in place: a lock file caught half-written reads as a
    // crash leftover to a server starting at that moment.
    removeLockExclusively(
      lockPath,
      finalRecord,
      () => {
        const now = readLockRecord(lockPath);
        if (now.state !== 'ok' || !sameLockRecord(now.lock, lock, { heartbeat: true })) return false;
        const again = assessLock(now.lock, hostname);
        return !(again.alive && again.isNode) && !again.heartbeatFresh;
      },
      'Lock file removed.',
    );
    return;
  }

  // --lock-override: remove the lock whatever its verdict
  if (opts.lockOverride) {
    if (!lock) {
      console.log('No lock file found. Nothing to override.');
      return;
    }

    // Override forces whatever the verdict. The verdict — the same one the
    // server and the writers act on — only chooses what it warns about.
    const { state, reason, alive, isNode, heartbeatAgeMs } = assessLock(lock, hostname);

    if (state === 'active') {
      if (alive && isNode) {
        console.log(`WARNING: Overriding lock held by live process (PID ${lock.pid}, ${lock.environment || 'unknown'}).`);
      } else {
        console.log(`WARNING: Overriding a lock that is still held — ${reason}.`);
      }
      console.log('The other instance may corrupt the database if it is still writing.');
    } else if (state === 'suspect') {
      console.log(
        `WARNING: Overriding a lock whose PID ${lock.pid} is alive but does not look like a Quilltap process, ` +
          `with a heartbeat only ${Math.round(heartbeatAgeMs / 1000)}s old.`
      );
      console.log('The PID has probably been reused, but if a Quilltap instance is still writing, it may corrupt the database.');
    } else {
      console.log(`Overriding stale lock (${reason}).`);
    }

    // Record override in history
    const finalRecord = { ...lock, history: [...(lock.history || [])] };
    finalRecord.history.push({
      event: 'override',
      pid: process.pid,
      hostname: hostname,
      timestamp: new Date().toISOString(),
      detail: `Manual override via CLI (quilltap db --lock-override) — ` +
              (state === 'stale' ? `stale: ${reason}` : `overriding a held lock (${state}): ${reason}`),
    });

    // Write final state then remove so next startup gets a clean acquire —
    // under the claim mutex, and only if the lock is still the one warned
    // about (same holder and run; a live holder's heartbeat may have moved).
    removeLockExclusively(
      lockPath,
      finalRecord,
      () => {
        const now = readLockRecord(lockPath);
        return now.state === 'ok' && sameLockRecord(now.lock, lock, { heartbeat: false });
      },
      'Lock file removed. Next Quilltap startup will acquire a fresh lock.',
    );
    return;
  }
}

function printDbHelp() {
  console.log(`
Quilltap Database Tool

Usage: quilltap db [options] [sql]
       quilltap db <subcommand> [args]

Query your encrypted Quilltap database directly.

Subcommands (high-level shortcuts; auto-pick the right database):
  schema [table]              Schema overview, or details for one table
  schema --grep <text>        Find tables/columns whose name matches
  find character [query]      List or look up characters by name/id
  find chat [query]           List or look up chats by title/id
  find project [query]        List or look up projects by name/id
  chats --character <name|id> Chats containing a character
  chats --project <name|id>   Chats in a project
  messages --chat <id|title>  Recent messages in a chat
                              (flags: --last N --full --from <pid> --type <t>)
  logs --chat <id|title>      LLM logs for a chat
  logs --message <id>         LLM logs for a single message
  logs --character <name|id>  LLM logs for a character
  logs --tail N               Most recent LLM logs
  message <id>                Full content of a single chat message
  log <id>                    Full request/response of a single LLM log
  memories --character <id>   Memories held by a character
                              (flags: --about <id|name>
                              --source AUTO|MANUAL|CONSOLIDATED
                              --tier hot|cold (NULL tier counts as hot)
                              --limit N)
  characters status           Per-character vault readiness report:
                              flag value, vault present, single-file count,
                              Prompts/ and Scenarios/ folder counts, and any
                              divergence between DB columns and vault content.
                              (flags: --id <id|name> --diverged --blocked --limit N)
  characters archives         List archived characters and ARCHIVE bundles on
                              the shelf, loose bundles included. Read-only.
  characters archive <name|id> --write [--port N]
                              Archive a character via the RUNNING server (it
                              holds the export pipeline and the passphrase).
  characters rehydrate <name|id> --write [--port N]
                              Wake an archived character via the running server.
  characters export <name|id> [--out <path>] [--port N]
                              Write a PLAINTEXT .qtap for a character. Archived:
                              decrypts the bundle offline (prompts for the
                              passphrase on protected instances) — the only way
                              to reach packed-away mail/photos/summaries without
                              rehydrating. Live: runs the server's export
                              pipeline (server must be up). Read-only.
  optimize [target...]        Run maintenance (VACUUM + ANALYZE + PRAGMA optimize)
                              on the named databases, or all of them if no
                              target is given. Targets: main, llm-logs,
                              mount-points (or "all"). Refuses to run while a
                              live Quilltap instance holds the lock.
  backup [target...] [--out <dir>]
                              Online consistent snapshot of the encrypted
                              databases. Safe while the server is running.
                              Default destination: <dataDir>/backups/<timestamp>/.
                              Each snapshot is re-opened with the same key and
                              verified with PRAGMA quick_check.
  integrity [target...]       Run PRAGMA integrity_check on the encrypted
                              databases; every page read is decrypted and
                              its Poly1305 tag verified, so tampered pages
                              count as issues. Read-only; safe alongside a live
                              instance. Exit code: 0 ok, 1 issues, 2 open
                              failure.
  Most subcommands also accept --json and --limit N.
  'quilltap db <subcommand> --help' prints that subcommand's own usage and
  runs nothing.

Low-level options (legacy; still supported):
  The database is opened READ-ONLY by default. Add --write to make changes.
  --tables              List all tables in the active database
  --count <table>       Show row count for a table
  --repl                Interactive SQL prompt (extras: .cols, .find).
                        Read-only unless combined with --write.
  --write               Open the database read-write. Claims the instance lock
                        for the duration and releases it on exit. Refuses (no
                        override) if a running server or another instance holds
                        the lock — stop it first. Works with raw SQL and --repl.
  --json                Emit machine-readable JSON instead of a table
                        (works with --tables, --count, and raw SQL)
  --llm-logs            Target the LLM logs database
  --mount-points        Target the document mount-index database
  -d, --data-dir <path> Override data directory (pass instance root)
  -i, --instance <name> Use a registered instance from instances.json
                        (see 'quilltap instances --help')
  --passphrase <pass>   Provide passphrase for encrypted .dbkey
  -p, --port <number>   Port of the running server, for the characters verbs
                        that call it (default: the port in the instance's
                        lock, else 3000)
  -h, --help            Show this help

Instance Lock Commands:
  --lock-status         Show the current instance lock state
  --lock-clean          Remove a stale or damaged lock (never a held one)
  --lock-override       Remove the lock even if it is still held (warns first)

If a passphrase is required and not provided via --passphrase, the tool
will check the QUILLTAP_DB_PASSPHRASE environment variable, then prompt
interactively (with hidden input) if a TTY is available.

Examples:
  quilltap db schema                                   # tables grouped by domain
  quilltap db schema chat_messages                     # columns + indexes + DDL link
  quilltap db find character Friday                    # name → uuid
  quilltap db chats --character Friday                 # all chats with Friday
  quilltap db messages --chat <id> --last 50 --full    # recent messages
  quilltap db logs --chat "physical prompts"           # llm logs for a chat
  quilltap db log <log-id>                             # full request/response
  quilltap db optimize                                 # VACUUM + ANALYZE all DBs
  quilltap db optimize llm-logs                        # only the LLM logs DB
  quilltap db backup                                   # snapshot all DBs to <dataDir>/backups/<ts>/
  quilltap db backup main --out /tmp/qtap-snap         # snapshot only the main DB
  quilltap db integrity                                # integrity_check on every DB
  quilltap db --tables
  quilltap db "SELECT count(*) FROM characters"
  quilltap db --count chat_messages
  quilltap db --repl
  quilltap db --write "UPDATE characters SET title = 'rival' WHERE id = '...'"
  quilltap db --repl --write                           # interactive, read-write
  quilltap db --lock-status
  QUILLTAP_DB_PASSPHRASE=secret quilltap db --tables
`);
}

async function dbCommand(args) {
  // ---- Pre-flight: extract dataDir/passphrase, then check for a verb subcommand
  //      before the legacy flag loop. This lets `quilltap db <verb>` dispatch
  //      to the new high-level commands without touching the legacy path.
  const { runVerb, makeCtx, splitDbArgs, wantsHelp } = require('../lib/db-commands');

  // Take --data-dir / --passphrase / --instance / --port off the line so they
  // can appear anywhere on it, before or after the verb, and find the verb
  // (skipping --count's value, which may be a table named like a verb).
  let split;
  try {
    split = splitDbArgs(args);
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
  const { verbArgs, legacyArgs: cleaned } = split;
  const dataDirOverride = split.dataDir;
  let passphrase = split.passphrase;
  const instanceName = split.instance;

  if (verbArgs) {
    // A verb's --help prints its usage before any instance, key or lock is
    // touched.
    if (wantsHelp(verbArgs.slice(1))) {
      await runVerb(verbArgs, null);
      return;
    }
    let resolved;
    try {
      resolved = resolveDataDirAndPassphrase({
        dataDir: dataDirOverride,
        instance: instanceName,
        passphrase,
      });
    } catch (err) {
      console.error(`Error: ${err.message}`);
      process.exit(1);
    }
    printDefaultInstanceHint(resolved);
    const dataDir = resolved.dataDir;
    let pepper;
    try {
      pepper = await loadDbKey(dataDir, resolved.passphrase);
    } catch (err) {
      console.error(`Error: ${err.message}`);
      process.exit(1);
    }
    const ctx = makeCtx(dataDir, pepper, { port: split.port, instance: instanceName, dataDir: dataDirOverride });
    try {
      await runVerb(verbArgs, ctx);
    } catch (err) {
      if (!err.silent) {
        console.error(`Error: ${err.message}`);
      }
      const code = err.exitCode != null ? err.exitCode : (err.ambiguous ? 2 : 1);
      process.exit(code);
    }
    return;
  }

  // ---- Legacy flag-based path (unchanged) ----
  let useLlmLogs = false;
  let useMountPoints = false;
  let showTables = false;
  let countTable = '';
  let repl = false;
  let writable = false;
  let sql = '';
  let showHelp = false;
  let lockStatus = false;
  let lockClean = false;
  let lockOverride = false;
  let asJson = false;

  let i = 0;
  while (i < cleaned.length) {
    switch (cleaned[i]) {
      case '--llm-logs': useLlmLogs = true; break;
      case '--mount-points': useMountPoints = true; break;
      case '--tables': showTables = true; break;
      case '--count': countTable = cleaned[++i]; break;
      case '--repl': repl = true; break;
      case '--write': writable = true; break;
      case '--json': asJson = true; break;
      case '--help': case '-h': showHelp = true; break;
      case '--lock-status': lockStatus = true; break;
      case '--lock-clean': lockClean = true; break;
      case '--lock-override': lockOverride = true; break;
      default:
        if (cleaned[i].startsWith('-')) {
          console.error(`Unknown option: ${cleaned[i]}`);
          process.exit(1);
        }
        sql = cleaned[i];
        break;
    }
    i++;
  }

  if (showHelp) {
    printDbHelp();
    process.exit(0);
  }

  let legacyResolved;
  try {
    legacyResolved = resolveDataDirAndPassphrase({
      dataDir: dataDirOverride,
      instance: instanceName,
      passphrase,
    });
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
  printDefaultInstanceHint(legacyResolved);
  const dataDir = legacyResolved.dataDir;
  passphrase = legacyResolved.passphrase;

  // ---- Instance lock commands (no database open required) ----
  if (lockStatus || lockClean || lockOverride) {
    handleLockCommand(dataDir, { lockStatus, lockClean, lockOverride });
    return;
  }

  if (useLlmLogs && useMountPoints) {
    console.error('Error: --llm-logs and --mount-points are mutually exclusive');
    process.exit(1);
  }

  let dbFilename;
  let dbFriendlyName;
  let dbConnection;
  if (useLlmLogs) { dbFilename = 'quilltap-llm-logs.db'; dbFriendlyName = 'LLM logs database'; dbConnection = 'llm-logs'; }
  else if (useMountPoints) { dbFilename = 'quilltap-mount-index.db'; dbFriendlyName = 'mount index database'; dbConnection = 'mount-index'; }
  else { dbFilename = 'quilltap.db'; dbFriendlyName = 'main database'; dbConnection = 'main'; }
  const dbPath = path.join(dataDir, dbFilename);

  if (!fs.existsSync(dbPath)) {
    console.error(`Database not found: ${dbPath}`);
    process.exit(1);
  }

  // Load encryption key
  let pepper;
  try {
    pepper = await loadDbKey(dataDir, passphrase);
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }

  // Read-write opens (`--write`, optionally with `--repl`) must claim the
  // instance lock first so a server starting mid-operation refuses to run.
  // Refuses (no override) if a live instance already holds it.
  if (writable) {
    const { acquireWriteLock } = require('../lib/lock-helpers');
    try {
      acquireWriteLock(dataDir);
    } catch (err) {
      console.error(err.message);
      process.exit(1);
    }
  }

  // Open through the one shared opener. It picks the SQLCipher-capable build
  // and prepares the connection as the server does — the reason the low-level
  // path may not roll its own: qt_text() on every database (without it raw SQL
  // cannot read inside a compressed text column, and a --write to
  // chat_messages fails outright because the search-index triggers call it,
  // bug 162) and REGEXP on the LLM logs (#503).
  let db;
  try {
    db = openEncryptedDb(dbPath, pepper, { readonly: !writable, friendlyName: dbFriendlyName, connection: dbConnection });
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }

  try {
    if (showTables) {
      const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
      if (asJson) console.log(JSON.stringify(tables.map(t => t.name), null, 2));
      else for (const t of tables) console.log(t.name);
    } else if (countTable) {
      const row = db.prepare(`SELECT count(*) as count FROM "${countTable}"`).get();
      if (asJson) console.log(JSON.stringify({ table: countTable, count: row.count }, null, 2));
      else console.log(String(row.count));
    } else if (sql) {
      const stmt = db.prepare(sql);
      if (stmt.reader) {
        const rows = stmt.all();
        // Compressed text columns arrive as Buffers; print them as text (bug 173).
        decodeCompressedTextInRows(rows);
        if (asJson) {
          console.log(JSON.stringify(rows, null, 2));
        } else if (rows.length === 0) {
          console.log('(no results)');
        } else {
          console.table(rows);
        }
      } else {
        const info = stmt.run();
        if (asJson) console.log(JSON.stringify({ changes: info.changes, lastInsertRowid: Number(info.lastInsertRowid) }, null, 2));
        else console.log(`Changes: ${info.changes}`);
      }
    } else if (repl) {
      const readline = require('readline');
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'quilltap> ' });
      console.log(`Connected to ${dbPath}${writable ? '  (read-write — instance lock held)' : '  (read-only)'}`);
      console.log('Type .tables, .schema <table>, .cols <table>, .find <text>, or SQL. Ctrl+D to exit.\n');
      rl.prompt();
      rl.on('line', (line) => {
        const trimmed = line.trim();
        if (!trimmed) { rl.prompt(); return; }
        try {
          if (trimmed === '.tables') {
            const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
            for (const t of tables) console.log(t.name);
          } else if (trimmed.startsWith('.schema')) {
            const table = trimmed.split(/\s+/)[1];
            if (!table) { console.log('Usage: .schema <table>'); }
            else {
              const row = db.prepare("SELECT sql FROM sqlite_master WHERE name = ?").get(table);
              console.log(row ? row.sql : `Table '${table}' not found`);
            }
          } else if (trimmed.startsWith('.cols')) {
            const table = trimmed.split(/\s+/)[1];
            if (!table) { console.log('Usage: .cols <table>'); }
            else {
              const cols = db.prepare(`PRAGMA table_info("${table.replace(/"/g, '""')}")`).all();
              if (cols.length === 0) console.log(`Table '${table}' not found`);
              else console.table(cols.map(c => ({
                name: c.name, type: c.type,
                notNull: c.notnull ? 'NOT NULL' : '',
                default: c.dflt_value === null ? '' : c.dflt_value,
                pk: c.pk ? 'pk' : '',
              })));
            }
          } else if (trimmed.startsWith('.find')) {
            const needle = trimmed.slice(5).trim();
            if (!needle) { console.log('Usage: .find <text>'); }
            else {
              const lc = needle.toLowerCase();
              const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(r => r.name);
              const matches = [];
              for (const t of tables) {
                const tableHit = t.toLowerCase().includes(lc);
                const cols = db.prepare(`PRAGMA table_info("${t.replace(/"/g, '""')}")`).all();
                const colHits = cols.filter(c => c.name.toLowerCase().includes(lc)).map(c => c.name);
                if (tableHit || colHits.length) matches.push({ table: t, tableMatch: tableHit, columns: colHits });
              }
              if (matches.length === 0) console.log(`No tables or columns matching '${needle}'`);
              else for (const m of matches) {
                const flag = m.tableMatch ? '*' : ' ';
                console.log(`${flag} ${m.table}${m.columns.length ? '  ' + m.columns.map(c => '.' + c).join(', ') : ''}`);
              }
            }
          } else {
            const stmt = db.prepare(trimmed);
            if (stmt.reader) {
              const rows = stmt.all();
              decodeCompressedTextInRows(rows);
              if (rows.length === 0) console.log('(no results)');
              else console.table(rows);
            } else {
              const info = stmt.run();
              console.log(`Changes: ${info.changes}`);
            }
          }
        } catch (err) {
          console.error(`Error: ${err.message}`);
          if (!writable && /readonly|read-only/i.test(err.message)) {
            console.error('This REPL is read-only. Exit and re-run as `quilltap db --repl --write` to make changes.');
          }
        }
        rl.prompt();
      });
      rl.on('close', () => {
        db.close();
        if (writable) {
          const { releaseWriteLock } = require('../lib/lock-helpers');
          releaseWriteLock(dataDir);
        }
        process.exit(0);
      });
      return; // Don't close db yet — REPL is interactive
    } else {
      printDbHelp();
    }
  } catch (err) {
    if (!writable && /readonly|read-only/i.test(err.message)) {
      console.error('This database was opened read-only, so it cannot be modified.');
      console.error('Re-run with --write to make changes — it claims the instance lock while it runs');
      console.error('and refuses if another Quilltap instance is using the database. For example:');
      console.error(`  quilltap db --write ${sql ? JSON.stringify(sql) : '"UPDATE ..."'}`);
    } else {
      console.error(`Error: ${err.message}`);
    }
    process.exitCode = 1;
  } finally {
    if (!repl) db.close();
    if (writable && !repl) {
      const { releaseWriteLock } = require('../lib/lock-helpers');
      releaseWriteLock(dataDir);
    }
  }
}

// Route to subcommand or main.
//
// Universal flags (-i/--instance, -d/--data-dir, --passphrase, -p/--port) may
// appear *before* the subcommand (--no-color is taken off the line first), e.g. `quilltap --instance Friday db schema`.
// We locate the subcommand by walking the args and skipping those
// value-taking flags (so an instance literally named "db" is not mistaken for
// the subcommand), then hand every other arg — including the leading flags —
// to the subcommand. Each subcommand parses these flags position-independently,
// so they behave the same before or after the verb.
const SUBCOMMANDS = new Set([
  'db', 'themes', 'docs', 'sync', 'memories', 'instances', 'memory-diff', 'recall-replay', 'anchor-probe', 'completion', 'logs', 'migrations', 'maintenance', 'file-verify',
]);
// Global flags that consume the following token as their value.
const GLOBAL_VALUE_FLAGS = new Set(['-p', '--port', '-d', '--data-dir', '-i', '--instance', '--passphrase']);

function locateSubcommand(argv) {
  for (let k = 0; k < argv.length; k++) {
    const a = argv[k];
    if (GLOBAL_VALUE_FLAGS.has(a)) { k++; continue; } // skip the flag's value
    if (a.startsWith('-')) continue;                  // boolean / unknown flag
    return SUBCOMMANDS.has(a) ? k : -1;               // first bare token decides
  }
  return -1;
}

// --no-color is global and taken off before anything else parses the line.
const { args: cliArgs, noColor } = extractNoColorFlag(process.argv.slice(2));
if (noColor) disableColour();
const subIdx = locateSubcommand(cliArgs);
const subName = subIdx >= 0 ? cliArgs[subIdx] : '';
// Everything except the subcommand token itself (leading global flags kept).
const subArgs = subIdx >= 0 ? [...cliArgs.slice(0, subIdx), ...cliArgs.slice(subIdx + 1)] : [];

// Subcommands load the SQLCipher binding directly and never reach main()'s
// native-module check, so check the driver here first. Silent when healthy;
// when the prebuilt binary won't load (unsupported platform, old glibc) it
// explains why with a warning rather than an error.
// `file-verify` is excluded: it's a pure-fs recovery tool that never opens the
// database, so it must work even when the native binding is broken.
if (subName && subName !== 'file-verify') {
  ensureDatabaseNativeModule();
}

if (subName === 'db') {
  dbCommand(subArgs);
} else if (subName === 'themes') {
  const { themesCommand } = require('../lib/theme-commands');
  themesCommand(subArgs);
} else if (subName === 'docs') {
  const { docsCommand } = require('../lib/docs-commands');
  docsCommand(subArgs);
} else if (subName === 'sync') {
  const { syncCommand } = require('../lib/sync-command');
  syncCommand(subArgs).catch(err => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
} else if (subName === 'memories') {
  const { memoriesCommand } = require('../lib/memories-commands');
  memoriesCommand(subArgs).catch(err => {
    if (!err.silent) {
      console.error(`Error: ${err.message}`);
    }
    const code = err.exitCode != null ? err.exitCode : (err.ambiguous ? 2 : 1);
    process.exit(code);
  });
} else if (subName === 'instances') {
  const { instancesCommand } = require('../lib/instances-commands');
  instancesCommand(subArgs).catch(err => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
} else if (subName === 'memory-diff') {
  const { memoryDiffCommand } = require('../lib/memory-diff-command');
  memoryDiffCommand(subArgs).catch(err => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
} else if (subName === 'recall-replay') {
  const { recallReplayCommand } = require('../lib/recall-replay-command');
  recallReplayCommand(subArgs).catch(err => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
} else if (subName === 'anchor-probe') {
  const { anchorProbeCommand } = require('../lib/anchor-probe-command');
  anchorProbeCommand(subArgs).catch(err => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
} else if (subName === 'completion') {
  const { completionCommand } = require('../lib/completion-commands');
  completionCommand(subArgs).catch(err => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
} else if (subName === 'logs') {
  const { logsCommand } = require('../lib/logs-commands');
  logsCommand(subArgs).catch(err => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
} else if (subName === 'migrations') {
  const { migrationsCommand } = require('../lib/migrations-commands');
  migrationsCommand(subArgs).catch(err => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
} else if (subName === 'maintenance') {
  const { maintenanceCommand } = require('../lib/maintenance-commands');
  maintenanceCommand(subArgs).catch(err => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
} else if (subName === 'file-verify') {
  const { fileVerifyCommand } = require('../lib/file-verify-commands');
  fileVerifyCommand(subArgs).catch(err => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
} else {
  main(cliArgs);
}
