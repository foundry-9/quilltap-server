/**
 * The instance lock's core: what the server and the npm CLI share.
 *
 * The lock records, the liveness verdict (`decideLockClaim`), the file
 * primitives (read, publish whole, replace by rename) and the claim mutex.
 * The server (`instance-lock.ts`) and the CLI
 * (`packages/quilltap/lib/lock-helpers.js`, through the generated core bundle,
 * `lib/cli-core/index.ts`) each keep their own lifecycle around it: who holds
 * the lock, the heartbeat, and what happens on losing it, which is the one
 * place the two differ by design (the server shuts down on lock loss, the CLI
 * stops beating). See `instance-lock.ts`'s header for the design.
 *
 * Pure for the CLI bundle: Node built-ins only, no logger and no module
 * state. A function that logs takes an optional `log`; left out, nothing is
 * logged. The process probe's environment is an argument, so each side passes
 * what it passes today (the server `childProcessEnv()`, the CLI
 * `process.env`).
 *
 * @module lib/database/backends/sqlite/instance-lock-core
 */

import { execFileSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import { getErrorMessage } from '@/lib/error-utils';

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
  /**
   * The address the server is bound to, as `resolveBindAddress` decided it
   * (`127.0.0.1`, `0.0.0.0`, `192.168.1.20`, `::1`). Lets the CLI reach a
   * server that listens on one network address and not on `localhost`.
   * Absent in locks written by older versions and by the CLI's own claims.
   */
  host?: string;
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

/**
 * Where a core function that logs sends its lines. The server passes its
 * module logger; the CLI passes nothing, and nothing is logged.
 */
export interface LockLog {
  debug(message: string, context?: Record<string, unknown>): void;
  info(message: string, context?: Record<string, unknown>): void;
  warn(message: string, context?: Record<string, unknown>): void;
  error(message: string, context?: Record<string, unknown>): void;
}

// ============================================================================
// Constants
// ============================================================================

/** How often a holder refreshes its lock's `lastHeartbeat`. */
export const HEARTBEAT_INTERVAL_MS = 60_000; // 60 seconds

/**
 * How long a lock's heartbeat may go unrefreshed before the holder is
 * presumed dead. Generous relative to HEARTBEAT_INTERVAL_MS so a process
 * merely paused (laptop asleep, long synchronous migration) is not evicted.
 *
 * The shared verdict table
 * (`__tests__/unit/lib/database/instance-lock-verdicts.fixture.json`) is
 * written for this window.
 */
export const HEARTBEAT_FRESH_MS = 5 * 60 * 1000; // 5 minutes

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

/**
 * How long acquisition waits for another process's claim to finish before it
 * says the lock is changing hands. A claim holds the mutex for one read and
 * one rename.
 */
export const CLAIM_MUTEX_WAIT_MS = 500;
export const CLAIM_MUTEX_POLL_MS = 20;

export const MAX_HISTORY_ENTRIES = 50;

/**
 * How many times acquisition will re-read a lock that another process creates,
 * removes or claims underneath it before giving up.
 */
export const MAX_ACQUIRE_ATTEMPTS = 3;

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
// Lock records
// ============================================================================

/**
 * A fresh lock record for a holder, with no history. `now` (an ISO time) is
 * both its acquisition and its heartbeat. `port` is recorded only when given.
 */
export function buildLockRecord({
  pid,
  hostname,
  environment,
  processTitle,
  processArgv0,
  port,
  host,
  now,
}: {
  pid: number;
  hostname: string;
  environment: EnvironmentType;
  processTitle: string;
  processArgv0: string;
  port?: number;
  host?: string;
  now: string;
}): LockFileContent {
  return {
    pid,
    hostname,
    startedAt: now,
    lastHeartbeat: now,
    environment,
    processTitle,
    processArgv0,
    ...(port !== undefined ? { port } : {}),
    ...(host !== undefined ? { host } : {}),
    history: [],
  };
}

/**
 * Append a history entry to lock content, trimming to MAX_HISTORY_ENTRIES.
 * A record without a history (the CLI reads any JSON object as a record)
 * starts one.
 */
export function addHistoryEntry(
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

  const history = [...(content.history || []), entry];
  if (history.length > MAX_HISTORY_ENTRIES) {
    history.splice(0, history.length - MAX_HISTORY_ENTRIES);
  }

  return { ...content, history };
}

// ============================================================================
// Lock File I/O
// ============================================================================

/**
 * Read the lock file and say which of four things is there (see
 * {@link LockFileRead}). Never throws.
 */
export function readLockFile(lockPath: string, log?: LockLog): LockFileRead {
  let raw: string;
  try {
    raw = fs.readFileSync(lockPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { status: 'absent' };
    }
    const reason = getErrorMessage(error);
    log?.debug('Lock file exists but could not be read', { lockPath, reason });
    return { status: 'unreadable', reason };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const reason = raw.length === 0
      ? 'the file is empty'
      : `not valid JSON (${getErrorMessage(error)})`;
    log?.debug('Lock file is not valid JSON', { lockPath, reason, bytes: raw.length });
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
    log?.debug('Lock file is JSON but not a lock record', { lockPath });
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
export function writeLockFile(lockPath: string, content: LockFileContent): void {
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
function writeAndSync(fd: number, data: string, log?: LockLog): void {
  fs.writeSync(fd, data, 0, 'utf8');
  try {
    fs.fsyncSync(fd);
  } catch (error) {
    // Not every filesystem can; nothing depends on it.
    log?.debug('Could not fsync the instance lock record', {
      error: getErrorMessage(error),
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
export function linkFileIntoPlace(
  targetPath: string,
  data: string,
  log?: LockLog
): 'created' | 'exists' | 'no-hard-links' {
  const tmpPath = tempPathFor(targetPath);
  try {
    const fd = fs.openSync(tmpPath, 'wx');
    try {
      writeAndSync(fd, data, log);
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
      log?.debug('Could not hard-link a file into place — the caller falls back to an exclusive create', {
        targetPath,
        code,
        error: getErrorMessage(error),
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
export function createLockFileExclusive(lockPath: string, content: LockFileContent, log?: LockLog): boolean {
  const data = JSON.stringify(content, null, 2) + '\n';
  const linked = linkFileIntoPlace(lockPath, data, log);
  if (linked === 'created') {
    log?.debug('Instance lock file linked into place', { lockPath });
    return true;
  }
  if (linked === 'exists') {
    log?.debug('Instance lock file already exists — not created', { lockPath });
    return false;
  }
  return createLockFileWithoutHardLinks(lockPath, content, data, log);
}

/**
 * Exclusive create for a filesystem without hard links. Still exclusive, but
 * the file exists empty for an instant before the record lands in it, and a
 * process reading it in that instant takes it for crash debris and claims it.
 * So the create only counts if our record is what is there afterwards.
 */
export function createLockFileWithoutHardLinks(
  lockPath: string,
  content: LockFileContent,
  data: string,
  log?: LockLog
): boolean {
  let fd: number;
  try {
    fd = fs.openSync(
      lockPath,
      fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      log?.debug('Instance lock file already exists — not created', { lockPath });
      return false;
    }
    throw error;
  }
  try {
    writeAndSync(fd, data, log);
  } finally {
    fs.closeSync(fd);
  }

  const read = readLockFile(lockPath, log);
  const ours =
    read.status === 'ok' &&
    read.content.pid === content.pid &&
    read.content.startedAt === content.startedAt;
  log?.debug('Instance lock file created without hard links', { lockPath, ours });
  return ours;
}

/** When the file at `filePath` was last written, or null when it cannot be asked. */
export function fileMtimeMs(filePath: string): number | null {
  try {
    return fs.statSync(filePath).mtimeMs;
  } catch {
    // Gone, or not ours to stat.
    return null;
  }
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
 * app, or `next-server`, the name a 4.x server's process has.
 */
const QUILLTAP_PROCESS_PATTERN = /node|electron|quilltap|next-server/i;

/** Longest a process-identity probe may run before it counts as "cannot tell". */
const PROCESS_PROBE_TIMEOUT_MS = 2_000;

/**
 * The command name of the process at `pid`, or null where this platform has
 * no way to ask. Throws when the probe itself fails.
 */
function readProcessCommand(pid: number, env: NodeJS.ProcessEnv): string | null {
  const options = {
    encoding: 'utf8' as const,
    timeout: PROCESS_PROBE_TIMEOUT_MS,
    stdio: ['ignore', 'pipe', 'pipe'] as ['ignore', 'pipe', 'pipe'],
  };
  switch (process.platform) {
    case 'linux':
      return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0')[0] ?? '';
    case 'darwin':
      return execFileSync('ps', ['-p', String(pid), '-o', 'comm='], { ...options, env }).trim();
    case 'win32':
      return execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/NH'], { ...options, env }).trim();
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
 * `env` is the probe's environment (`ps` on macOS, `tasklist` on Windows):
 * the server passes `childProcessEnv()`, the CLI `process.env`. The shared
 * verdict table feeds the answer to `decideLockClaim` as `looksLikeNode`.
 */
export function pidLooksLikeNode(pid: number, { env, log }: { env: NodeJS.ProcessEnv; log?: LockLog }): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    log?.debug('Instance lock PID is not a process ID — it cannot be a Quilltap process', { pid });
    return false;
  }

  let command: string | null;
  try {
    command = readProcessCommand(pid, env);
  } catch (error) {
    log?.debug('Could not identify the process the instance lock names — assuming it may be Quilltap', {
      pid,
      platform: process.platform,
      error: getErrorMessage(error),
    });
    return true;
  }
  if (command === null) {
    log?.debug('No process-identity probe on this platform — assuming the lock\'s PID may be Quilltap', {
      pid,
      platform: process.platform,
    });
    return true;
  }

  const looksLikeNode = QUILLTAP_PROCESS_PATTERN.test(command);
  log?.debug('Identified the process the instance lock names', { pid, command, looksLikeNode });
  return looksLikeNode;
}

// ============================================================================
// The claim mutex
// ============================================================================

/**
 * The claim mutex beside a lock: `quilltap.lock.claim`. The server and the
 * CLI both take it.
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
export function createFileExclusive(filePath: string, data: string, log?: LockLog): boolean {
  const linked = linkFileIntoPlace(filePath, data, log);
  if (linked !== 'no-hard-links') return linked === 'created';

  let fd: number;
  try {
    fd = fs.openSync(filePath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
  try {
    writeAndSync(fd, data, log);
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
export function claimMutexIsOurs(mutexPath: string, content: string): boolean {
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
export function breakAbandonedClaimMutex(mutexPath: string, log?: LockLog): boolean {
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
    log?.debug('Could not move an abandoned claim mutex aside', { mutexPath, code });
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
    log?.debug('Moved a live claim mutex aside while breaking an abandoned one — putting it back', {
      mutexPath,
    });
    try {
      if (moved !== null) createFileExclusive(mutexPath, moved, log);
    } catch (error) {
      log?.warn('Could not put a live claim mutex back', {
        mutexPath,
        error: getErrorMessage(error),
      });
    }
  } else {
    log?.warn('Removed an instance-lock claim mutex left behind by a process that stopped mid-claim', {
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
export type ClaimAttempt = 'claimed' | 'changed' | 'busy';

/**
 * Run `act` holding the claim mutex, once `stillTheLockJudged` agrees the
 * lock is unchanged: take the mutex, check under it that the lock is still
 * the one the caller judged, act, let the mutex go. The one place the mutex
 * is taken and let go.
 *
 * @returns what `act` returned; `changed` when the lock was no longer the one
 *   judged; `busy` when another process holds the mutex.
 */
function underClaimMutex<T extends string>(
  lockPath: string,
  stillTheLockJudged: () => boolean,
  act: () => T,
  log?: LockLog
): T | 'changed' | 'busy' {
  const mutexPath = claimMutexPathFor(lockPath);
  const mutexContent = claimMutexContent(crypto.randomBytes(8).toString('hex'));

  if (!createFileExclusive(mutexPath, mutexContent, log)) {
    if (!breakAbandonedClaimMutex(mutexPath, log) || !createFileExclusive(mutexPath, mutexContent, log)) {
      log?.debug('Instance lock claim mutex is held by another process', { lockPath, mutexPath });
      return 'busy';
    }
  }
  log?.debug('Instance lock claim mutex taken', { lockPath, mutexPath });

  try {
    if (!stillTheLockJudged()) {
      log?.debug('Instance lock changed before it could be claimed — deciding again', { lockPath });
      return 'changed';
    }
    // Last look before the write: a process that took this mutex for
    // abandoned (we were stalled past the settle window) owns the claim now.
    if (!claimMutexIsOurs(mutexPath, mutexContent)) {
      log?.warn('Instance lock claim mutex was taken from this process mid-claim — not claiming', {
        lockPath,
        mutexPath,
      });
      return 'busy';
    }
    return act();
  } finally {
    try {
      if (claimMutexIsOurs(mutexPath, mutexContent)) fs.unlinkSync(mutexPath);
    } catch (error) {
      // Left behind, it is removed by the next claimer once it has settled.
      log?.debug('Could not remove the instance lock claim mutex', {
        mutexPath,
        error: getErrorMessage(error),
      });
    }
  }
}

/**
 * Replace the lock with `content`, exclusively: take the claim mutex, check
 * under it that the lock is still the one the caller judged, rename the new
 * record in, let the mutex go. Of two processes that judged the same stale
 * lock, the second to take the mutex finds the first one's record there and
 * gets `changed`.
 */
export function replaceLockUnderClaimMutex(
  lockPath: string,
  content: LockFileContent,
  stillTheLockJudged: () => boolean,
  log?: LockLog
): ClaimAttempt {
  return underClaimMutex(lockPath, stillTheLockJudged, () => {
    writeLockFile(lockPath, content);
    return 'claimed' as const;
  }, log);
}

/**
 * Remove the lock, exclusively: under the claim mutex, check that the lock is
 * still the one the caller judged, write `finalRecord` over it (when given, so
 * its history says who removed it), then unlink it. The CLI's `lock clean`
 * and `lock override` remove a lock this way, so a server
 * claiming the same lock at that moment (it takes the same mutex) cannot have
 * its fresh lock deleted from under it.
 *
 * @returns `removed`, or `changed` / `busy` as {@link replaceLockUnderClaimMutex};
 *   an unlink that fails throws.
 */
export function removeLockUnderClaimMutex(
  lockPath: string,
  finalRecord: LockFileContent | null,
  stillTheLockJudged: () => boolean,
  log?: LockLog
): 'removed' | 'changed' | 'busy' {
  return underClaimMutex(lockPath, stillTheLockJudged, () => {
    if (finalRecord) {
      try { writeLockFile(lockPath, finalRecord); } catch { /* best effort: the unlink is what matters */ }
    }
    try {
      fs.unlinkSync(lockPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    return 'removed' as const;
  }, log);
}

/**
 * Wait for another process's claim to finish. Counted in polls rather than by
 * the clock, so a stopped clock cannot hold it here.
 *
 * @returns true once the claim mutex is gone; false if it outlasted the wait.
 */
export function waitForClaimMutex(lockPath: string): boolean {
  const mutexPath = claimMutexPathFor(lockPath);
  for (let poll = 0; poll < CLAIM_MUTEX_WAIT_MS / CLAIM_MUTEX_POLL_MS; poll++) {
    if (!fs.existsSync(mutexPath)) return true;
    sleepSync(CLAIM_MUTEX_POLL_MS);
  }
  return !fs.existsSync(mutexPath);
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
 * the server's `acquireInstanceLock` only carries it out. The CLI's
 * `assessLockRecord` (`packages/quilltap/lib/lock-helpers.js`) is this
 * function behind its active / suspect / stale wording.
 *
 * - Our own record (the one this process wrote, by PID and startedAt), or our
 *   PID recorded under our hostname: re-entrant.
 * - The PID is alive here and looks like Node/Quilltap: held, under any
 *   hostname and however old the heartbeat. A different hostname does NOT
 *   establish a different machine — it is equally likely to be this machine
 *   under a changed OS hostname (see `instance-lock.ts`'s header), and then
 *   that PID is the running server, whose heartbeat can be old while it is
 *   asleep or busy.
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
 * Both sides run against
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
