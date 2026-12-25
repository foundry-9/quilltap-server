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
 * - What the server and the CLI share — the records, the liveness decision
 *   (the pure function `decideLockClaim`), the file primitives and the claim
 *   mutex — is `instance-lock-core.ts`, which the CLI
 *   (`packages/quilltap/lib/lock-helpers.js`) runs from the generated core
 *   bundle (`lib/cli-core/index.ts`). This module keeps the server's
 *   lifecycle: who holds the lock, the heartbeat that shuts the server down
 *   on lock loss, the listening address and the refusal messages. The CLI's
 *   verdict is `decideLockClaim` behind its own wording, and both are run
 *   against one table of cases,
 *   `__tests__/unit/lib/database/instance-lock-verdicts.fixture.json`.
 * - All operations are synchronous because better-sqlite3's Database
 *   constructor is synchronous.
 * - Module state uses globalThis, so module reloads and copies share it.
 *
 * @module lib/database/backends/sqlite/instance-lock
 */

import { resolveBindAddress } from '@/lib/net/bind-address';
import { resolveListeningPort } from '@/lib/net/listening-port';
import { childProcessEnv } from '@/lib/process/child-env';
import fs from 'fs';
import os from 'os';
import { logger } from '@/lib/logger';
import {
  CORRUPT_LOCK_SETTLE_MS,
  HEARTBEAT_FRESH_MS,
  HEARTBEAT_INTERVAL_MS,
  MAX_ACQUIRE_ATTEMPTS,
  addHistoryEntry,
  buildLockRecord,
  claimMutexPathFor,
  createLockFileExclusive,
  decideLockClaim,
  detectEnvironmentType,
  fileMtimeMs,
  isPidAlive,
  pidLooksLikeNode as corePidLooksLikeNode,
  readLockFile as coreReadLockFile,
  replaceLockUnderClaimMutex,
  waitForClaimMutex,
  writeLockFile,
  type ClaimAttempt,
  type EnvironmentType,
  type LockClaimDecision,
  type LockFileContent,
  type LockFileRead,
} from './instance-lock-core';
import { isJobChild } from '@/lib/process/runtime';
import { getErrorMessage } from '@/lib/error-utils';

const moduleLogger = logger.child({ module: 'database:instance-lock' });

// ============================================================================
// The shared core, re-exported
// ============================================================================

// What the server and the CLI share lives in instance-lock-core.ts; its public
// names are re-exported here so this module's importers do not change.
export {
  CLAIM_MUTEX_POLL_MS,
  CLAIM_MUTEX_WAIT_MS,
  CORRUPT_LOCK_SETTLE_MS,
  HEARTBEAT_FRESH_MS,
  HEARTBEAT_INTERVAL_MS,
  MAX_ACQUIRE_ATTEMPTS,
  MAX_HISTORY_ENTRIES,
  addHistoryEntry,
  breakAbandonedClaimMutex,
  buildLockRecord,
  claimMutexIsOurs,
  claimMutexPathFor,
  createFileExclusive,
  createLockFileExclusive,
  createLockFileWithoutHardLinks,
  decideLockClaim,
  detectEnvironmentType,
  isPidAlive,
  linkFileIntoPlace,
  removeLockUnderClaimMutex,
  replaceLockUnderClaimMutex,
  waitForClaimMutex,
  writeLockFile,
} from './instance-lock-core';
export type {
  ClaimAttempt,
  EnvironmentType,
  LockClaimDecision,
  LockClaimFacts,
  LockClaimVerdict,
  LockEvent,
  LockFileContent,
  LockFileRead,
  LockHeldBy,
  LockHistoryEntry,
  LockLog,
} from './instance-lock-core';

/**
 * Read the lock file and say which of four things is there (see
 * {@link LockFileRead}). Never throws. The core's `readLockFile`, logging to
 * this module's logger.
 */
export function readLockFile(lockPath: string): LockFileRead {
  return coreReadLockFile(lockPath, moduleLogger);
}

/**
 * Does the live process at `pid` look like Node/Quilltap? The core's
 * `pidLooksLikeNode`, probing with the server's child-process environment
 * (`childProcessEnv()`) and logging to this module's logger. Conservative:
 * whenever it cannot tell, it answers true.
 */
export function pidLooksLikeNode(pid: number): boolean {
  return corePidLooksLikeNode(pid, { env: childProcessEnv(), log: moduleLogger });
}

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
  let owner = getLockOwner();
  const lockPath = getActiveLockPath();
  if (!owner && lockPath) {
    // Holding a lock with no snapshot (adopted across an HMR boundary): read
    // the record, and adopt it if it carries our PID (#570).
    const read = readLockFile(lockPath);
    if (read.status === 'ok' && isStillOurLock(read.content)) {
      owner = getLockOwner();
    }
  }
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
    // On a match, take the record's identity as ours again, so the status
    // endpoint and the next tick see the owner (#570).
    if (content.pid !== process.pid) return false;
    rememberLockOwner(content);
    moduleLogger.debug('Instance lock owner snapshot restored from the lock record', {
      pid: content.pid,
      startedAt: content.startedAt,
    });
    return true;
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
    error: getErrorMessage(error),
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
          error: getErrorMessage(closeErr),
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
  if (isJobChild()) return;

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
// Lock records
// ============================================================================

// Re-exported for the Almanack, which prints the port the lock records.
export { resolveListeningPort };

/** The address this process's server binds, from the two settings `server/main.ts` reads. */
function resolveListeningHost(): string {
  return resolveBindAddress({
    quilltapHost: process.env.QUILLTAP_HOST,
    hostname: process.env.HOSTNAME,
  }).address;
}

/**
 * Record this process's address and port on a lock being taken over, dropping
 * whatever the previous holder left behind.
 */
function applyListeningAddress(content: LockFileContent): void {
  const port = resolveListeningPort();
  const host = resolveListeningHost();
  if (port !== undefined) {
    content.port = port;
  } else {
    delete content.port;
  }
  content.host = host;
  moduleLogger.debug('Recorded listening address on instance lock', { host, port });
}

/**
 * Build a fresh lock content object for the current process.
 */
function buildLockContent(): LockFileContent {
  const now = new Date().toISOString();
  const port = resolveListeningPort();
  const host = resolveListeningHost();
  moduleLogger.debug('Building instance lock content', { pid: process.pid, host, port });
  return buildLockRecord({
    pid: process.pid,
    hostname: os.hostname(),
    environment: detectEnvironmentType(),
    processTitle: process.title,
    processArgv0: process.argv[0] || '',
    port,
    host,
    now,
  });
}

// ============================================================================
// Lock Acquisition & Release
// ============================================================================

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
  applyListeningAddress(content);
  content = addHistoryEntry(content, 'stale-claimed', `Claimed by PID ${process.pid}`);

  // Still the record judged stale: same holder, same acquisition, and a
  // heartbeat that has not moved since.
  const attempt = replaceLockUnderClaimMutex(lockPath, content, () => {
    const now = readLockFile(lockPath);
    return now.status === 'ok' &&
      now.content.pid === existing.pid &&
      now.content.startedAt === existing.startedAt &&
      now.content.lastHeartbeat === existing.lastHeartbeat;
  }, moduleLogger);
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
  }, moduleLogger);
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
 * that work on it. `npx quilltap lock clean` is not among them: it
 * refuses every lock the server refuses, and once a lock is stale the next
 * start-up claims it anyway.
 */
function describeHeldLock(existing: LockFileContent, decision: LockClaimDecision, hostname: string): string {
  const env = environmentLabel(existing.environment);
  const heartbeat = describeHeartbeatAge(decision.heartbeatAgeMs);
  const freshWindowMinutes = HEARTBEAT_FRESH_MS / 60_000;
  const status = 'npx quilltap lock status';
  const override = 'npx quilltap lock override --write';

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
 * Acquire the instance lock for the current process.
 *
 * @throws {InstanceLockError} if another live process holds the lock, or the
 *   lock file is there but cannot be read
 */
export function acquireInstanceLock(lockPath: string): void {
  // Forked job-runner children share the parent's lock; the parent holds it.
  if (isJobChild()) return;

  for (let attempt = 1; attempt <= MAX_ACQUIRE_ATTEMPTS; attempt++) {
    const read = readLockFile(lockPath);

    if (read.status === 'absent') {
      // No lock — create it exclusively. Only one process's create succeeds.
      const content = addHistoryEntry(
        buildLockContent(),
        'acquired',
        'Clean acquisition — no prior lock'
      );

      if (createLockFileExclusive(lockPath, content, moduleLogger)) {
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
 * rewritten as of now — the heartbeat and address included, which a restarted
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
  applyListeningAddress(updated);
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
  if (isJobChild()) return;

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
        error: getErrorMessage(unlinkError),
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
      error: getErrorMessage(error),
    });
  }
}

/**
 * Release the active instance lock (convenience for shutdown handlers).
 * Never throws.
 */
export function releaseActiveInstanceLock(): void {
  if (isJobChild()) return;

  stopLockHeartbeat();
  const lockPath = getActiveLockPath();
  if (lockPath) {
    releaseInstanceLock(lockPath);
    setActiveLockPath(null);
  }
}
