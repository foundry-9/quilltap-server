/**
 * Instance Lock Manager
 *
 * Prevents two Quilltap processes from opening the same SQLite database
 * simultaneously, which causes WAL corruption with SQLCipher.
 *
 * The lock file lives at <dataDir>/data/quilltap.lock and contains JSON
 * with the owning process's PID, hostname, environment type, and a
 * history log of all state changes (acquire, release, override, stale claims).
 *
 * Design decisions:
 * - Uses PID-in-file rather than OS-level flock() because network mounts and
 *   bind mounts do not reliably propagate POSIX file locks.
 * - Hostname is a human-readable label only. It is NOT proof of machine
 *   identity: macOS derives gethostname() dynamically when `scutil --get
 *   HostName` is unset, so one Mac reports "MacBook-Pro.local" and "Mac" at
 *   different times, flipping on Wi-Fi reconnect, sleep/wake, VPN and DHCP
 *   renewal. Ownership is decided by the snapshot taken when we wrote the
 *   lock (PID + startedAt), whatever hostname the record carries. Liveness of
 *   another record is decided by its PID where that can be checked — alive
 *   here and looking like Node/Quilltap — and otherwise by heartbeat
 *   freshness. See bug 126.
 * - A live writer never leaves a half-written file at the lock path: the first
 *   write links a finished temp file into place and every later write renames
 *   one over it. (Where the filesystem has no hard links the first write is an
 *   exclusive create instead, and counts only if the record is still ours
 *   when read back.) So a lock file that is not a lock record is what a crash
 *   or power loss left, and acquisition claims it rather than refusing every
 *   start-up from then on. A lock file that cannot be read at all is a
 *   different matter — it may be a live holder's — and is never claimed.
 *   `readLockFile` tells these apart from a missing file; only a missing file
 *   is "no lock".
 * - Taking over a lock that is already there (a stale record, a crash's
 *   corrupt leftover) is done under a short-lived claim mutex beside it,
 *   `quilltap.lock.claim`. A rename over the lock is not exclusive: two
 *   processes that read the same stale record would both rename their own
 *   record into place and both believe they held it until the first
 *   heartbeat. Under the mutex the claimer reads the lock again and replaces
 *   it only if it is still the record it judged. The CLI takes the same mutex
 *   (`packages/quilltap/lib/lock-helpers.js`). Across machines sharing a
 *   synced folder no local file is exclusive; that case stays with the
 *   heartbeat (#423).
 * - The liveness decision is the pure function `decideLockClaim`. The CLI
 *   (`packages/quilltap/lib/lock-helpers.js`) cannot import this module and
 *   keeps its own copy of the rule; both are run against one table of cases,
 *   `__tests__/unit/lib/database/instance-lock-verdicts.fixture.json`. Change
 *   the rule here and that table, and the CLI, must follow.
 * - All operations are synchronous because better-sqlite3's Database
 *   constructor is synchronous.
 * - Module state uses globalThis for Next.js HMR safety.
 *
 * @module lib/database/backends/sqlite/instance-lock
 */

import { execFileSync } from 'child_process';
import { childProcessEnv } from '@/lib/process/child-env';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import { logger } from '@/lib/logger';

const moduleLogger = logger.child({ module: 'database:instance-lock' });

// ============================================================================
// Types
// ============================================================================

export type EnvironmentType = 'local' | 'electron' | 'docker';

export type LockEvent =
  | 'acquired'
  | 'released'
  | 'stale-detected'
  | 'stale-claimed'
  | 'override'
  | 'override-rejected';

export interface LockHistoryEntry {
  event: LockEvent;
  pid: number;
  hostname: string;
  timestamp: string;
  detail?: string;
}

export interface LockFileContent {
  pid: number;
  hostname: string;
  startedAt: string;
  lastHeartbeat: string;
  environment: EnvironmentType;
  processTitle: string;
  processArgv0: string;
  /**
   * HTTP port the server is listening on (from `PORT`, default 3000). Lets CLI
   * tools that talk to the running server find it from an instance name.
   * Absent in locks written by older versions and by the CLI's own claims.
   */
  port?: number;
  history: LockHistoryEntry[];
}

/**
 * What is at the lock path. Four different states, and only `absent` means
 * there is no lock:
 * - `absent`: no file.
 * - `ok`: a lock record.
 * - `corrupt`: a file we could read that is not a lock record (empty, partial
 *   or foreign content). No live writer leaves one (see the module header),
 *   so this is what a crash or power loss leaves behind. `raw` is what was
 *   read, so a claim can tell whether the file is still the same one.
 * - `unreadable`: a file is there but reading it failed (EACCES, EIO, ...).
 *   It may be a live holder's lock; we cannot tell.
 */
export type LockFileRead =
  | { status: 'absent' }
  | { status: 'ok'; content: LockFileContent }
  | { status: 'corrupt'; reason: string; raw: string }
  | { status: 'unreadable'; reason: string };

// ============================================================================
// Custom Error
// ============================================================================

/**
 * Why acquisition refused:
 * - `held`: a lock record names a live holder, and `lockInfo` is that record.
 * - `unreadable`: a file is at the lock path but could not be read.
 * - `incomplete`: the lock is changing hands right now. Either the file there
 *   is not a lock record yet and was written moments ago, so its writer may
 *   still be filling it in, or another process holds the claim mutex and is
 *   taking over a stale lock. Trying again in a few seconds settles both.
 *
 * Only `held` has a holder to name. For the other two `lockInfo` carries
 * placeholders, and the error's message is the whole account.
 */
export type InstanceLockErrorKind = 'held' | 'unreadable' | 'incomplete';

export class InstanceLockError extends Error {
  constructor(
    message: string,
    public readonly lockInfo: LockFileContent,
    public readonly lockPath: string,
    public readonly kind: InstanceLockErrorKind = 'held'
  ) {
    super(message);
    this.name = 'InstanceLockError';
  }
}

// ============================================================================
// HMR-Safe Global State
// ============================================================================

declare global {
  var __quilltapInstanceLockPath: string | undefined;
  var __quilltapInstanceHeartbeatInterval: ReturnType<typeof setInterval> | undefined;
  var __quilltapInstanceLockOwner: LockOwnership | undefined;
  var __quilltapInstanceLockShutdownHandler: (() => void) | undefined;
  /** Heartbeat ticks in a row that failed to write the lock file. */
  var __quilltapInstanceHeartbeatFailures: number | undefined;
}

function getActiveLockPath(): string | null {
  return globalThis.__quilltapInstanceLockPath ?? null;
}

function setActiveLockPath(p: string | null): void {
  globalThis.__quilltapInstanceLockPath = p ?? undefined;
}

/**
 * Identity of the lock record this process wrote, captured at write time.
 *
 * The heartbeat compares the lock file against this snapshot rather than
 * against freshly-read process/OS values, so an OS-level hostname change
 * cannot make a process mistake its own lock for someone else's.
 */
export interface LockOwnership {
  pid: number;
  hostname: string;
  startedAt: string;
}

function getLockOwner(): LockOwnership | null {
  return globalThis.__quilltapInstanceLockOwner ?? null;
}

/**
 * The PID and acquisition timestamp of the lock record this process wrote, or
 * `null` until it holds a lock (and again once it releases it, or after an HMR
 * boundary left it holding a lock without the snapshot).
 *
 * The same pair the heartbeat uses to recognise its own record, served by
 * `GET /api/v1/system/status` so a client that has read the lock file can tell
 * whether the server on a port is the one holding it. The hostname is left
 * out on purpose: it is a label, not identity (see the module header).
 */
export function getInstanceLockOwnership(): { pid: number; startedAt: string } | null {
  const owner = getLockOwner();
  return owner ? { pid: owner.pid, startedAt: owner.startedAt } : null;
}

/** Record that `content` is the lock record we just wrote. */
function rememberLockOwner(content: LockFileContent): void {
  globalThis.__quilltapInstanceLockOwner = {
    pid: content.pid,
    hostname: content.hostname,
    startedAt: content.startedAt,
  };
}

function forgetLockOwner(): void {
  globalThis.__quilltapInstanceLockOwner = undefined;
}

/**
 * Is the on-disk lock still the record this process wrote?
 *
 * Compares PID and the acquisition timestamp, both of which any process
 * taking the lock overwrites with its own values. Deliberately does NOT
 * compare hostname: `os.hostname()` is not stable over a process's lifetime
 * (see the module header), and a hostname change is not evidence of takeover.
 */
function isStillOurLock(content: LockFileContent): boolean {
  if (!getLockOwner()) {
    // No snapshot (lock adopted across an HMR boundary) — PID is all we have.
    return content.pid === process.pid;
  }
  return isRecordWeWrote(content);
}

/**
 * Is `content` exactly the record this process last wrote — same PID and same
 * acquisition timestamp? The strict half of {@link isStillOurLock}, with no
 * PID-only fallback: acquisition uses this one, because a fresh process that
 * finds its own PID number under another hostname may be looking at a
 * different PID namespace (two containers on one volume), not at itself.
 */
function isRecordWeWrote(content: LockFileContent): boolean {
  const owner = getLockOwner();
  return owner !== null && content.pid === owner.pid && content.startedAt === owner.startedAt;
}

/**
 * Register the callback that closes database connections and exits when the
 * lock is lost. Start-up (`lib/startup/startup-teardown.ts`) and then the
 * SQLite backend register the process lifecycle's `tearDownAndExit`
 * (`lib/process-lifecycle.ts`), which owns the shutdown order: the databases
 * close in their one order, then the lock is released. It registers inward
 * rather than being required outward — a dynamic `require('./client')` here
 * did not survive bundling into the standalone server, which left the
 * database un-checkpointed on exit.
 */
export function registerInstanceLockShutdownHandler(handler: () => void): void {
  globalThis.__quilltapInstanceLockShutdownHandler = handler;
}

// ============================================================================
// Lock Heartbeat
// ============================================================================

const HEARTBEAT_INTERVAL_MS = 60_000; // 60 seconds

/**
 * How long a lock's heartbeat may go unrefreshed before the holder is
 * presumed dead. Generous relative to HEARTBEAT_INTERVAL_MS so a process
 * merely paused (laptop asleep, long synchronous migration) is not evicted.
 *
 * The CLI keeps the same number (`HEARTBEAT_FRESH_MS` in
 * `packages/quilltap/lib/lock-helpers.js`); the shared verdict table pins both.
 */
export const HEARTBEAT_FRESH_MS = 5 * 60 * 1000; // 5 minutes

/**
 * Failed heartbeat writes in a row before the warning becomes an error. A
 * heartbeat that stops reaching the file lets the lock age towards
 * HEARTBEAT_FRESH_MS, after which a process recording another hostname may
 * claim it while we are still writing; three minutes in, two remain.
 */
const HEARTBEAT_FAILURES_BEFORE_ERROR = 3;

/**
 * Record one failed heartbeat write and say so: a warning at once, an error
 * once the failures have run long enough to put the lock at risk.
 */
function reportHeartbeatWriteFailure(lockPath: string, error: unknown): void {
  const failures = (globalThis.__quilltapInstanceHeartbeatFailures ?? 0) + 1;
  globalThis.__quilltapInstanceHeartbeatFailures = failures;
  const details = {
    lockPath,
    consecutiveFailures: failures,
    heartbeatIntervalMs: HEARTBEAT_INTERVAL_MS,
    heartbeatFreshMs: HEARTBEAT_FRESH_MS,
    error: error instanceof Error ? error.message : String(error),
  };
  if (failures >= HEARTBEAT_FAILURES_BEFORE_ERROR) {
    moduleLogger.error(
      'Instance lock heartbeat keeps failing to update the lock file — once the lock has gone unrefreshed for the freshness window, another Quilltap process recording a different hostname may take this database while this one is still using it',
      details
    );
  } else {
    moduleLogger.warn(
      'Instance lock heartbeat could not update the lock file — keeping the lock and retrying at the next heartbeat',
      details
    );
  }
}

/** Clear the failed-write count after a heartbeat lands, saying so if it had been failing. */
function noteHeartbeatWriteSucceeded(lockPath: string): void {
  const failures = globalThis.__quilltapInstanceHeartbeatFailures ?? 0;
  if (failures > 0) {
    moduleLogger.info('Instance lock heartbeat is updating the lock file again', {
      lockPath,
      failedBeforeRecovery: failures,
    });
  }
  globalThis.__quilltapInstanceHeartbeatFailures = 0;
}

/**
 * Close databases and exit after losing the lock.
 *
 * Delegates to the handler registered with us — the process lifecycle's
 * tear-down-and-exit, which closes the databases (or start-up's migration
 * connection) and exits. Only when there is none, or it throws, do we exit
 * here, rather than keep writing to a database another process owns.
 */
function shutdownAfterLockLoss(): void {
  // Short delay so the log entry above reaches disk before we exit.
  setTimeout(() => {
    const handler = globalThis.__quilltapInstanceLockShutdownHandler;
    if (handler) {
      try {
        moduleLogger.debug('Handing the lock-loss exit to the registered shutdown handler');
        handler();
        return;
      } catch (closeErr) {
        moduleLogger.error('Error closing database during lock-loss shutdown', {
          error: closeErr instanceof Error ? closeErr.message : String(closeErr),
        });
      }
    } else {
      moduleLogger.error(
        'No shutdown handler registered — exiting without closing the database cleanly',
      );
    }
    process.exit(1);
  }, 500);
}

/**
 * Start a periodic heartbeat that updates the lock file's lastHeartbeat timestamp.
 * Uses .unref() so the interval does not prevent process exit.
 * HMR-safe: stops any existing heartbeat before starting a new one.
 */
export function startLockHeartbeat(lockPath: string): void {
  // Forked job-runner children share the parent's lock; they must not run
  // their own heartbeat or compete with the parent for ownership.
  if (process.env.QUILLTAP_JOB_CHILD === '1') return;

  // Stop any existing heartbeat first (HMR safety)
  stopLockHeartbeat();

  const interval = setInterval(() => {
    try {
      const read = readLockFile(lockPath);
      if (read.status === 'absent') {
        moduleLogger.error('Instance lock file disappeared — another process may claim the database. Shutting down.', {
          lockPath,
        });
        stopLockHeartbeat();
        shutdownAfterLockLoss();
        return;
      }

      // A tick that cannot read the file, or reads something that is not a
      // lock record, has learned nothing about who holds the lock. Only a
      // missing file or another process's record means we have lost it, so
      // keep the lock and look again at the next tick.
      if (read.status === 'unreadable') {
        moduleLogger.warn('Instance lock file could not be read on this heartbeat — keeping the lock and retrying at the next one', {
          lockPath,
          reason: read.reason,
        });
        return;
      }
      if (read.status === 'corrupt') {
        moduleLogger.warn('Instance lock file is corrupt on this heartbeat — keeping the lock and retrying at the next one', {
          lockPath,
          reason: read.reason,
        });
        return;
      }
      const content = read.content;

      // Verify the lock is still the record we wrote. Hostname is logged for
      // diagnostics but is NOT part of the test — see the module header.
      if (!isStillOurLock(content)) {
        moduleLogger.error('Instance lock lost — another process has taken over the database. Shutting down.', {
          lockPath,
          lockPid: content.pid,
          lockHostname: content.hostname,
          lockStartedAt: content.startedAt,
          lockEnvironment: content.environment,
          ourPid: process.pid,
          ourHostname: os.hostname(),
          ourStartedAt: getLockOwner()?.startedAt,
        });
        stopLockHeartbeat();

        // Close the database and exit to prevent corruption.
        shutdownAfterLockLoss();
        return;
      }

      // Update the heartbeat timestamp. Also refresh the recorded hostname so
      // the file keeps a useful label even when the OS name has since changed.
      content.lastHeartbeat = new Date().toISOString();
      content.hostname = os.hostname();
      writeLockFile(lockPath, content);
      rememberLockOwner(content);
      noteHeartbeatWriteSucceeded(lockPath);

      moduleLogger.debug('Lock heartbeat updated', { lockPath, lastHeartbeat: content.lastHeartbeat });
    } catch (error) {
      // Permissions, a full disk, a rename refused by a network or synced
      // volume. The heartbeat is how every other process tells this one is
      // alive, so a failure here is never quiet.
      reportHeartbeatWriteFailure(lockPath, error);
    }
  }, HEARTBEAT_INTERVAL_MS);

  // Don't prevent process exit (same pattern as checkpoint interval in protection.ts)
  interval.unref();

  globalThis.__quilltapInstanceHeartbeatFailures = 0;
  globalThis.__quilltapInstanceHeartbeatInterval = interval;
  moduleLogger.debug('Lock heartbeat started', { lockPath, intervalMs: HEARTBEAT_INTERVAL_MS });
}

/**
 * Stop the periodic lock heartbeat.
 */
export function stopLockHeartbeat(): void {
  if (globalThis.__quilltapInstanceHeartbeatInterval) {
    clearInterval(globalThis.__quilltapInstanceHeartbeatInterval);
    globalThis.__quilltapInstanceHeartbeatInterval = undefined;
    moduleLogger.debug('Lock heartbeat stopped');
  }
}

// ============================================================================
// Environment Detection
// ============================================================================

/**
 * Detect the current runtime environment type for lock metadata.
 */
export function detectEnvironmentType(): EnvironmentType {
  // Electron detection
  if (process.versions && (process.versions as Record<string, string>).electron) {
    return 'electron';
  }
  if (process.env.ELECTRON_DEV) {
    return 'electron';
  }

  // Docker detection
  if (process.env.DOCKER_CONTAINER === 'true') {
    return 'docker';
  }
  try {
    if (fs.existsSync('/.dockerenv')) {
      return 'docker';
    }
  } catch {
    // Not Docker
  }

  return 'local';
}

// ============================================================================
// Lock File I/O
// ============================================================================

const MAX_HISTORY_ENTRIES = 50;

/**
 * The HTTP port this process listens on, mirroring `server.ts`
 * (`Number(process.env.PORT ?? 3000)`). Undefined when `PORT` is set to
 * something that is not a valid port, rather than recording a wrong one.
 */
function resolveListeningPort(): number | undefined {
  const raw = process.env.PORT;
  if (raw === undefined || raw === '') return 3000;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : undefined;
}

/**
 * Record this process's port on a lock being taken over, dropping any port the
 * previous holder left behind.
 */
function applyListeningPort(content: LockFileContent): void {
  const port = resolveListeningPort();
  if (port !== undefined) {
    content.port = port;
  } else {
    delete content.port;
  }
  moduleLogger.debug('Recorded listening port on instance lock', { port });
}

/**
 * Build a fresh lock content object for the current process.
 */
function buildLockContent(): LockFileContent {
  const now = new Date().toISOString();
  const port = resolveListeningPort();
  moduleLogger.debug('Building instance lock content', { pid: process.pid, port });
  return {
    pid: process.pid,
    hostname: os.hostname(),
    startedAt: now,
    lastHeartbeat: now,
    environment: detectEnvironmentType(),
    processTitle: process.title,
    processArgv0: process.argv[0] || '',
    ...(port !== undefined ? { port } : {}),
    history: [],
  };
}

/**
 * Append a history entry to lock content, trimming to MAX_HISTORY_ENTRIES.
 */
function addHistoryEntry(
  content: LockFileContent,
  event: LockEvent,
  detail?: string
): LockFileContent {
  const entry: LockHistoryEntry = {
    event,
    pid: process.pid,
    hostname: os.hostname(),
    timestamp: new Date().toISOString(),
    ...(detail ? { detail } : {}),
  };

  const history = [...content.history, entry];
  if (history.length > MAX_HISTORY_ENTRIES) {
    history.splice(0, history.length - MAX_HISTORY_ENTRIES);
  }

  return { ...content, history };
}

/**
 * Read the lock file and say which of four things is there (see
 * {@link LockFileRead}). Never throws.
 */
export function readLockFile(lockPath: string): LockFileRead {
  let raw: string;
  try {
    raw = fs.readFileSync(lockPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { status: 'absent' };
    }
    const reason = error instanceof Error ? error.message : String(error);
    moduleLogger.debug('Lock file exists but could not be read', { lockPath, reason });
    return { status: 'unreadable', reason };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const reason = raw.length === 0
      ? 'the file is empty'
      : `not valid JSON (${error instanceof Error ? error.message : String(error)})`;
    moduleLogger.debug('Lock file is not valid JSON', { lockPath, reason, bytes: raw.length });
    return { status: 'corrupt', reason, raw };
  }

  // Basic shape validation
  const record = parsed as Partial<LockFileContent> | null;
  if (
    record === null ||
    typeof record !== 'object' ||
    typeof record.pid !== 'number' ||
    typeof record.hostname !== 'string' ||
    !Array.isArray(record.history)
  ) {
    moduleLogger.debug('Lock file is JSON but not a lock record', { lockPath });
    return { status: 'corrupt', reason: 'valid JSON, but not a lock record', raw };
  }

  return { status: 'ok', content: record as LockFileContent };
}

/**
 * A temp name beside the lock that no other writer will pick. Two processes
 * sharing one temp name could rename each other's half-written file into
 * place, and a file at the lock path must always be a complete record.
 */
function tempPathFor(lockPath: string): string {
  return `${lockPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
}

/**
 * Replace the lock file atomically via tmp + rename.
 */
function writeLockFile(lockPath: string, content: LockFileContent): void {
  const tmpPath = tempPathFor(lockPath);
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(content, null, 2) + '\n', 'utf8');
    fs.renameSync(tmpPath, lockPath);
  } catch (error) {
    // Clean up tmp file on failure
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup failure
    }
    throw error;
  }
}

/** Write `data` to an open descriptor and push it to disk where the filesystem can. */
function writeAndSync(fd: number, data: string): void {
  fs.writeSync(fd, data, 0, 'utf8');
  try {
    fs.fsyncSync(fd);
  } catch (error) {
    // Not every filesystem can; nothing depends on it.
    moduleLogger.debug('Could not fsync the instance lock record', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Publish `data` at `targetPath` whole, failing if something is already
 * there: the bytes go to a temp file first, which is then hard-linked into
 * place. `link()` fails with EEXIST when the name is taken — the same
 * exclusion an `O_EXCL` open gives — but the name appears with everything
 * behind it.
 *
 * @returns `created`, `exists`, or `no-hard-links` when the filesystem cannot
 *   link (exFAT, some network mounts) and the caller must fall back to an
 *   exclusive create.
 */
function linkFileIntoPlace(targetPath: string, data: string): 'created' | 'exists' | 'no-hard-links' {
  const tmpPath = tempPathFor(targetPath);
  try {
    const fd = fs.openSync(tmpPath, 'wx');
    try {
      writeAndSync(fd, data);
    } finally {
      fs.closeSync(fd);
    }

    try {
      fs.linkSync(tmpPath, targetPath);
      return 'created';
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') return 'exists';
      // Any other failure, having just written a file in this directory, means
      // the filesystem has no hard links.
      moduleLogger.debug('Could not hard-link a file into place — the caller falls back to an exclusive create', {
        targetPath,
        code,
        error: error instanceof Error ? error.message : String(error),
      });
      return 'no-hard-links';
    }
  } finally {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup failure
    }
  }
}

/**
 * Create the lock file, failing if one exists, so that it is never visible
 * half-written.
 *
 * The record is linked into place whole ({@link linkFileIntoPlace}). An
 * `O_EXCL` open followed by a write is not: a crash between the two leaves an
 * empty file, which is how start-up used to wedge for good.
 *
 * @returns true if this process created the lock; false if a lock is there.
 */
function createLockFileExclusive(lockPath: string, content: LockFileContent): boolean {
  const data = JSON.stringify(content, null, 2) + '\n';
  const linked = linkFileIntoPlace(lockPath, data);
  if (linked === 'created') {
    moduleLogger.debug('Instance lock file linked into place', { lockPath });
    return true;
  }
  if (linked === 'exists') {
    moduleLogger.debug('Instance lock file already exists — not created', { lockPath });
    return false;
  }
  return createLockFileWithoutHardLinks(lockPath, content, data);
}

/**
 * Exclusive create for a filesystem without hard links. Still exclusive, but
 * the file exists empty for an instant before the record lands in it, and a
 * process reading it in that instant takes it for crash debris and claims it.
 * So the create only counts if our record is what is there afterwards.
 */
function createLockFileWithoutHardLinks(
  lockPath: string,
  content: LockFileContent,
  data: string
): boolean {
  let fd: number;
  try {
    fd = fs.openSync(
      lockPath,
      fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      moduleLogger.debug('Instance lock file already exists — not created', { lockPath });
      return false;
    }
    throw error;
  }
  try {
    writeAndSync(fd, data);
  } finally {
    fs.closeSync(fd);
  }

  const read = readLockFile(lockPath);
  const ours =
    read.status === 'ok' &&
    read.content.pid === content.pid &&
    read.content.startedAt === content.startedAt;
  moduleLogger.debug('Instance lock file created without hard links', { lockPath, ours });
  return ours;
}

// ============================================================================
// PID Verification
// ============================================================================

/**
 * Check whether a PID is alive. Uses signal 0 (existence check).
 * Returns true if the process exists, false if dead.
 * Returns true on EPERM (process exists but we lack permission).
 */
export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EPERM') {
      return true; // Process exists, we just can't signal it
    }
    return false; // ESRCH — no such process
  }
}

/**
 * Command names a Quilltap server runs under: Node, Electron, the Quilltap
 * app, or the name Next.js gives its server process. The CLI's
 * `verifyPidIsNode` (`packages/quilltap/lib/lock-helpers.js`) uses the same.
 */
const QUILLTAP_PROCESS_PATTERN = /node|electron|quilltap|next-server/i;

/** Longest a process-identity probe may run before it counts as "cannot tell". */
const PROCESS_PROBE_TIMEOUT_MS = 2_000;

/**
 * The command name of the process at `pid`, or null where this platform has
 * no way to ask. Throws when the probe itself fails.
 */
function readProcessCommand(pid: number): string | null {
  const options = {
    encoding: 'utf8' as const,
    timeout: PROCESS_PROBE_TIMEOUT_MS,
    stdio: ['ignore', 'pipe', 'pipe'] as ['ignore', 'pipe', 'pipe'],
  };
  switch (process.platform) {
    case 'linux':
      return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0')[0] ?? '';
    case 'darwin':
      return execFileSync('ps', ['-p', String(pid), '-o', 'comm='], { ...options, env: childProcessEnv() }).trim();
    case 'win32':
      return execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/NH'], { ...options, env: childProcessEnv() }).trim();
    default:
      return null;
  }
}

/**
 * Does the live process at `pid` look like Node/Quilltap? Best effort, and
 * conservative: whenever it cannot tell, it answers true, so a failed probe
 * can only keep a lock held, never hand a live holder's lock to someone else.
 * A PID that is not a positive integer names no process a lock holder could
 * be, and answers false.
 *
 * This is the server's copy of the CLI's `verifyPidIsNode`; the shared
 * verdict table feeds both rules the answer as `looksLikeNode`.
 */
export function pidLooksLikeNode(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    moduleLogger.debug('Instance lock PID is not a process ID — it cannot be a Quilltap process', { pid });
    return false;
  }

  let command: string | null;
  try {
    command = readProcessCommand(pid);
  } catch (error) {
    moduleLogger.debug('Could not identify the process the instance lock names — assuming it may be Quilltap', {
      pid,
      platform: process.platform,
      error: error instanceof Error ? error.message : String(error),
    });
    return true;
  }
  if (command === null) {
    moduleLogger.debug('No process-identity probe on this platform — assuming the lock\'s PID may be Quilltap', {
      pid,
      platform: process.platform,
    });
    return true;
  }

  const looksLikeNode = QUILLTAP_PROCESS_PATTERN.test(command);
  moduleLogger.debug('Identified the process the instance lock names', { pid, command, looksLikeNode });
  return looksLikeNode;
}

// ============================================================================
// Lock Acquisition & Release
// ============================================================================

/**
 * How long a lock file that is not a lock record must have sat untouched
 * before it is taken for a crash's leftover. A current build publishes its
 * record whole (temp file plus hard link), but two writers do not: the
 * exclusive-create fallback on a filesystem without hard links, and any older
 * build of the CLI. Both leave the file empty for an instant, and a server
 * starting in that instant would claim a lock its writer is about to fill in.
 * Nothing restarts within this long of losing power. Start-up waits a little
 * longer than this on such a file before it reports one
 * (`INCOMPLETE_LOCK_WAIT_MS`, `lib/startup/instance-lock-conflict.ts`).
 *
 * The claim mutex uses the same window as its crash rule: one that has sat
 * this long was left by a claimer that died holding it.
 */
export const CORRUPT_LOCK_SETTLE_MS = 5_000;

/** When the file at `filePath` was last written, or null when it cannot be asked. */
function fileMtimeMs(filePath: string): number | null {
  try {
    return fs.statSync(filePath).mtimeMs;
  } catch {
    // Gone, or not ours to stat.
    return null;
  }
}

// ============================================================================
// The claim mutex
// ============================================================================

/**
 * How long acquisition waits for another process's claim to finish before it
 * says the lock is changing hands. A claim holds the mutex for one read and
 * one rename.
 */
const CLAIM_MUTEX_WAIT_MS = 500;
const CLAIM_MUTEX_POLL_MS = 20;

/**
 * The claim mutex beside a lock: `quilltap.lock.claim`. The CLI
 * (`packages/quilltap/lib/lock-helpers.js`) derives the same name.
 */
export function claimMutexPathFor(lockPath: string): string {
  return `${lockPath}.claim`;
}

/** Block this thread for `ms`. Acquisition is synchronous end to end. */
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Create `filePath` holding `data`, failing if something is there: linked
 * into place whole, or an exclusive create where the filesystem has no hard
 * links. Both are exclusive.
 *
 * @returns true if this call created the file; false if one was there.
 */
function createFileExclusive(filePath: string, data: string): boolean {
  const linked = linkFileIntoPlace(filePath, data);
  if (linked !== 'no-hard-links') return linked === 'created';

  let fd: number;
  try {
    fd = fs.openSync(filePath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
  try {
    writeAndSync(fd, data);
  } finally {
    fs.closeSync(fd);
  }
  return true;
}

/** What the claim mutex holds: who took it, and a token only its taker knows. */
function claimMutexContent(token: string): string {
  return JSON.stringify({
    pid: process.pid,
    hostname: os.hostname(),
    token,
    createdAt: new Date().toISOString(),
  }) + '\n';
}

/** Is the claim mutex on disk the one this call created? */
function claimMutexIsOurs(mutexPath: string, content: string): boolean {
  try {
    return fs.readFileSync(mutexPath, 'utf8') === content;
  } catch {
    return false;
  }
}

/**
 * Remove a claim mutex its taker died holding: one that has sat untouched for
 * {@link CORRUPT_LOCK_SETTLE_MS}. A live claim lasts milliseconds.
 *
 * The mutex is moved aside rather than unlinked, and looked at again once it
 * is ours alone: two processes breaking the same abandoned mutex would
 * otherwise have the second remove the first one's fresh mutex. One caught
 * that way is put back.
 *
 * @returns true when no mutex is in the way any more; false when a live one is.
 */
function breakAbandonedClaimMutex(mutexPath: string): boolean {
  const mtimeMs = fileMtimeMs(mutexPath);
  if (mtimeMs === null) return !fs.existsSync(mutexPath);
  if (Date.now() - mtimeMs < CORRUPT_LOCK_SETTLE_MS) return false;

  let abandoned: string;
  try {
    abandoned = fs.readFileSync(mutexPath, 'utf8');
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
  }

  const asidePath = `${mutexPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.abandoned`;
  try {
    fs.renameSync(mutexPath, asidePath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    moduleLogger.debug('Could not move an abandoned claim mutex aside', { mutexPath, code });
    return code === 'ENOENT';
  }

  let moved: string | null = null;
  try {
    moved = fs.readFileSync(asidePath, 'utf8');
  } catch {
    // Read below as "not the one we judged".
  }

  if (moved !== abandoned) {
    // Another process broke the abandoned mutex and took a fresh one in the
    // moment between our read and our rename. Give it back.
    moduleLogger.debug('Moved a live claim mutex aside while breaking an abandoned one — putting it back', {
      mutexPath,
    });
    try {
      if (moved !== null) createFileExclusive(mutexPath, moved);
    } catch (error) {
      moduleLogger.warn('Could not put a live claim mutex back', {
        mutexPath,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  } else {
    moduleLogger.warn('Removed an instance-lock claim mutex left behind by a process that stopped mid-claim', {
      mutexPath,
      ageMs: Math.round(Date.now() - mtimeMs),
    });
  }

  try {
    fs.unlinkSync(asidePath);
  } catch {
    // Ignore cleanup failure
  }
  return moved === abandoned;
}

/**
 * How an attempt to take over the lock at the lock path ended:
 * - `claimed`: the lock is this process's.
 * - `changed`: the lock was no longer the one judged; read it and decide again.
 * - `busy`: another process holds the claim mutex.
 */
type ClaimAttempt = 'claimed' | 'changed' | 'busy';

/**
 * Replace the lock with `content`, exclusively: take the claim mutex, check
 * under it that the lock is still the one the caller judged, rename the new
 * record in, let the mutex go. Of two processes that judged the same stale
 * lock, the second to take the mutex finds the first one's record there and
 * gets `changed`.
 */
function replaceLockUnderClaimMutex(
  lockPath: string,
  content: LockFileContent,
  stillTheLockJudged: () => boolean
): ClaimAttempt {
  const mutexPath = claimMutexPathFor(lockPath);
  const mutexContent = claimMutexContent(crypto.randomBytes(8).toString('hex'));

  if (!createFileExclusive(mutexPath, mutexContent)) {
    if (!breakAbandonedClaimMutex(mutexPath) || !createFileExclusive(mutexPath, mutexContent)) {
      moduleLogger.debug('Instance lock claim mutex is held by another process', { lockPath, mutexPath });
      return 'busy';
    }
  }
  moduleLogger.debug('Instance lock claim mutex taken', { lockPath, mutexPath });

  try {
    if (!stillTheLockJudged()) {
      moduleLogger.debug('Instance lock changed before it could be claimed — deciding again', { lockPath });
      return 'changed';
    }
    // Last look before the write: a process that took this mutex for
    // abandoned (we were stalled past the settle window) owns the claim now.
    if (!claimMutexIsOurs(mutexPath, mutexContent)) {
      moduleLogger.warn('Instance lock claim mutex was taken from this process mid-claim — not claiming', {
        lockPath,
        mutexPath,
      });
      return 'busy';
    }
    writeLockFile(lockPath, content);
    return 'claimed';
  } finally {
    try {
      if (claimMutexIsOurs(mutexPath, mutexContent)) fs.unlinkSync(mutexPath);
    } catch (error) {
      // Left behind, it is removed by the next claimer once it has settled.
      moduleLogger.debug('Could not remove the instance lock claim mutex', {
        mutexPath,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

/**
 * Wait for another process's claim to finish. Counted in polls rather than by
 * the clock, so a stopped clock cannot hold it here.
 *
 * @returns true once the claim mutex is gone; false if it outlasted the wait.
 */
function waitForClaimMutex(lockPath: string): boolean {
  const mutexPath = claimMutexPathFor(lockPath);
  for (let poll = 0; poll < CLAIM_MUTEX_WAIT_MS / CLAIM_MUTEX_POLL_MS; poll++) {
    if (!fs.existsSync(mutexPath)) return true;
    sleepSync(CLAIM_MUTEX_POLL_MS);
  }
  return !fs.existsSync(mutexPath);
}

/**
 * Claim a stale lock: log the reason, preserve history, replace it with
 * current process info under the claim mutex, and start the heartbeat.
 *
 * @returns `claimed`, or why not — the lock is this process's only on `claimed`.
 */
function claimStaleLock(lockPath: string, existing: LockFileContent, reason: string): ClaimAttempt {
  moduleLogger.warn('Stale instance lock detected, claiming', {
    lockPath,
    stalePid: existing.pid,
    staleHostname: existing.hostname,
    staleEnvironment: existing.environment,
    staleStartedAt: existing.startedAt,
    reason,
  });

  let content = { ...existing };
  content = addHistoryEntry(content, 'stale-detected', reason);

  content.pid = process.pid;
  content.hostname = os.hostname();
  content.startedAt = new Date().toISOString();
  content.lastHeartbeat = new Date().toISOString();
  content.environment = detectEnvironmentType();
  content.processTitle = process.title;
  content.processArgv0 = process.argv[0] || '';
  applyListeningPort(content);
  content = addHistoryEntry(content, 'stale-claimed', `Claimed by PID ${process.pid}`);

  // Still the record judged stale: same holder, same acquisition, and a
  // heartbeat that has not moved since.
  const attempt = replaceLockUnderClaimMutex(lockPath, content, () => {
    const now = readLockFile(lockPath);
    return now.status === 'ok' &&
      now.content.pid === existing.pid &&
      now.content.startedAt === existing.startedAt &&
      now.content.lastHeartbeat === existing.lastHeartbeat;
  });
  if (attempt !== 'claimed') {
    moduleLogger.info('Stale instance lock was not claimed', { lockPath, attempt });
    return attempt;
  }

  rememberLockOwner(content);
  setActiveLockPath(lockPath);

  moduleLogger.info('Instance lock acquired after stale claim', {
    lockPath,
    pid: process.pid,
  });
  startLockHeartbeat(lockPath);
  return 'claimed';
}

/**
 * Claim a lock file that is not a lock record. No live writer leaves one (see
 * the module header), so it is what a crash or power loss left behind — and
 * left alone it would refuse every start-up from then on. There is no history
 * to preserve; the new record says what it replaced.
 *
 * @param raw what the file held when it was judged corrupt
 * @param mtimeMs when it was last written, as judged
 * @returns `claimed`, or why not — the lock is this process's only on `claimed`.
 */
function claimCorruptLock(lockPath: string, reason: string, raw: string, mtimeMs: number | null): ClaimAttempt {
  moduleLogger.warn('Instance lock file is corrupt — treating it as left by a crash and claiming it', {
    lockPath,
    reason,
  });

  let content = buildLockContent();
  content = addHistoryEntry(content, 'stale-detected', `Lock file was corrupt: ${reason}`);
  content = addHistoryEntry(content, 'stale-claimed', `Claimed by PID ${process.pid}`);

  // Still the leftover judged: the same bytes, not written since.
  const attempt = replaceLockUnderClaimMutex(lockPath, content, () => {
    const now = readLockFile(lockPath);
    return now.status === 'corrupt' && now.raw === raw && fileMtimeMs(lockPath) === mtimeMs;
  });
  if (attempt !== 'claimed') {
    moduleLogger.info('Corrupt instance lock file was not claimed', { lockPath, attempt });
    return attempt;
  }

  rememberLockOwner(content);
  setActiveLockPath(lockPath);

  moduleLogger.info('Instance lock acquired after claiming a corrupt lock file', {
    lockPath,
    pid: process.pid,
  });
  startLockHeartbeat(lockPath);
  return 'claimed';
}

/**
 * Lock details to carry on an InstanceLockError when the lock file could not
 * be read, so there is no record to report. Callers read `lockInfo`
 * unconditionally; the error's `kind` says these are placeholders, and its
 * message says what actually happened.
 */
function unreadableLockInfo(): LockFileContent {
  const now = new Date().toISOString();
  return {
    pid: 0,
    hostname: 'unknown (lock file could not be read)',
    startedAt: now,
    lastHeartbeat: now,
    environment: 'local',
    processTitle: '',
    processArgv0: '',
    history: [],
  };
}

// ============================================================================
// The liveness decision
// ============================================================================

/**
 * What this process may do about a lock another record already holds:
 * - `reentrant`: it is our own — take it again.
 * - `held`: someone live has it — refuse.
 * - `stale`: its holder is gone — claim it.
 */
export type LockClaimVerdict = 'reentrant' | 'held' | 'stale';

/**
 * What made a `held` lock held, so the refusal can say the right thing:
 * - `process`: its PID is alive here and looks like Node/Quilltap.
 * - `unrecognised-process`: its PID is alive here and recorded under our
 *   hostname, but does not look like Quilltap; only a fresh heartbeat holds it.
 * - `heartbeat`: its PID cannot be confirmed here; a fresh heartbeat holds it.
 */
export type LockHeldBy = 'process' | 'unrecognised-process' | 'heartbeat';

/** Everything `decideLockClaim` needs to know about the world. */
export interface LockClaimFacts {
  /** The hostname this machine reports now. */
  hostname: string;
  /** The PID of the process asking. */
  pid: number;
  /**
   * Whether the lock is the very record this process wrote: the PID and
   * acquisition timestamp it remembered when writing it. Such a lock is ours
   * whatever hostname it carries — the OS may have renamed the machine since.
   */
  ownRecord: boolean;
  /** Whether the lock's PID is alive on this machine, under any hostname. */
  pidAlive: boolean;
  /**
   * Whether that process looks like Node/Quilltap ({@link pidLooksLikeNode}).
   * Ignored when the PID is dead.
   */
  looksLikeNode: boolean;
  /** The time of asking, in epoch milliseconds. */
  now: number;
}

export interface LockClaimDecision {
  verdict: LockClaimVerdict;
  /** Whether the lock records the hostname this machine reports now. */
  sameHost: boolean;
  /** Age of the lock's heartbeat; Infinity when it records none. */
  heartbeatAgeMs: number;
  /** Whether that heartbeat is younger than HEARTBEAT_FRESH_MS. */
  heartbeatFresh: boolean;
  /** What holds a `held` lock; null for any other verdict. */
  heldBy: LockHeldBy | null;
}

/**
 * Decide whether an existing lock record is held. Pure: this is the rule, and
 * `acquireInstanceLock` only carries it out.
 *
 * - Our own record (the one this process wrote, by PID and startedAt), or our
 *   PID recorded under our hostname: re-entrant.
 * - The PID is alive here and looks like Node/Quilltap: held, under any
 *   hostname and however old the heartbeat. A different hostname does NOT
 *   establish a different machine — it is equally likely to be this machine
 *   under a changed OS hostname (see the module header), and then that PID is
 *   the running server, whose heartbeat can be old while it is asleep or busy.
 * - Same hostname, PID dead: stale at once, whatever the heartbeat says.
 * - Same hostname, PID alive but not Node/Quilltap: the PID has most likely
 *   passed to another program since a crash. Held only while the heartbeat is
 *   fresh (under HEARTBEAT_FRESH_MS), stale after.
 * - Different hostname, PID not confirmed: we cannot check a process across a
 *   PID namespace, so the heartbeat decides, in every environment.
 *
 * A PID number that is this very process's own says nothing about whoever
 * wrote the record — the probe would only find us — so it never counts as a
 * live holder.
 *
 * The CLI's copy of this rule is `assessLockRecord` in
 * `packages/quilltap/lib/lock-helpers.js`; both run against
 * `__tests__/unit/lib/database/instance-lock-verdicts.fixture.json`.
 */
export function decideLockClaim(
  existing: LockFileContent,
  facts: LockClaimFacts
): LockClaimDecision {
  const sameHost = existing.hostname === facts.hostname;
  const heartbeatAgeMs = existing.lastHeartbeat
    ? facts.now - new Date(existing.lastHeartbeat).getTime()
    : Infinity;
  // NaN (a heartbeat that is not a date) is not fresh.
  const heartbeatFresh = heartbeatAgeMs < HEARTBEAT_FRESH_MS;
  const pidIsAsker = existing.pid === facts.pid;
  const alive = facts.pidAlive && !pidIsAsker;
  const looksLikeNode = alive && facts.looksLikeNode;

  const decided = (verdict: LockClaimVerdict, heldBy: LockHeldBy | null = null): LockClaimDecision => ({
    verdict,
    sameHost,
    heartbeatAgeMs,
    heartbeatFresh,
    heldBy,
  });

  if (facts.ownRecord || (sameHost && pidIsAsker)) return decided('reentrant');
  if (looksLikeNode) return decided('held', 'process');
  if (sameHost && alive) return heartbeatFresh ? decided('held', 'unrecognised-process') : decided('stale');
  if (sameHost) return decided('stale');
  return heartbeatFresh ? decided('held', 'heartbeat') : decided('stale');
}

/** How a lock's environment reads in a sentence. */
function environmentLabel(environment: EnvironmentType | string | undefined): string {
  if (environment === 'electron') return 'Electron app';
  if (environment === 'docker') return 'Docker container';
  return 'local server';
}

/** A heartbeat age for a sentence: "82s ago", or "never" when none was recorded. */
function describeHeartbeatAge(heartbeatAgeMs: number): string {
  return Number.isFinite(heartbeatAgeMs) ? `${Math.round(heartbeatAgeMs / 1000)}s ago` : 'never';
}

/** Seconds until a heartbeat of this age goes stale (at least one). */
function secondsUntilStale(heartbeatAgeMs: number): number {
  return Math.max(1, Math.ceil((HEARTBEAT_FRESH_MS - heartbeatAgeMs) / 1000));
}

/** Why a lock `decideLockClaim` called stale is stale, for the log and the lock's history. */
function describeStaleLock(existing: LockFileContent, decision: LockClaimDecision, pidAlive: boolean): string {
  const heartbeat =
    `last heartbeat: ${existing.lastHeartbeat || 'never'}, age: ${describeHeartbeatAge(decision.heartbeatAgeMs)}`;
  if (!decision.sameHost) {
    return `Lock from ${existing.hostname} (${existing.environment}) has no recent heartbeat (${heartbeat})`;
  }
  if (pidAlive) {
    return `PID ${existing.pid} is alive but does not look like a Quilltap process, and the lock has no ` +
      `recent heartbeat (${heartbeat}) — the PID has been reused`;
  }
  return `PID ${existing.pid} is no longer running`;
}

/**
 * The refusal for a lock `decideLockClaim` called held, naming only remedies
 * that work on it. `npx quilltap db --lock-clean` is not among them: it
 * refuses every lock the server refuses, and once a lock is stale the next
 * start-up claims it anyway.
 */
function describeHeldLock(existing: LockFileContent, decision: LockClaimDecision, hostname: string): string {
  const env = environmentLabel(existing.environment);
  const heartbeat = describeHeartbeatAge(decision.heartbeatAgeMs);
  const freshWindowMinutes = HEARTBEAT_FRESH_MS / 60_000;
  const status = 'npx quilltap db --lock-status';
  const override = 'npx quilltap db --lock-override';

  if (decision.heldBy === 'process') {
    const recorded = decision.sameHost
      ? ''
      : `; the lock records hostname ${existing.hostname}, and this machine now reports ${hostname}`;
    return `Another Quilltap instance (${env}, PID ${existing.pid}${recorded}) is already using this database: ` +
      `PID ${existing.pid} is running on this machine and looks like Quilltap. ` +
      `Started at ${existing.startedAt}; last heartbeat ${heartbeat}. ` +
      `Stop that instance and start again. If PID ${existing.pid} is not Quilltap after all (another Node or ` +
      `Electron program can be given a crashed server's PID), \`${override}\` clears the lock; ` +
      `\`${status}\` shows who holds it.`;
  }

  if (decision.heldBy === 'unrecognised-process') {
    return `The instance lock names PID ${existing.pid} (${env}), which is running on this machine but does not ` +
      `look like Quilltap. Its heartbeat is only ${Math.max(0, Math.round(decision.heartbeatAgeMs / 1000))}s ` +
      `old, so a Quilltap instance ` +
      `may have stopped moments ago and its PID passed to another program. Quilltap claims such a lock by itself ` +
      `once its heartbeat is ${freshWindowMinutes} minutes old: start again in ` +
      `${secondsUntilStale(decision.heartbeatAgeMs)}s, or, if no other Quilltap instance is using this data, ` +
      `clear it now with \`${override}\`.`;
  }

  return `Another Quilltap instance (${env}, PID ${existing.pid} on ${existing.hostname}) ` +
    `is already using this database (last heartbeat ${heartbeat}). ` +
    `If no other instance is running, this machine's hostname may have changed ` +
    `since the lock was taken (now: ${hostname}); start again in ` +
    `${secondsUntilStale(decision.heartbeatAgeMs)}s, once the lock has gone stale, ` +
    `or clear it now with \`${override}\`. \`${status}\` shows who holds it.`;
}

/**
 * How many times acquisition will re-read a lock that another process creates,
 * removes or claims underneath it before giving up.
 */
const MAX_ACQUIRE_ATTEMPTS = 3;

/**
 * Acquire the instance lock for the current process.
 *
 * @throws {InstanceLockError} if another live process holds the lock, or the
 *   lock file is there but cannot be read
 */
export function acquireInstanceLock(lockPath: string): void {
  // Forked job-runner children share the parent's lock; the parent holds it.
  if (process.env.QUILLTAP_JOB_CHILD === '1') return;

  for (let attempt = 1; attempt <= MAX_ACQUIRE_ATTEMPTS; attempt++) {
    const read = readLockFile(lockPath);

    if (read.status === 'absent') {
      // No lock — create it exclusively. Only one process's create succeeds.
      const content = addHistoryEntry(
        buildLockContent(),
        'acquired',
        'Clean acquisition — no prior lock'
      );

      if (createLockFileExclusive(lockPath, content)) {
        rememberLockOwner(content);
        setActiveLockPath(lockPath);
        moduleLogger.info('Instance lock acquired', {
          lockPath,
          pid: process.pid,
          environment: content.environment,
        });
        startLockHeartbeat(lockPath);
        return;
      }

      // Another process created the lock between our read and our create.
      // Read what it wrote and decide on that.
      moduleLogger.debug('Instance lock appeared while it was being created — re-reading', {
        lockPath,
        attempt,
      });
      continue;
    }

    if (read.status === 'unreadable') {
      // Something is at the lock path and we cannot see what. It may be a live
      // holder's lock, so it is not ours to claim.
      moduleLogger.debug('Instance lock file is unreadable — refusing to acquire', {
        lockPath,
        reason: read.reason,
      });
      throw new InstanceLockError(
        `The instance lock file at ${lockPath} could not be read (${read.reason}), ` +
        `so Quilltap cannot tell whether another instance is using this database and will not open it. ` +
        `Fix what is stopping the read (for a permissions error, make the file readable by this user) ` +
        `and start again. If no other instance is running, the lock file can be removed.`,
        unreadableLockInfo(),
        lockPath,
        'unreadable'
      );
    }

    if (read.status === 'corrupt') {
      const mtimeMs = fileMtimeMs(lockPath);
      if (mtimeMs !== null && Date.now() - mtimeMs < CORRUPT_LOCK_SETTLE_MS) {
        moduleLogger.debug('Instance lock file is incomplete and fresh — leaving it to its writer', {
          lockPath,
          reason: read.reason,
        });
        throw new InstanceLockError(
          `The instance lock file at ${lockPath} is incomplete and was written moments ago, ` +
          `so another Quilltap process may be creating it right now. Start again in a few seconds: ` +
          `a file left behind by a crash is claimed once it has sat untouched for ` +
          `${CORRUPT_LOCK_SETTLE_MS / 1000} seconds.`,
          unreadableLockInfo(),
          lockPath,
          'incomplete'
        );
      }
      const outcome = claimCorruptLock(lockPath, read.reason, read.raw, mtimeMs);
      if (outcome === 'claimed') return;
      waitOutAnotherClaim(lockPath, outcome);
      continue;
    }

    const outcome = acquireOverExistingLock(lockPath, read.content);
    if (outcome === 'claimed') return;
    waitOutAnotherClaim(lockPath, outcome);
  }

  throw new Error(
    `Instance lock file at ${lockPath} was created, removed or claimed by another process ` +
    `${MAX_ACQUIRE_ATTEMPTS} times while this one tried to acquire it. Retry acquisition.`
  );
}

/**
 * After a claim that did not land: when another process holds the claim
 * mutex, wait for its claim to finish, so the next read of the lock sees what
 * it wrote (and the refusal names it). A lock that merely changed needs no
 * wait.
 *
 * @throws {InstanceLockError} (`incomplete`) if the other claim outlasts the wait
 */
function waitOutAnotherClaim(lockPath: string, attempt: ClaimAttempt): void {
  if (attempt !== 'busy') return;
  if (waitForClaimMutex(lockPath)) {
    moduleLogger.debug('Another process finished claiming the instance lock — reading it again', { lockPath });
    return;
  }
  moduleLogger.debug('Another process is still claiming the instance lock — refusing to acquire', { lockPath });
  throw new InstanceLockError(
    `Another Quilltap process is taking over the instance lock at ${lockPath} right now ` +
    `(its claim file, ${claimMutexPathFor(lockPath)}, is in place). Start again in a few seconds. ` +
    `A claim file left behind by a process that stopped mid-claim is removed once it has sat untouched for ` +
    `${CORRUPT_LOCK_SETTLE_MS / 1000} seconds.`,
    unreadableLockInfo(),
    lockPath,
    'incomplete'
  );
}

/**
 * Carry out `decideLockClaim` on a lock record that is already there: re-take
 * our own, claim a stale one, or refuse a held one.
 *
 * @returns `claimed` when the lock is this process's; otherwise how a stale
 *   claim fell through, for the caller to read the lock again.
 * @throws {InstanceLockError} if another live process holds the lock
 */
function acquireOverExistingLock(lockPath: string, existing: LockFileContent): ClaimAttempt {
  const hostname = os.hostname();
  const ownRecord = isRecordWeWrote(existing);
  // The PID is probed under any hostname (a hostname change is not a change of
  // machine) — except our own PID, where the probe would only find us.
  const probe = !ownRecord && existing.pid !== process.pid;
  const pidAlive = probe && isPidAlive(existing.pid);
  const looksLikeNode = pidAlive && pidLooksLikeNode(existing.pid);
  const decision = decideLockClaim(existing, {
    hostname,
    pid: process.pid,
    ownRecord,
    pidAlive,
    looksLikeNode,
    now: Date.now(),
  });
  moduleLogger.debug('Instance lock decision', {
    lockPath,
    ...decision,
    ownRecord,
    pidAlive,
    looksLikeNode,
    lockPid: existing.pid,
    lockHostname: existing.hostname,
    ourHostname: hostname,
  });

  if (decision.verdict === 'reentrant') {
    reenterOwnLock(lockPath, existing, ownRecord);
    return 'claimed';
  }

  if (decision.verdict === 'stale') {
    return claimStaleLock(lockPath, existing, describeStaleLock(existing, decision, pidAlive));
  }

  // Held. Claiming it would corrupt the database of what may be a live holder
  // on this very machine — the exact outcome this module exists to prevent.
  throw new InstanceLockError(describeHeldLock(existing, decision, hostname), existing, lockPath, 'held');
}

/**
 * Take our own lock again: HMR, the second acquisition every start-up makes
 * (migrations, then the backend), or a restarted container whose server was
 * given its predecessor's PID. Everything the record says about its holder is
 * rewritten as of now — the heartbeat and port included, which a restarted
 * process would otherwise inherit from the dead one until its first tick.
 */
function reenterOwnLock(lockPath: string, existing: LockFileContent, ownRecord: boolean): void {
  const now = new Date().toISOString();
  const updated = addHistoryEntry(
    existing,
    'acquired',
    ownRecord ? 'Re-entrant acquisition (this process\'s own record)' : 'Re-entrant acquisition (same PID)'
  );
  updated.pid = process.pid;
  updated.hostname = os.hostname();
  updated.startedAt = now;
  updated.lastHeartbeat = now;
  updated.environment = detectEnvironmentType();
  updated.processTitle = process.title;
  updated.processArgv0 = process.argv[0] || '';
  applyListeningPort(updated);
  writeLockFile(lockPath, updated);
  rememberLockOwner(updated);
  setActiveLockPath(lockPath);

  moduleLogger.debug('Instance lock re-acquired', {
    lockPath,
    pid: process.pid,
    ownRecord,
    recordedHostname: existing.hostname,
    hostname: updated.hostname,
  });
  startLockHeartbeat(lockPath);
}

/**
 * Release the instance lock if owned by the current process.
 * Never throws — safe to call in shutdown handlers.
 */
export function releaseInstanceLock(lockPath: string): void {
  if (process.env.QUILLTAP_JOB_CHILD === '1') return;

  stopLockHeartbeat();
  try {
    const read = readLockFile(lockPath);

    if (read.status === 'absent') {
      moduleLogger.debug('No lock file to release', { lockPath });
      return;
    }

    if (read.status !== 'ok') {
      // We cannot show the file is ours, so it is not ours to delete.
      moduleLogger.warn('Lock file could not be read as a lock record, skipping release', {
        lockPath,
        status: read.status,
        reason: read.reason,
      });
      return;
    }
    const existing = read.content;

    if (!isStillOurLock(existing)) {
      moduleLogger.warn('Lock file not owned by this process, skipping release', {
        lockPath,
        lockPid: existing.pid,
        lockHostname: existing.hostname,
        lockStartedAt: existing.startedAt,
        ourPid: process.pid,
        ourHostname: os.hostname(),
        ourStartedAt: getLockOwner()?.startedAt,
      });
      return;
    }

    // Write final state with release event, then delete
    const updated = addHistoryEntry(existing, 'released', `Released by PID ${process.pid}`);
    writeLockFile(lockPath, updated);

    try {
      fs.unlinkSync(lockPath);
    } catch (unlinkError) {
      moduleLogger.debug('Could not delete lock file after release', {
        lockPath,
        error: unlinkError instanceof Error ? unlinkError.message : String(unlinkError),
      });
    }

    forgetLockOwner();

    moduleLogger.info('Instance lock released', {
      lockPath,
      pid: process.pid,
    });
  } catch (error) {
    moduleLogger.warn('Error releasing instance lock', {
      lockPath,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Release the active instance lock (convenience for shutdown handlers).
 * Never throws.
 */
export function releaseActiveInstanceLock(): void {
  if (process.env.QUILLTAP_JOB_CHILD === '1') return;

  stopLockHeartbeat();
  const lockPath = getActiveLockPath();
  if (lockPath) {
    releaseInstanceLock(lockPath);
    setActiveLockPath(null);
  }
}
