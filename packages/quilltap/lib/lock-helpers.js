'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

// ============================================================================
// Is this lock held?
//
// One predicate answers that for the whole CLI: the writers (`db --write`,
// `db optimize`, `instances restore-key`, `maintenance run`) through
// getLockStatus(), and `db --lock-status` / `--lock-clean` / `--lock-override`
// through assessLock() directly. It mirrors the server's own decision in
// lib/database/backends/sqlite/instance-lock.ts (decideLockClaim), which this
// plain-JS package cannot import. So that the two cannot drift, both are run
// against one table of cases:
// __tests__/unit/lib/database/instance-lock-verdicts.fixture.json.
//
// A hostname that differs from ours does NOT mean a different machine. macOS
// derives gethostname() dynamically when `scutil --get HostName` is unset, so
// one Mac reports e.g. "MacBook-Pro.local" and "Mac" at different times (bug
// 126). Reading "different hostname" as "someone else's dead lock" is how a
// writer came to open the database beside a running server.
// ============================================================================

/**
 * How long a lock's heartbeat may go unrefreshed before its holder is presumed
 * gone. Must equal HEARTBEAT_FRESH_MS in the server's instance-lock.ts; the
 * shared verdict table pins both.
 */
const HEARTBEAT_FRESH_MS = 5 * 60 * 1000;

/**
 * How long a lock file that is not a lock record must have sat untouched
 * before it may be removed as a crash's leftover. A writer that creates the
 * file and then fills it in leaves it empty for an instant. Equals
 * CORRUPT_LOCK_SETTLE_MS in the server's instance-lock.ts.
 */
const CORRUPT_LOCK_SETTLE_MS = 5000;

/** Check whether a PID is alive using signal 0. EPERM means it exists. */
function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

/** Command names a Quilltap server runs under; the server's probe uses the same. */
const QUILLTAP_PROCESS_PATTERN = /node|electron|quilltap|next-server/i;

/**
 * Does this PID look like a Node/Quilltap process (best effort)? Conservative:
 * answers true whenever it cannot tell. The server's copy is
 * `pidLooksLikeNode` in lib/database/backends/sqlite/instance-lock.ts.
 */
function verifyPidIsNode(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  const probe = { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'pipe'] };
  try {
    if (process.platform === 'linux') {
      const cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8');
      return QUILLTAP_PROCESS_PATTERN.test(cmdline.split('\0')[0] || '');
    }
    if (process.platform === 'darwin') {
      return QUILLTAP_PROCESS_PATTERN.test(execFileSync('ps', ['-p', String(pid), '-o', 'comm='], probe).trim());
    }
    if (process.platform === 'win32') {
      return QUILLTAP_PROCESS_PATTERN.test(execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/NH'], probe).trim());
    }
    return true;
  } catch {
    return true;
  }
}

/**
 * THE predicate. Pure: every fact about the outside world comes in as an
 * argument, which is what lets the shared verdict table drive it.
 *
 * The rule, which is the server's, case for case:
 *   - The PID is alive here and looks like Node/Quilltap: active, under any
 *     hostname and however old the heartbeat. On a Mac whose hostname has
 *     flipped that PID is the running server, and a heartbeat can be old while
 *     the process is asleep or busy.
 *   - Same hostname, PID dead: stale at once, whatever the heartbeat says.
 *   - Same hostname, PID alive but not Node/Quilltap: the PID has most likely
 *     been reused since a crash. `suspect` (held) while the heartbeat is
 *     fresh, stale once it is not.
 *   - Different hostname otherwise: held while the heartbeat is fresh, in ANY
 *     environment, not only Docker.
 *
 * A lock PID that is the asker's own PID number never counts as a live
 * holder: probing it would only find the asker. On the same hostname its
 * writer is gone (stale); under another hostname — a container whose server
 * crashed as PID 1, read by a CLI that is PID 1 in its own container — the
 * heartbeat decides. The server's `decideLockClaim` treats it the same way.
 *
 * @param {object} lock  The parsed lock record.
 * @param {{ hostname: string, askerPid: number, pidAlive: boolean, looksLikeNode: boolean, now: number }} facts
 *   `hostname` is the name this machine reports now; `askerPid` the PID of the
 *   process asking; `pidAlive` whether lock.pid exists here; `looksLikeNode`
 *   whether that process looks like Node/Quilltap (ignored when the PID is
 *   dead); `now` in epoch ms.
 * @returns {{ state: 'active'|'suspect'|'stale', reason: string, sameHost: boolean,
 *            alive: boolean, isNode: boolean, heartbeatAgeMs: number, heartbeatFresh: boolean }}
 *   A writer may claim the lock only when `state` is 'stale'.
 */
function assessLockRecord(lock, { hostname, askerPid, pidAlive, looksLikeNode, now }) {
  const sameHost = lock.hostname === hostname;
  const pidIsAsker = lock.pid === askerPid;
  const alive = Boolean(pidAlive) && !pidIsAsker;
  const isNode = alive && Boolean(looksLikeNode);
  const heartbeatAgeMs = lock.lastHeartbeat
    ? now - new Date(lock.lastHeartbeat).getTime()
    : Infinity;
  const heartbeatFresh = heartbeatAgeMs < HEARTBEAT_FRESH_MS;
  const verdict = (state, reason) => ({
    state, reason, sameHost, alive, isNode, heartbeatAgeMs, heartbeatFresh,
  });

  if (sameHost) {
    if (pidIsAsker) {
      return verdict('stale', `PID ${lock.pid} is this process's own, so whoever wrote the lock is gone`);
    }
    if (!alive) {
      return verdict('stale', `PID ${lock.pid} is no longer running`);
    }
    if (isNode) {
      return verdict('active', `held by PID ${lock.pid} on this host`);
    }
    if (heartbeatFresh) {
      return verdict(
        'suspect',
        `PID ${lock.pid} is alive but does not look like a Quilltap process, and its heartbeat is still fresh`,
      );
    }
    return verdict(
      'stale',
      `PID ${lock.pid} is alive but does not look like a Quilltap process, and the lock has no recent heartbeat — the PID has been reused`,
    );
  }

  if (isNode) {
    return verdict(
      'active',
      `held by PID ${lock.pid}, which is alive on this machine (the lock was recorded under hostname ${lock.hostname})`,
    );
  }
  if (heartbeatFresh) {
    const ageStr = Math.round(heartbeatAgeMs / 1000) + 's';
    return verdict(
      'active',
      `held by ${lock.environment || 'unknown'} instance on ${lock.hostname} (heartbeat ${ageStr} ago)`,
    );
  }
  return verdict('stale', `held by ${lock.hostname} but no recent heartbeat`);
}

/**
 * The predicate applied to this machine, now: probes the PID and reads the
 * clock, then defers to assessLockRecord(). The PID is probed whatever
 * hostname the lock records — except this process's own, where the probe
 * would only find us.
 */
function assessLock(lock, hostname = os.hostname()) {
  const askerPid = process.pid;
  const pidAlive = lock.pid !== askerPid && isPidAlive(lock.pid);
  const looksLikeNode = pidAlive ? verifyPidIsNode(lock.pid) : false;
  return assessLockRecord(lock, { hostname, askerPid, pidAlive, looksLikeNode, now: Date.now() });
}

/**
 * Read the lock file.
 *
 * @returns {{ state: 'absent' } | { state: 'corrupt', error: Error } | { state: 'ok', lock: object }}
 *   `corrupt` covers a file that cannot be read and one that is not a JSON
 *   object; either way nothing here may be taken for "no lock".
 */
function readLockRecord(lockPath) {
  let raw;
  try {
    raw = fs.readFileSync(lockPath, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return { state: 'absent' };
    return { state: 'corrupt', error: err };
  }
  let lock;
  try {
    lock = JSON.parse(raw);
  } catch (err) {
    return { state: 'corrupt', error: err };
  }
  if (lock === null || typeof lock !== 'object' || Array.isArray(lock)) {
    return { state: 'corrupt', error: new Error('lock file is not a JSON object') };
  }
  return { state: 'ok', lock };
}

/**
 * Inspect the instance lock at <dataDir>/quilltap.lock and decide whether it
 * is *actively* held by a live Quilltap process.
 *
 * Returns:
 *   { state: 'absent', lockPath }                      — no lock file
 *   { state: 'corrupt', lockPath }                     — file exists but unreadable
 *   { state: 'active', lock, lockPath, reason }        — held by a live owner
 *   { state: 'stale',  lock, lockPath, reason }        — owner is gone
 *   { state: 'suspect', lock, lockPath, reason }       — PID alive but not Quilltap-shaped
 *
 * The last three are assessLock()'s verdict, unaltered.
 */
function getLockStatus(dataDir) {
  const lockPath = path.join(dataDir, 'quilltap.lock');
  const read = readLockRecord(lockPath);

  if (read.state === 'absent') {
    return { state: 'absent', lockPath };
  }
  if (read.state === 'corrupt') {
    return { state: 'corrupt', lockPath };
  }

  const { state, reason } = assessLock(read.lock);
  return { state, lock: read.lock, lockPath, reason };
}

// ============================================================================
// Server port resolution
//
// CLI tools that talk to a RUNNING server over HTTP (memory-diff, recall-replay,
// anchor-probe, memories consolidate) need its port. The server records the
// port it listens on in the instance lock, so naming an instance (or a data
// dir) is enough to find it. An explicit --port always wins.
// ============================================================================

const DEFAULT_SERVER_PORT = 3000;

/**
 * Decide which port to call.
 *
 * @param {{ port?: number, instance?: string, dataDir?: string }} opts
 *   `port` is the explicit --port (undefined when not given).
 * @returns {{ port: number, source: 'flag'|'lock'|'default', note: string|null,
 *            hint: string }}
 *   `note` is a one-line message to print when the lock supplied the port;
 *   `hint` is the connection-failure advice.
 * @throws if both instance and dataDir are given, or the instance is unknown.
 */
function resolveServerPort({ port, instance, dataDir } = {}) {
  const baseHint = 'Start the server (npm run dev) or pass --port to match a non-default port.';
  if (port !== undefined && port !== null) {
    return { port, source: 'flag', note: null, hint: baseHint };
  }
  if (!instance && !dataDir) {
    return { port: DEFAULT_SERVER_PORT, source: 'default', note: null, hint: baseHint };
  }

  // Lazy require: db-helpers is heavier and nothing else here needs it.
  const { resolveDataDirAndPassphrase } = require('./db-helpers');
  const resolved = resolveDataDirAndPassphrase({ instance, dataDir });
  const label = resolved.instanceName || resolved.dataDir;
  const status = getLockStatus(resolved.dataDir);
  const lockPort = status.lock && Number.isInteger(status.lock.port) &&
    status.lock.port >= 1 && status.lock.port <= 65535
    ? status.lock.port
    : null;

  if (status.state === 'active' && lockPort !== null) {
    return {
      port: lockPort,
      source: 'lock',
      note: `Using port ${lockPort} from the ${label} instance lock`,
      hint: baseHint,
    };
  }

  let why;
  if (status.state === 'active') why = 'its lock records no port (server predates port recording)';
  else if (status.state === 'absent') why = 'it has no instance lock, so no server appears to be running';
  else if (status.state === 'stale') why = `its lock is stale (${status.reason})`;
  else if (status.state === 'suspect') why = `its lock looks suspect (${status.reason})`;
  else why = 'its lock file is unreadable';
  return {
    port: DEFAULT_SERVER_PORT,
    source: 'default',
    note: null,
    hint: `${baseHint}\nNo port found for the ${label} instance: ${why}; fell back to ${DEFAULT_SERVER_PORT}.`,
  };
}


// ============================================================================
// Write-lock acquire / release
//
// When the CLI opens the database read-write (`quilltap db --write`), it must
// claim the very same `<dataDir>/quilltap.lock` the server uses, in the very
// same JSON shape, so that a server starting mid-operation sees it and refuses
// to run. This mirrors `lib/database/backends/sqlite/instance-lock.ts`
// (buildLockContent / addHistoryEntry / writeLockFile / acquireInstanceLock /
// releaseInstanceLock). We reuse getLockStatus() above for the live/stale
// decision rather than re-deriving liveness.
//
// Hard rule: NO overrides. A live lock (state 'active' or 'suspect') is always
// refused. Only an absent or stale (dead-PID / no-heartbeat) lock is claimed —
// claiming a dead lock is exactly what the server does and is not an override.
// ============================================================================

const MAX_HISTORY_ENTRIES = 50;

// The lock record this process wrote, captured at write time: where it is, and
// the PID and acquisition timestamp in it. "Is this lock mine" is answered
// against this snapshot, the way the server answers it — never by comparing
// hostnames, which can change under a long `db --repl --write` session and
// would then make us drop our own heartbeat and leave our own lock behind.
// Any process that takes the lock overwrites both fields, so a real takeover
// still shows.
let ownedLock = null;
let heartbeatTimer = null;
let exitHandlersRegistered = false;

function rememberOwnedLock(lockPath, content) {
  ownedLock = { lockPath, pid: content.pid, startedAt: content.startedAt };
}

/** Is the record at `lockPath` still the one this process wrote? */
function isOwnedLock(lockPath, lock) {
  return ownedLock !== null &&
    ownedLock.lockPath === lockPath &&
    lock.pid === ownedLock.pid &&
    lock.startedAt === ownedLock.startedAt;
}

/**
 * Detect the runtime environment for lock metadata. JS port of the server's
 * detectEnvironmentType() so a CLI run inside Docker writes the right
 * environment and the cross-host heartbeat semantics keep working.
 */
function detectEnvironmentType() {
  if (process.versions && process.versions.electron) return 'electron';
  if (process.env.ELECTRON_DEV) return 'electron';
  if (require('./platform-paths').isDockerContainer()) return 'docker';
  return 'local';
}

/** Build a fresh lock content object for the current process. */
function buildLockContent() {
  const now = new Date().toISOString();
  return {
    pid: process.pid,
    hostname: os.hostname(),
    startedAt: now,
    lastHeartbeat: now,
    environment: detectEnvironmentType(),
    processTitle: process.title,
    processArgv0: process.argv[0] || '',
    history: [],
  };
}

/** Append a history entry, trimming to MAX_HISTORY_ENTRIES. Returns a new object. */
function addHistoryEntry(content, event, detail) {
  const entry = {
    event,
    pid: process.pid,
    hostname: os.hostname(),
    timestamp: new Date().toISOString(),
    ...(detail ? { detail } : {}),
  };
  const history = [...(content.history || []), entry];
  if (history.length > MAX_HISTORY_ENTRIES) {
    history.splice(0, history.length - MAX_HISTORY_ENTRIES);
  }
  return { ...content, history };
}

/**
 * A temp name beside the lock that no other writer will pick. Two processes
 * sharing one temp name could rename each other's half-written file into
 * place, and a file at the lock path must always be a complete record.
 */
function tempPathFor(lockPath) {
  return `${lockPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
}

/** Replace the lock file atomically via tmp + rename (matches the server). */
function writeLockFileAtomic(lockPath, content) {
  const tmpPath = tempPathFor(lockPath);
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(content, null, 2) + '\n', 'utf8');
    fs.renameSync(tmpPath, lockPath);
  } catch (err) {
    try { fs.unlinkSync(tmpPath); } catch { /* ignore cleanup failure */ }
    throw err;
  }
}

/** Write `data` to an open descriptor and push it to disk where the filesystem can. */
function writeAndSync(fd, data) {
  fs.writeSync(fd, data, 0, 'utf8');
  try { fs.fsyncSync(fd); } catch { /* not every filesystem can; nothing depends on it */ }
}

/**
 * Create the lock file, failing if one exists, so that it is never visible
 * half-written (matches the server's createLockFileExclusive).
 *
 * The record is written to a temp file and hard-linked into place: link()
 * fails with EEXIST when a lock is already there, and the name appears with
 * the whole record behind it. The server claims a lock file that is not a
 * complete record as left over from a crash, which is only safe if no live
 * writer ever shows one — an exclusive create followed by a write does.
 *
 * @returns {boolean} true if we created the lock; false if one is there.
 */
function createLockFileExclusive(lockPath, content) {
  const data = JSON.stringify(content, null, 2) + '\n';
  const tmpPath = tempPathFor(lockPath);
  try {
    const fd = fs.openSync(tmpPath, 'wx');
    try {
      writeAndSync(fd, data);
    } finally {
      fs.closeSync(fd);
    }
    try {
      fs.linkSync(tmpPath, lockPath);
      return true;
    } catch (err) {
      if (err.code === 'EEXIST') return false;
      // Anything else, having just written a file in this directory, means the
      // filesystem has no hard links (exFAT, some network mounts). Fall through.
    }
  } finally {
    try { fs.unlinkSync(tmpPath); } catch { /* ignore cleanup failure */ }
  }
  return createLockFileWithoutHardLinks(lockPath, content, data);
}

/**
 * Exclusive create for a filesystem without hard links. Still exclusive, but
 * the file exists empty for an instant before the record lands in it, and a
 * process reading it in that instant takes it for a crash leftover and claims
 * it. So the create only counts if our record is what is there afterwards.
 */
function createLockFileWithoutHardLinks(lockPath, content, data) {
  let fd;
  try {
    fd = fs.openSync(lockPath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY);
  } catch (err) {
    if (err.code === 'EEXIST') return false;
    throw err;
  }
  try {
    writeAndSync(fd, data);
  } finally {
    fs.closeSync(fd);
  }
  const read = readLockRecord(lockPath);
  return read.state === 'ok' &&
    read.lock.pid === content.pid &&
    read.lock.startedAt === content.startedAt;
}

function startHeartbeat(lockPath) {
  stopHeartbeat();
  // 60s like the server. unref() so a one-shot command (which exits in
  // milliseconds) is never held open by the timer; only long `--repl --write`
  // sessions ever actually beat.
  heartbeatTimer = setInterval(() => {
    try {
      const read = readLockRecord(lockPath);
      // Gone, or unreadable this tick: nothing to refresh. Try again next tick.
      if (read.state !== 'ok') return;
      if (!isOwnedLock(lockPath, read.lock)) {
        // We no longer own the lock — stop beating, don't fight over it.
        stopHeartbeat();
        return;
      }
      const lock = read.lock;
      lock.lastHeartbeat = new Date().toISOString();
      // The hostname is a label; keep it current when the OS renames us.
      lock.hostname = os.hostname();
      writeLockFileAtomic(lockPath, lock);
    } catch { /* best effort */ }
  }, 60_000);
  if (typeof heartbeatTimer.unref === 'function') heartbeatTimer.unref();
}

function stopHeartbeat() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

function registerExitHandlers(dataDir) {
  if (exitHandlersRegistered) return;
  exitHandlersRegistered = true;
  // 'exit' can only run sync work — releaseWriteLock's unlink is sync, so this works.
  process.once('exit', () => { releaseWriteLock(dataDir); });
  process.once('SIGINT', () => { releaseWriteLock(dataDir); process.exit(130); });
  process.once('SIGTERM', () => { releaseWriteLock(dataDir); process.exit(143); });
  process.once('uncaughtException', (err) => {
    releaseWriteLock(dataDir);
    console.error(err && err.stack ? err.stack : String(err));
    process.exit(1);
  });
}

/**
 * Acquire the instance lock for a read-write CLI session. Throws (with
 * `.locked = true` when a live instance holds it) if the lock is not free.
 * On success the lock is held until releaseWriteLock() / process exit.
 */
function acquireWriteLock(dataDir) {
  const lockPath = path.join(dataDir, 'quilltap.lock');
  const status = getLockStatus(dataDir);

  if (status.state === 'active' || status.state === 'suspect') {
    const lines = [`Database is currently in use — ${status.reason}.`];
    if (status.state === 'active') {
      lines.push('Stop the running Quilltap instance before opening the database read-write.');
    } else {
      // `--lock-clean` refuses a fresh heartbeat, and a suspect lock has one.
      lines.push('Its PID may have been reused since a crash. The lock is claimed automatically once its');
      lines.push(`heartbeat is ${Math.round(HEARTBEAT_FRESH_MS / 60000)} minutes old; try again then.`);
    }
    lines.push('(See `quilltap db --lock-status` for details.)');
    const err = new Error(lines.join('\n'));
    err.locked = true;
    throw err;
  }
  if (status.state === 'corrupt') {
    throw new Error(
      `Lock file at ${status.lockPath} is corrupt. Inspect it manually or clean it with ` +
      '`quilltap db --lock-clean`, then retry.',
    );
  }

  if (status.state === 'stale') {
    // Dead PID / no recent heartbeat — claim it, preserving history.
    finishAcquire(dataDir, lockPath, claimStaleLock(lockPath, status.lock, status.reason));
    return;
  }

  // Absent — exclusive create so we lose cleanly to any racing process.
  const content = addHistoryEntry(buildLockContent(), 'acquired', 'Read-write CLI session (quilltap db --write)');
  if (createLockFileExclusive(lockPath, content)) {
    finishAcquire(dataDir, lockPath, content);
    return;
  }

  // Someone created the lock between our check and our create. Re-decide.
  const recheck = getLockStatus(dataDir);
  if (recheck.state === 'active' || recheck.state === 'suspect' || recheck.state === 'corrupt') {
    const e = new Error(
      `Database is currently in use — ${recheck.reason || 'lock just claimed by another process'}.\n` +
      'Stop the running Quilltap instance before opening the database read-write.',
    );
    e.locked = true;
    throw e;
  }
  // Now stale (or absent again) — claim it.
  finishAcquire(
    dataDir,
    lockPath,
    claimStaleLock(lockPath, recheck.lock || buildLockContent(), recheck.reason || 'reclaimed after race'),
  );
}

/**
 * Overwrite a stale lock with our process info, preserving prior history.
 * Returns the record written.
 */
function claimStaleLock(lockPath, existing, reason) {
  let content = { ...buildLockContent(), history: (existing && existing.history) || [] };
  content = addHistoryEntry(content, 'stale-detected', reason);
  content = addHistoryEntry(content, 'stale-claimed', `Claimed by PID ${process.pid} (quilltap db --write)`);
  writeLockFileAtomic(lockPath, content);
  return content;
}

function finishAcquire(dataDir, lockPath, content) {
  rememberOwnedLock(lockPath, content);
  startHeartbeat(lockPath);
  registerExitHandlers(dataDir);
}

/**
 * Release the lock if (and only if) it is still the record this process
 * wrote. Idempotent; never throws.
 */
function releaseWriteLock(dataDir) {
  stopHeartbeat();
  const lockPath = path.join(dataDir, 'quilltap.lock');
  try {
    const read = readLockRecord(lockPath);
    // Gone already, or unreadable — don't touch a lock we can't prove is ours.
    if (read.state !== 'ok') return;
    if (!isOwnedLock(lockPath, read.lock)) return;
    const updated = addHistoryEntry(read.lock, 'released', `Released by PID ${process.pid} (quilltap db --write)`);
    try { writeLockFileAtomic(lockPath, updated); } catch { /* best effort */ }
    try { fs.unlinkSync(lockPath); } catch { /* best effort */ }
  } catch {
    /* never throw from release */
  } finally {
    if (ownedLock !== null && ownedLock.lockPath === lockPath) ownedLock = null;
  }
}

module.exports = {
  HEARTBEAT_FRESH_MS,
  CORRUPT_LOCK_SETTLE_MS,
  getLockStatus,
  assessLock,
  assessLockRecord,
  readLockRecord,
  acquireWriteLock,
  releaseWriteLock,
  writeLockFileAtomic,
  resolveServerPort,
};
