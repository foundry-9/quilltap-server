'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

// The lock's shared core: the records, the verdict (decideLockClaim), the file
// primitives and the claim mutex, from the server's own
// lib/database/backends/sqlite/instance-lock-core.ts through the generated
// bundle. Required on first use, as the CLI requires everything else.
function core() {
  return require('./cli-core.generated');
}

// ============================================================================
// Is this lock held?
//
// One predicate answers that for the whole CLI: the writers (`db --write`,
// `db optimize`, `instances restore-key`, `maintenance run`), each of which
// claims the lock for its run through acquireWriteLock() (judged by
// getLockStatus()), and `db --lock-status` / `--lock-clean` / `--lock-override`
// through assessLock() directly. It is the server's own decision,
// decideLockClaim, behind the CLI's active / suspect / stale wording, and the
// shared table of cases holds both to it:
// __tests__/unit/lib/database/instance-lock-verdicts.fixture.json.
//
// A hostname that differs from ours does NOT mean a different machine. macOS
// derives gethostname() dynamically when `scutil --get HostName` is unset, so
// one Mac reports e.g. "MacBook-Pro.local" and "Mac" at different times (bug
// 126). Reading "different hostname" as "someone else's dead lock" is how a
// writer came to open the database beside a running server.
// ============================================================================

/** Check whether a PID is alive using signal 0. EPERM means it exists. */
function isPidAlive(pid) {
  return core().isPidAlive(pid);
}

/**
 * THE predicate: the server's decideLockClaim, in the CLI's words. Pure: every
 * fact about the outside world comes in as an argument, which is what lets the
 * shared verdict table drive it.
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
 * writer is gone (stale; the server's `reentrant`, since a writer never
 * re-enters); under another hostname — a container whose server crashed as
 * PID 1, read by a CLI that is PID 1 in its own container — the heartbeat
 * decides.
 *
 * The mapping: `held` by an unrecognised process is `suspect`, any other
 * `held` is `active`, `stale` is `stale`, and `reentrant` is `stale`.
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
  const decision = core().decideLockClaim(lock, {
    hostname,
    pid: askerPid,
    ownRecord: false,
    pidAlive: Boolean(pidAlive),
    looksLikeNode: Boolean(looksLikeNode),
    now,
  });
  const { sameHost, heartbeatAgeMs, heartbeatFresh } = decision;
  const alive = Boolean(pidAlive) && lock.pid !== askerPid;
  const isNode = alive && Boolean(looksLikeNode);
  const verdict = (state, reason) => ({
    state, reason, sameHost, alive, isNode, heartbeatAgeMs, heartbeatFresh,
  });

  if (decision.verdict === 'reentrant') {
    return verdict('stale', `PID ${lock.pid} is this process's own, so whoever wrote the lock is gone`);
  }
  if (decision.verdict === 'held') {
    if (decision.heldBy === 'unrecognised-process') {
      return verdict(
        'suspect',
        `PID ${lock.pid} is alive but does not look like a Quilltap process, and its heartbeat is still fresh`,
      );
    }
    if (decision.heldBy === 'process') {
      return sameHost
        ? verdict('active', `held by PID ${lock.pid} on this host`)
        : verdict(
          'active',
          `held by PID ${lock.pid}, which is alive on this machine (the lock was recorded under hostname ${lock.hostname})`,
        );
    }
    const ageStr = Math.round(heartbeatAgeMs / 1000) + 's';
    return verdict(
      'active',
      `held by ${lock.environment || 'unknown'} instance on ${lock.hostname} (heartbeat ${ageStr} ago)`,
    );
  }

  if (!sameHost) {
    return verdict('stale', `held by ${lock.hostname} but no recent heartbeat`);
  }
  if (alive) {
    return verdict(
      'stale',
      `PID ${lock.pid} is alive but does not look like a Quilltap process, and the lock has no recent heartbeat — the PID has been reused`,
    );
  }
  return verdict('stale', `PID ${lock.pid} is no longer running`);
}

/**
 * The predicate applied to this machine, now: probes the PID and reads the
 * clock, then defers to assessLockRecord(). The PID is probed whatever
 * hostname the lock records — except this process's own, where the probe
 * would only find us. The probe runs with this process's environment.
 */
function assessLock(lock, hostname = os.hostname()) {
  const askerPid = process.pid;
  const pidAlive = lock.pid !== askerPid && isPidAlive(lock.pid);
  const looksLikeNode = pidAlive ? core().pidLooksLikeNode(lock.pid, { env: process.env }) : false;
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
// anchor-probe, the memories verbs that call the server, the docs verbs that
// need it, sync, and db characters archive/rehydrate/export) need its port. The server records the
// port it listens on in the instance lock, so naming an instance (or a data
// dir) is enough to find it. An explicit --port always wins.
// ============================================================================

const DEFAULT_SERVER_PORT = 3000;

/**
 * Decide which port to call.
 *
 * @param {{ port?: number, resolved?: object|null }} opts
 *   `port` is the global --port (undefined when not given). `resolved` is the
 *   instance --instance/--data-dir named, as the dispatcher resolved it
 *   (`ctx.namedInstance()`), or null when neither flag was given.
 * @returns {{ port: number, source: 'flag'|'lock'|'default', note: string|null,
 *            hint: string }}
 *   `note` is a one-line message to print when the lock supplied the port;
 *   `hint` is the connection-failure advice.
 */
function resolveServerPort({ port, resolved } = {}) {
  const baseHint = 'Start Quilltap (`quilltap`, or the desktop app), or pass --port to match a non-default port.';
  if (port !== undefined && port !== null) {
    return { port, source: 'flag', note: null, hint: baseHint };
  }
  if (!resolved) {
    return { port: DEFAULT_SERVER_PORT, source: 'default', note: null, hint: baseHint };
  }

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
// to run. The record (buildLockRecord / addHistoryEntry), the writes
// (writeLockFile / createLockFileExclusive) and the claim mutex are the
// server's own, from the core; the session around them (acquireWriteLock /
// releaseWriteLock, the heartbeat, the exit handlers) is the CLI's. We reuse
// getLockStatus() above for the live/stale decision rather than re-deriving
// liveness.
//
// Hard rule: NO overrides. A live lock (state 'active' or 'suspect') is always
// refused. Only an absent or stale (dead-PID / no-heartbeat) lock is claimed —
// claiming a dead lock is exactly what the server does and is not an override.
//
// A stale lock is claimed under the claim mutex beside it, `quilltap.lock.claim`
// — the same file the server takes (claimMutexPathFor / replaceLockUnderClaimMutex
// in instance-lock-core.ts). A rename over the lock is not exclusive: two processes
// that read the same stale record would both rename their own record in and
// both believe they held it. Under the mutex the claimer reads the lock again
// and replaces it only if it is still the record it judged (#423).
// ============================================================================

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

/** Build a fresh lock content object for the current process. */
function buildLockContent() {
  const now = new Date().toISOString();
  return core().buildLockRecord({
    pid: process.pid,
    hostname: os.hostname(),
    environment: core().detectEnvironmentType(),
    processTitle: process.title,
    processArgv0: process.argv[0] || '',
    now,
  });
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
      core().writeLockFile(lockPath, lock);
    } catch { /* best effort */ }
  }, core().HEARTBEAT_INTERVAL_MS);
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
  // It also runs when an uncaught exception ends the process (Node prints the
  // stack and exits 1), so that case needs no handler of its own.
  process.once('exit', () => { releaseWriteLock(dataDir); });
  // A signal: release the lock, then die of the same signal (exit 130 / 143 to
  // the shell), as the process would have without us. `once` has already taken
  // this listener off, so the re-raised signal meets the default action.
  const dieOf = (signal) => () => {
    releaseWriteLock(dataDir);
    process.kill(process.pid, signal);
  };
  process.once('SIGINT', dieOf('SIGINT'));
  process.once('SIGTERM', dieOf('SIGTERM'));
}

/**
 * The refusal when another process holds the lock: a CliError LOCKED (exit
 * 5), still marked `.locked = true` for callers that ask.
 */
function lockedError(message) {
  const { CliError } = require('./cli/errors');
  const err = new CliError('LOCKED', message);
  err.locked = true;
  return err;
}

/**
 * Acquire the instance lock for a read-write CLI session. Throws a CliError
 * LOCKED (exit 5, `.locked = true`) when a live instance holds it, and a plain
 * Error (exit 1) when the lock file is corrupt.
 * On success the lock is held until releaseWriteLock() / process exit.
 */
function acquireWriteLock(dataDir) {
  const lockPath = path.join(dataDir, 'quilltap.lock');
  // Once another process has beaten us to the lock, whatever is there is
  // someone's: a refusal from then on is "in use", whatever its state.
  let lostRace = false;

  const { MAX_ACQUIRE_ATTEMPTS, HEARTBEAT_FRESH_MS } = core();
  for (let attempt = 1; attempt <= MAX_ACQUIRE_ATTEMPTS; attempt++) {
    const status = getLockStatus(dataDir);

    if (lostRace && (status.state === 'active' || status.state === 'suspect' || status.state === 'corrupt')) {
      throw lockedError(
        `Database is currently in use — ${status.reason || 'lock just claimed by another process'}.\n` +
        'Stop the running Quilltap instance before opening the database read-write.',
      );
    }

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
      throw lockedError(lines.join('\n'));
    }
    if (status.state === 'corrupt') {
      throw new Error(
        `Lock file at ${status.lockPath} is corrupt. Inspect it manually or clean it with ` +
        '`quilltap db --lock-clean`, then retry.',
      );
    }

    if (status.state === 'stale') {
      // Dead PID / no recent heartbeat — claim it, preserving history.
      const claim = claimStaleLock(lockPath, status.lock, status.reason);
      if (claim.outcome === 'claimed') {
        finishAcquire(dataDir, lockPath, claim.content);
        return;
      }
      // Another process is claiming it, or already has. Let a claim under way
      // finish, then decide again on what it wrote.
      lostRace = true;
      if (claim.outcome === 'busy' && !core().waitForClaimMutex(lockPath)) {
        throw lockedError(
          'Database is currently in use — another Quilltap process is taking over the instance lock right now.\n' +
          'Try again in a few seconds. (See `quilltap db --lock-status` for details.)',
        );
      }
      continue;
    }

    // Absent — exclusive create so we lose cleanly to any racing process.
    const content = core().addHistoryEntry(buildLockContent(), 'acquired', 'Read-write CLI session (quilltap db --write)');
    if (core().createLockFileExclusive(lockPath, content)) {
      finishAcquire(dataDir, lockPath, content);
      return;
    }

    // Someone created the lock between our check and our create. Re-decide.
    lostRace = true;
  }

  throw lockedError(
    'Database is currently in use — the instance lock kept changing hands while this command tried to take it.\n' +
    'Try again in a few seconds. (See `quilltap db --lock-status` for details.)',
  );
}

/**
 * Replace a stale lock with our process info, preserving prior history, under
 * the claim mutex.
 *
 * @returns {{ outcome: 'claimed'|'changed'|'busy', content: object }} the lock
 *   is ours only on `claimed`; `content` is the record written then.
 */
function claimStaleLock(lockPath, existing, reason) {
  let content = { ...buildLockContent(), history: (existing && existing.history) || [] };
  const { addHistoryEntry, replaceLockUnderClaimMutex } = core();
  content = addHistoryEntry(content, 'stale-detected', reason);
  content = addHistoryEntry(content, 'stale-claimed', `Claimed by PID ${process.pid} (quilltap db --write)`);
  // Still the record judged stale: same holder, same acquisition, and a
  // heartbeat that has not moved since (the server's test, field for field).
  const outcome = replaceLockUnderClaimMutex(lockPath, content, () => {
    const now = readLockRecord(lockPath);
    return now.state === 'ok' &&
      now.lock.pid === existing.pid &&
      now.lock.startedAt === existing.startedAt &&
      now.lock.lastHeartbeat === existing.lastHeartbeat;
  });
  return { outcome, content };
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
    const updated = core().addHistoryEntry(read.lock, 'released', `Released by PID ${process.pid} (quilltap db --write)`);
    try { core().writeLockFile(lockPath, updated); } catch { /* best effort */ }
    try { fs.unlinkSync(lockPath); } catch { /* best effort */ }
  } catch {
    /* never throw from release */
  } finally {
    if (ownedLock !== null && ownedLock.lockPath === lockPath) ownedLock = null;
  }
}

/** The claim mutex beside a lock: `quilltap.lock.claim`, the server's. */
function claimMutexPathFor(lockPath) {
  return core().claimMutexPathFor(lockPath);
}

/**
 * Remove the lock, exclusively, under the claim mutex the server takes: the
 * core's removeLockUnderClaimMutex. `db --lock-clean` and `--lock-override`
 * remove a lock this way.
 *
 * @param {object|null} finalRecord
 * @param {() => boolean} stillTheLockJudged
 * @returns {'removed'|'changed'|'busy'} an unlink that fails throws.
 */
function removeLockUnderClaimMutex(lockPath, finalRecord, stillTheLockJudged) {
  return core().removeLockUnderClaimMutex(lockPath, finalRecord, stillTheLockJudged);
}

/** Replace the lock file atomically via tmp + rename: the core's writeLockFile. */
function writeLockFileAtomic(lockPath, content) {
  return core().writeLockFile(lockPath, content);
}

module.exports = {
  /** The server's freshness window, from the core. */
  get HEARTBEAT_FRESH_MS() { return core().HEARTBEAT_FRESH_MS; },
  /** The server's settle window for a corrupt lock or an abandoned claim mutex, from the core. */
  get CORRUPT_LOCK_SETTLE_MS() { return core().CORRUPT_LOCK_SETTLE_MS; },
  isPidAlive,
  claimMutexPathFor,
  getLockStatus,
  assessLock,
  assessLockRecord,
  readLockRecord,
  removeLockUnderClaimMutex,
  acquireWriteLock,
  releaseWriteLock,
  writeLockFileAtomic,
  resolveServerPort,
};
