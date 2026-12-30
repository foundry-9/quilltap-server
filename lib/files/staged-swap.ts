/**
 * Staged folder swap: stage a new copy beside the working copy, swap it in by
 * rename, commit by moving the previous copy out of `.previous` and deleting
 * it, roll back on failure, and recover any swap a previous run did not finish.
 *
 * The one implementation of `.staging` / `.previous` / `.locks` folder swaps
 * across plugins and themes (S15.P9, #1454, #1457).
 *
 * Each swap holds both an in-memory mark (`swapState.inFlight`, a
 * `processSingleton`) and a per-folder lock file on disk
 * (`<root>/.locks/<dirName>.lock`) from `stage` / `moveOut` until `commit`,
 * `rollBack` or `discard`. Recovery takes the same mark and the same lock
 * for each folder before it touches it, so it never acts on a decision made
 * before a wait. The mark is taken before the first `await`, which makes it
 * the lock between swaps in one process; the file is the lock between
 * processes, and is only ever removed by the holder that wrote it (its
 * contents carry a token) or, when stale, under the lock core's claim mutex.
 * Liveness of another process's lock is judged with
 * `decideLockClaim` from `instance-lock-core.ts` using `startedAt` as
 * `lastHeartbeat` (no heartbeat timer). A lock whose process id was reused by
 * another Node process on the same host reads as held until that process ends
 * (no cross-platform process start-time probe is performed here).
 *
 * Server-only: touches the disk. Imports only Node built-ins, the logger,
 * `processSingleton`, `lib/error-utils`, `lib/process/runtime`,
 * `lib/process/withheld-env`, `lib/utils/sleep`, and the pure lock helpers in
 * `lib/database/backends/sqlite/instance-lock-core` so the CLI's theme engine
 * bundle can carry it too.
 *
 * @module files/staged-swap
 */

import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  CORRUPT_LOCK_SETTLE_MS,
  createFileExclusive,
  decideLockClaim,
  fileMtimeMs,
  isPidAlive,
  pidLooksLikeNode,
  removeLockUnderClaimMutex,
  type LockFileContent,
} from '@/lib/database/backends/sqlite/instance-lock-core';
import { getErrorMessage } from '@/lib/error-utils';
import { logger } from '@/lib/logger';
import { isJobChild } from '@/lib/process/runtime';
import { withoutWithheldEnv } from '@/lib/process/withheld-env';
import { processSingleton } from '@/lib/utils/process-singleton';
import { sleep } from '@/lib/utils/sleep';

const CONTEXT = 'files:staged-swap';
const STAGING_DIR_NAME = '.staging';
const PREVIOUS_DIR_NAME = '.previous';
const LOCKS_DIR_NAME = '.locks';
const RECOVERY_WAIT_POLL_MS = 100;
const RECOVERY_WAIT_MAX_MS = 2_000;
/** A staging entry: `<dirName>-<12 hex digits>`. */
const STAGING_ENTRY = /^(.+)-[0-9a-f]{12}$/;

interface StagedOwner {
  baseDir: string;
  dirName: string;
  target: string;
}

/**
 * Full target paths (`<resolved root>/<dirName>`) currently between `stage` /
 * `moveOut` and `commit` / `rollBack` / `discard` in this process, plus a map
 * from staged path to its owner so `discard(staged)` releases the right mark
 * and lock. Shared across bundle copies so recovery never undoes a swap in
 * progress.
 */
const swapState = processSingleton('files.staged-swap.state', () => ({
  inFlight: new Set<string>(),
  stagedOwners: new Map<string, StagedOwner>(),
  lockContents: new Map<string, string>(),
})) as {
  inFlight: Set<string>;
  stagedOwners?: Map<string, StagedOwner>;
  lockContents?: Map<string, string>;
};

// `??=`: a state object made by an older copy of this module (a dev server's
// hot reload keeps the process singleton) has only `inFlight`.
function stagedOwners(): Map<string, StagedOwner> {
  return (swapState.stagedOwners ??= new Map());
}

/** Target path → the exact lock file contents this process wrote for it. */
function lockContents(): Map<string, string> {
  return (swapState.lockContents ??= new Map());
}

/**
 * Thrown when another live process already holds the lock for a folder name.
 * Nothing on disk has been modified when this is thrown.
 */
export class StagedSwapBusyError extends Error {
  readonly code = 'BUSY' as const;

  constructor(
    readonly dirName: string,
    readonly holderPid: number | null,
    message?: string,
  ) {
    super(
      message ??
        (holderPid !== null
          ? `Another install or removal of "${dirName}" is under way (process ${holderPid}).`
          : `Another install or removal of "${dirName}" is under way.`),
    );
    this.name = 'StagedSwapBusyError';
  }
}

/**
 * One swap, settled once. After `commit` has begun, or `rollBack` has
 * succeeded, a further `commit` or `rollBack` does nothing: a caller whose
 * `catch` rolls back can never undo a swap that was already kept.
 */
export interface Swap {
  /**
   * The new copy stays: the previous one is moved out of `.previous` in one
   * rename and then deleted. Never throws. A previous copy that cannot be
   * deleted is left in `.staging`, where the next recovery discards it.
   */
  commit(): Promise<void>;
  /** Undo: remove the new copy and put the previous one back (or leave nothing, if there was none). */
  rollBack(): Promise<void>;
}

export interface RecoverInterruptedOutcome {
  restored: string[];
  stagingRemoved: string[];
  /** Folders another live process holds the lock for: left alone, to be tried again later. */
  skippedHeld: string[];
  /** Folders whose recovery threw: logged and left as they were, so one bad folder does not stop the rest. */
  failed: string[];
}

export interface StagedSwap {
  /** Make and return a new empty folder `<root>/.staging/<dirName>-<random>`. */
  stage(dirName: string): Promise<string>;
  /** Delete a staged folder that will not be swapped in, and release its lock. Never throws. */
  discard(staged: string): Promise<void>;
  /** Move `<root>/<dirName>` (if there is one) to `<root>/.previous/<dirName>`, then rename `staged` to `<root>/<dirName>`. */
  swapIn(dirName: string, staged: string): Promise<Swap>;
  /** Move `<root>/<dirName>` to `<root>/.previous/<dirName>`. `commit` deletes it; `rollBack` puts it back. */
  moveOut(dirName: string): Promise<Swap>;
  /** Put back every copy left in `.previous` by a swap that did not finish, and delete leftover staging folders. */
  recoverInterrupted(): Promise<RecoverInterruptedOutcome>;
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.lstat(target);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return false;
    }
    throw error;
  }
}

/**
 * A folder name this helper will join under its root: one path segment, not
 * `.` or `..`, and not one of the helper's own folders.
 */
function assertSwapDirName(dirName: string): void {
  if (
    dirName === '' ||
    dirName === '.' ||
    dirName === '..' ||
    dirName === STAGING_DIR_NAME ||
    dirName === PREVIOUS_DIR_NAME ||
    dirName === LOCKS_DIR_NAME ||
    dirName.includes('/') ||
    dirName.includes('\\') ||
    dirName.includes('\0')
  ) {
    throw new Error(`Not a folder name a staged swap can use: ${JSON.stringify(dirName)}`);
  }
}

function lockPathFor(baseDir: string, dirName: string): string {
  return path.join(baseDir, LOCKS_DIR_NAME, `${dirName}.lock`);
}

type LockInspection =
  | { status: 'absent' }
  | { status: 'stale'; raw: string }
  | { status: 'reentrant'; pid: number; raw: string }
  | { status: 'held'; pid: number | null };

async function inspectSwapLock(lockPath: string): Promise<LockInspection> {
  let raw: string;
  try {
    raw = await fs.readFile(lockPath, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { status: 'absent' };
    }
    throw error;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }

  const record = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  const pid = record && typeof record.pid === 'number' && Number.isInteger(record.pid) && record.pid > 0
    ? record.pid
    : null;
  const hostname = record && typeof record.hostname === 'string' ? record.hostname : null;
  const startedAt = record && typeof record.startedAt === 'string' ? record.startedAt : null;

  if (pid === null || hostname === null || startedAt === null) {
    const mtimeMs = fileMtimeMs(lockPath);
    if (mtimeMs !== null && Date.now() - mtimeMs < CORRUPT_LOCK_SETTLE_MS) {
      return { status: 'held', pid: null };
    }
    return { status: 'stale', raw };
  }

  const lastHeartbeat = typeof record?.lastHeartbeat === 'string' ? record.lastHeartbeat : startedAt;
  const lockContent: LockFileContent = {
    pid,
    hostname,
    startedAt,
    lastHeartbeat,
    environment: 'local',
    processTitle: 'node',
    processArgv0: '',
    history: [],
  };

  const alive = pid === process.pid ? false : isPidAlive(pid);
  const looksLikeNode = alive ? pidLooksLikeNode(pid, { env: withoutWithheldEnv(process.env) }) : false;
  const decision = decideLockClaim(lockContent, {
    hostname: os.hostname(),
    pid: process.pid,
    ownRecord: false,
    pidAlive: alive,
    looksLikeNode,
    now: Date.now(),
  });

  if (decision.verdict === 'reentrant') return { status: 'reentrant', pid, raw };
  if (decision.verdict === 'stale') return { status: 'stale', raw };
  return { status: 'held', pid };
}

function readLockRawSync(lockPath: string): string | null {
  try {
    return readFileSync(lockPath, 'utf-8');
  } catch {
    return null;
  }
}

/**
 * Remove a lock file judged stale (or left by this process), under the lock
 * core's claim mutex and only if it still holds the contents that were
 * judged: two processes that both judged it stale cannot delete each other's
 * fresh claim.
 *
 * @returns true when the file is gone (removed here, or already absent).
 */
function removeJudgedLock(lockPath: string, judgedRaw: string): boolean {
  const result = removeLockUnderClaimMutex(lockPath, null, () => readLockRawSync(lockPath) === judgedRaw);
  if (result === 'removed') return true;
  return readLockRawSync(lockPath) === null;
}

/**
 * Release the lock this process took for `target`: the file is unlinked only
 * while it still holds what this process wrote, so a lock another holder has
 * since taken is never removed. The in-memory mark is cleared last, so a swap
 * that starts in this process never meets our file still on disk.
 */
async function releaseSwap(name: string, baseDir: string, dirName: string, target: string): Promise<void> {
  const lockPath = lockPathFor(baseDir, dirName);
  const ours = lockContents().get(target);
  lockContents().delete(target);
  try {
    if (ours !== undefined) {
      const onDisk = await fs.readFile(lockPath, 'utf-8').catch(() => null);
      if (onDisk === ours) {
        await fs.unlink(lockPath);
      } else if (onDisk !== null) {
        logger.warn('Staged swap lock on disk is no longer the one this process wrote; leaving it', {
          context: CONTEXT,
          swap: name,
          dirName,
        });
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      logger.debug('Could not remove staged swap lock file', {
        context: CONTEXT,
        swap: name,
        dirName,
        lockPath,
        error: getErrorMessage(error),
      });
    }
  } finally {
    swapState.inFlight.delete(target);
  }
}

/**
 * Take the swap for `target`: the in-memory mark at once (before any
 * `await`), then the lock file. On any failure the mark is cleared again and
 * nothing on disk has changed.
 *
 * @throws StagedSwapBusyError when this process or another live one holds it
 */
async function claimSwap(name: string, baseDir: string, dirName: string, target: string): Promise<void> {
  if (swapState.inFlight.has(target)) {
    throw new StagedSwapBusyError(dirName, process.pid);
  }
  swapState.inFlight.add(target);
  try {
    await acquireSwapLock(name, baseDir, dirName, target);
  } catch (error) {
    swapState.inFlight.delete(target);
    throw error;
  }
}

async function acquireSwapLock(name: string, baseDir: string, dirName: string, target: string): Promise<void> {
  const lockPath = lockPathFor(baseDir, dirName);
  await fs.mkdir(path.dirname(lockPath), { recursive: true });

  const now = new Date().toISOString();
  const data = JSON.stringify({
    pid: process.pid,
    hostname: os.hostname(),
    startedAt: now,
    lastHeartbeat: now,
    token: randomBytes(8).toString('hex'),
  }) + '\n';

  const lockLog = {
    debug: (message: string, ctx?: Record<string, unknown>) =>
      logger.debug(message, { context: CONTEXT, swap: name, dirName, ...ctx }),
    info: (message: string, ctx?: Record<string, unknown>) =>
      logger.info(message, { context: CONTEXT, swap: name, dirName, ...ctx }),
    warn: (message: string, ctx?: Record<string, unknown>) =>
      logger.warn(message, { context: CONTEXT, swap: name, dirName, ...ctx }),
    error: (message: string, ctx?: Record<string, unknown>) =>
      logger.error(message, { context: CONTEXT, swap: name, dirName, ...ctx }),
  };

  if (createFileExclusive(lockPath, data, lockLog)) {
    lockContents().set(target, data);
    return;
  }

  const existing = await inspectSwapLock(lockPath);
  if (existing.status === 'held') {
    throw new StagedSwapBusyError(dirName, existing.pid);
  }
  if (existing.status !== 'absent') {
    // `reentrant`: a file with our process id that no swap in this process
    // holds (the caller took the in-memory mark first) is a leftover.
    logger.debug('Removing a staged swap lock nobody holds', {
      context: CONTEXT,
      swap: name,
      dirName,
      status: existing.status,
    });
    if (!removeJudgedLock(lockPath, existing.raw)) {
      throw new StagedSwapBusyError(dirName, null);
    }
  }

  if (!createFileExclusive(lockPath, data, lockLog)) {
    const raced = await inspectSwapLock(lockPath).catch(() => null);
    throw new StagedSwapBusyError(dirName, raced?.status === 'held' ? raced.pid : null);
  }
  lockContents().set(target, data);
}

interface SettleParts {
  name: string;
  dirName: string;
  baseDir: string;
  target: string;
  previousDir: string;
  /** Whether `previousDir` holds a copy to delete on commit and put back on roll back. */
  hasPrevious: boolean;
}

/**
 * The `commit` / `rollBack` pair of one swap or one move out.
 *
 * `commit` never deletes inside `.previous`: a recursive delete that stops
 * part way (an error, or the process ending) would leave a partial copy there,
 * and recovery puts back whatever `.previous` holds. It renames the previous
 * copy into `.staging` first, which is one step, and deletes it there.
 */
function settleSwap(parts: SettleParts): Swap {
  const { name, dirName, baseDir, target, previousDir, hasPrevious } = parts;
  let settled = false;

  const releaseAll = (): Promise<void> => releaseSwap(name, baseDir, dirName, target);

  return {
    async commit(): Promise<void> {
      if (settled) {
        logger.debug('Staged swap already settled; commit does nothing', { context: CONTEXT, swap: name, dirName });
        return;
      }
      settled = true;
      try {
        if (hasPrevious) {
          const doomed = path.join(
            baseDir,
            STAGING_DIR_NAME,
            `${dirName}-${randomBytes(6).toString('hex')}`,
          );
          let toDelete = doomed;
          try {
            await fs.mkdir(path.dirname(doomed), { recursive: true });
            await fs.rename(previousDir, doomed);
          } catch (error) {
            if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
              toDelete = '';
            } else {
              // Could not move it aside: delete it where it is, so the next
              // recovery does not put the old copy back over the kept one.
              toDelete = previousDir;
              logger.warn('Could not move the previous copy aside on commit; deleting it in place', {
                context: CONTEXT,
                swap: name,
                dirName,
                error: getErrorMessage(error),
              });
            }
          }
          if (toDelete) {
            await fs.rm(toDelete, { recursive: true, force: true }).catch((error) => {
              logger.warn('Could not delete the previous copy after a committed swap', {
                context: CONTEXT,
                swap: name,
                dirName,
                leftAt: toDelete,
                error: getErrorMessage(error),
              });
            });
          }
        }
        logger.debug('Committed staged swap', { context: CONTEXT, swap: name, dirName });
      } finally {
        await releaseAll();
      }
    },

    async rollBack(): Promise<void> {
      if (settled) {
        logger.debug('Staged swap already settled; roll back does nothing', { context: CONTEXT, swap: name, dirName });
        return;
      }
      const attempt = async (): Promise<void> => {
        await fs.rm(target, { recursive: true, force: true });
        if (hasPrevious) {
          await fs.rename(previousDir, target);
        }
      };
      try {
        try {
          await attempt();
        } catch (firstError) {
          logger.warn('Staged swap rollback failed; trying once more', {
            context: CONTEXT,
            swap: name,
            dirName,
            error: getErrorMessage(firstError),
          });
          await attempt();
        }
        settled = true;
        logger.debug('Rolled back staged swap', {
          context: CONTEXT,
          swap: name,
          dirName,
          restoredPrevious: hasPrevious,
        });
      } finally {
        await releaseAll();
      }
    },
  };
}

/**
 * Create a staged-swap helper for folders living under `root()`.
 * `name` identifies the owner in logs (for example `'plugins'` or `'themes'`).
 *
 * Callers serialise swaps within one process (the plugin installer's install
 * queue, the themes' `themes.install` lock), and the per-folder lock file
 * under `<root>/.locks/<dirName>.lock` keeps two processes working in the same
 * root apart.
 */
export function createStagedSwap(name: string, root: () => string): StagedSwap {
  return {
    async stage(dirName: string): Promise<string> {
      assertSwapDirName(dirName);
      const baseDir = path.resolve(root());
      const target = path.join(baseDir, dirName);
      await claimSwap(name, baseDir, dirName, target);
      try {
        const staged = path.join(baseDir, STAGING_DIR_NAME, `${dirName}-${randomBytes(6).toString('hex')}`);
        await fs.mkdir(staged, { recursive: true });
        stagedOwners().set(staged, { baseDir, dirName, target });
        logger.debug('Created staging folder', { context: CONTEXT, swap: name, dirName, staged });
        return staged;
      } catch (error) {
        await releaseSwap(name, baseDir, dirName, target);
        throw error;
      }
    },

    async discard(staged: string): Promise<void> {
      // Only a staged folder this process still holds releases a lock. After a
      // failed `swapIn` the lock is already released (and may be another
      // holder's by now), so the folder is deleted and nothing else.
      const owner = stagedOwners().get(staged);
      stagedOwners().delete(staged);
      try {
        await fs.rm(staged, { recursive: true, force: true }).catch((error) => {
          logger.debug('Could not remove staging folder', {
            context: CONTEXT,
            swap: name,
            staged,
            error: getErrorMessage(error),
          });
        });
      } finally {
        if (owner) {
          await releaseSwap(name, owner.baseDir, owner.dirName, owner.target);
        }
      }
    },

    async swapIn(dirName: string, staged: string): Promise<Swap> {
      assertSwapDirName(dirName);
      const baseDir = path.resolve(root());
      const target = path.join(baseDir, dirName);
      const previousDir = path.join(baseDir, PREVIOUS_DIR_NAME, dirName);

      stagedOwners().delete(staged);
      swapState.inFlight.add(target);
      let movedPrevious = false;
      try {
        const hadInstalled = await pathExists(target);
        let hasPrevious = hadInstalled;
        if (hadInstalled) {
          await fs.mkdir(path.dirname(previousDir), { recursive: true });
          await fs.rm(previousDir, { recursive: true, force: true });
          await fs.rename(target, previousDir);
          movedPrevious = true;
        } else if (await pathExists(previousDir)) {
          // Nothing installed, but an interrupted swap left its old copy in
          // `.previous`. It is this swap's previous copy now: deleted on
          // commit, put back on roll back. Left alone, the next recovery
          // would put it back over the copy being installed here.
          hasPrevious = true;
          logger.debug('Adopting the previous copy an interrupted swap left', {
            context: CONTEXT,
            swap: name,
            dirName,
          });
        }
        await fs.rename(staged, target);
        logger.debug('Swapped staged folder into place', {
          context: CONTEXT,
          swap: name,
          dirName,
          hadPrevious: hasPrevious,
        });

        return settleSwap({ name, dirName, baseDir, target, previousDir, hasPrevious });
      } catch (error) {
        if (movedPrevious) {
          await fs.rename(previousDir, target).catch((restoreError) => {
            logger.warn('Could not restore previous folder after failed swap rename', {
              context: CONTEXT,
              swap: name,
              dirName,
              error: getErrorMessage(restoreError),
            });
          });
        }
        await releaseSwap(name, baseDir, dirName, target);
        throw error;
      }
    },

    async moveOut(dirName: string): Promise<Swap> {
      assertSwapDirName(dirName);
      const baseDir = path.resolve(root());
      const target = path.join(baseDir, dirName);
      const previousDir = path.join(baseDir, PREVIOUS_DIR_NAME, dirName);

      await claimSwap(name, baseDir, dirName, target);
      try {
        // Throws when there is nothing to move, before `.previous` is touched:
        // after an interrupted swap the copy there may be the only one.
        await fs.stat(target);
        await fs.mkdir(path.dirname(previousDir), { recursive: true });
        await fs.rm(previousDir, { recursive: true, force: true });
        await fs.rename(target, previousDir);
        logger.debug('Moved folder aside for removal', {
          context: CONTEXT,
          swap: name,
          dirName,
        });

        return settleSwap({ name, dirName, baseDir, target, previousDir, hasPrevious: true });
      } catch (error) {
        await releaseSwap(name, baseDir, dirName, target);
        throw error;
      }
    },

    async recoverInterrupted(): Promise<RecoverInterruptedOutcome> {
      const outcome: RecoverInterruptedOutcome = {
        restored: [],
        stagingRemoved: [],
        skippedHeld: [],
        failed: [],
      };

      if (isJobChild()) {
        logger.debug('Skipping interrupted-swap recovery in the job child', {
          context: CONTEXT,
          swap: name,
        });
        return outcome;
      }

      const baseDir = path.resolve(root());
      const previousRoot = path.join(baseDir, PREVIOUS_DIR_NAME);
      const stagingRoot = path.join(baseDir, STAGING_DIR_NAME);
      const locksRoot = path.join(baseDir, LOCKS_DIR_NAME);

      /** A folder's entries, or none when it is missing or cannot be read (logged). */
      const list = async (dir: string): Promise<string[]> => {
        try {
          return await fs.readdir(dir);
        } catch (error) {
          if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
            logger.warn('Could not read a staged swap folder during recovery', {
              context: CONTEXT,
              swap: name,
              dir,
              error: getErrorMessage(error),
            });
          }
          return [];
        }
      };
      const stagedNameOf = (entry: string): string | null => STAGING_ENTRY.exec(entry)?.[1] ?? null;

      // The folders with something left behind. Each is recovered under its
      // own mark and lock, taken here: nothing below acts on what a folder
      // looked like before a wait.
      const names = new Set<string>(await list(previousRoot));
      for (const entry of await list(stagingRoot)) {
        const stagedName = stagedNameOf(entry);
        if (stagedName) names.add(stagedName);
      }

      // One wait for the whole call, ended by the clock or by the number of
      // polls, whichever comes first: a slow process probe shortens the
      // polling, it does not lengthen the wait.
      const deadline = Date.now() + RECOVERY_WAIT_MAX_MS;
      let pollsLeft = Math.ceil(RECOVERY_WAIT_MAX_MS / RECOVERY_WAIT_POLL_MS);

      const claimForRecovery = async (dirName: string, target: string): Promise<'claimed' | 'in-flight' | 'held'> => {
        for (;;) {
          // A swap in this process settles itself.
          if (swapState.inFlight.has(target)) return 'in-flight';
          try {
            await claimSwap(name, baseDir, dirName, target);
            return 'claimed';
          } catch (error) {
            if (!(error instanceof StagedSwapBusyError)) throw error;
          }
          const left = deadline - Date.now();
          if (left <= 0 || pollsLeft <= 0) return 'held';
          pollsLeft--;
          await sleep(Math.min(RECOVERY_WAIT_POLL_MS, left));
        }
      };

      for (const dirName of [...names].sort()) {
        const target = path.join(baseDir, dirName);
        try {
          assertSwapDirName(dirName);
          const claim = await claimForRecovery(dirName, target);
          if (claim === 'in-flight') {
            logger.debug('Folder belongs to a swap in progress in this process; leaving it', {
              context: CONTEXT,
              swap: name,
              dirName,
            });
            continue;
          }
          if (claim === 'held') {
            outcome.skippedHeld.push(dirName);
            logger.debug('Swap lock still held by another process; skipping recovery for folder', {
              context: CONTEXT,
              swap: name,
              dirName,
            });
            continue;
          }
          try {
            // Read again under the lock: the swap that held it may have
            // finished, and then there is nothing to put back.
            const prevPath = path.join(previousRoot, dirName);
            if (await pathExists(prevPath)) {
              logger.warn('Restoring a folder whose swap was interrupted', {
                context: CONTEXT,
                swap: name,
                dirName,
              });
              await fs.rm(target, { recursive: true, force: true });
              await fs.rename(prevPath, target);
              outcome.restored.push(dirName);
            }
            for (const entry of await list(stagingRoot)) {
              if (stagedNameOf(entry) !== dirName) continue;
              await fs.rm(path.join(stagingRoot, entry), { recursive: true, force: true });
              outcome.stagingRemoved.push(entry);
            }
          } finally {
            await releaseSwap(name, baseDir, dirName, target);
          }
        } catch (error) {
          outcome.failed.push(dirName);
          logger.warn('Could not recover an interrupted staged swap; leaving the folder as it is', {
            context: CONTEXT,
            swap: name,
            dirName,
            error: getErrorMessage(error),
          });
        }
      }

      // Staging entries with no folder name in them are nobody's.
      for (const entry of await list(stagingRoot)) {
        if (stagedNameOf(entry)) continue;
        try {
          await fs.rm(path.join(stagingRoot, entry), { recursive: true, force: true });
          outcome.stagingRemoved.push(entry);
        } catch (error) {
          logger.warn('Could not remove a leftover staging entry', {
            context: CONTEXT,
            swap: name,
            entry,
            error: getErrorMessage(error),
          });
        }
      }

      // Lock files nobody holds, for folders with nothing left to recover,
      // plus settled temp files left behind if a process died inside
      // `createFileExclusive`. `.lock.claim` files are left alone: the lock
      // core breaks an abandoned claim mutex itself on the next claim
      // (`breakAbandonedClaimMutex`), and removing one here could remove a
      // live mutex.
      const lockTempFile = /^.+\.lock\.\d+\.[0-9a-f]{8}\.tmp$/;
      for (const file of await list(locksRoot)) {
        if (file.endsWith('.lock.claim')) continue;
        if (lockTempFile.test(file)) {
          const tempPath = path.join(locksRoot, file);
          const mtimeMs = fileMtimeMs(tempPath);
          if (mtimeMs === null || Date.now() - mtimeMs <= CORRUPT_LOCK_SETTLE_MS) continue;
          try {
            await fs.unlink(tempPath);
            logger.debug('Removed settled swap lock temp file', {
              context: CONTEXT,
              swap: name,
              tempPath,
            });
          } catch (error) {
            logger.debug('Could not remove settled swap lock temp file', {
              context: CONTEXT,
              swap: name,
              tempPath,
              error: getErrorMessage(error),
            });
          }
          continue;
        }
        if (!file.endsWith('.lock')) continue;
        const dirName = file.slice(0, -'.lock'.length);
        const target = path.join(baseDir, dirName);
        const lockPath = path.join(locksRoot, file);
        try {
          const inspected = await inspectSwapLock(lockPath);
          if (inspected.status !== 'stale' && inspected.status !== 'reentrant') continue;
          // Checked after the read, with no wait before the removal: a swap
          // that started in this process meanwhile holds this file.
          if (swapState.inFlight.has(target)) continue;
          removeJudgedLock(lockPath, inspected.raw);
        } catch (error) {
          logger.debug('Could not check a staged swap lock file', {
            context: CONTEXT,
            swap: name,
            lockPath,
            error: getErrorMessage(error),
          });
        }
      }

      if (
        outcome.restored.length > 0 ||
        outcome.stagingRemoved.length > 0 ||
        outcome.skippedHeld.length > 0 ||
        outcome.failed.length > 0
      ) {
        logger.info('Recovered interrupted staged swaps', {
          context: CONTEXT,
          swap: name,
          ...outcome,
        });
      } else {
        logger.debug('No interrupted staged swaps to recover', {
          context: CONTEXT,
          swap: name,
        });
      }

      return outcome;
    },
  };
}
