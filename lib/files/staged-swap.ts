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
 * `rollBack` or `discard`. Liveness of another process's lock is judged with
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
}));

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
  skippedHeld: string[];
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
  return fs.access(target).then(() => true).catch(() => false);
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
  | { status: 'stale' }
  | { status: 'reentrant'; pid: number }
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
    return { status: 'stale' };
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

  if (decision.verdict === 'reentrant') return { status: 'reentrant', pid };
  if (decision.verdict === 'stale') return { status: 'stale' };
  return { status: 'held', pid };
}

async function releaseSwapLock(name: string, baseDir: string, dirName: string): Promise<void> {
  const lockPath = lockPathFor(baseDir, dirName);
  try {
    await fs.unlink(lockPath);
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
  }
}

async function acquireSwapLock(name: string, baseDir: string, dirName: string): Promise<void> {
  const lockPath = lockPathFor(baseDir, dirName);
  await fs.mkdir(path.dirname(lockPath), { recursive: true });

  const now = new Date().toISOString();
  const data = JSON.stringify({
    pid: process.pid,
    hostname: os.hostname(),
    startedAt: now,
    lastHeartbeat: now,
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
    return;
  }

  const existing = await inspectSwapLock(lockPath);
  if (existing.status === 'held') {
    throw new StagedSwapBusyError(dirName, existing.pid);
  }
  if (existing.status === 'reentrant') {
    logger.debug('Taking over leftover staged swap lock from this process', {
      context: CONTEXT,
      swap: name,
      dirName,
      pid: existing.pid,
    });
  } else if (existing.status === 'stale') {
    logger.debug('Removing stale staged swap lock', {
      context: CONTEXT,
      swap: name,
      dirName,
    });
  }

  if (existing.status !== 'absent') {
    await fs.unlink(lockPath).catch((error) => {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
    });
  }

  if (!createFileExclusive(lockPath, data, lockLog)) {
    const raced = await inspectSwapLock(lockPath);
    throw new StagedSwapBusyError(dirName, raced.status === 'held' ? raced.pid : null);
  }
}

function ownerForStagedPath(staged: string): StagedOwner | null {
  const known = swapState.stagedOwners.get(staged);
  if (known) {
    swapState.stagedOwners.delete(staged);
    return known;
  }
  const resolved = path.resolve(staged);
  const stagingParent = path.dirname(resolved);
  if (path.basename(stagingParent) !== STAGING_DIR_NAME) return null;
  const match = /^(.+)-[0-9a-f]{12}$/.exec(path.basename(resolved));
  if (!match) return null;
  const baseDir = path.dirname(stagingParent);
  const dirName = match[1];
  return { baseDir, dirName, target: path.join(baseDir, dirName) };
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

  const releaseAll = async (): Promise<void> => {
    swapState.inFlight.delete(target);
    await releaseSwapLock(name, baseDir, dirName);
  };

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
      await acquireSwapLock(name, baseDir, dirName);
      swapState.inFlight.add(target);
      try {
        const staged = path.join(baseDir, STAGING_DIR_NAME, `${dirName}-${randomBytes(6).toString('hex')}`);
        await fs.mkdir(staged, { recursive: true });
        swapState.stagedOwners.set(staged, { baseDir, dirName, target });
        logger.debug('Created staging folder', { context: CONTEXT, swap: name, dirName, staged });
        return staged;
      } catch (error) {
        swapState.inFlight.delete(target);
        await releaseSwapLock(name, baseDir, dirName);
        throw error;
      }
    },

    async discard(staged: string): Promise<void> {
      const owner = ownerForStagedPath(staged);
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
          swapState.inFlight.delete(owner.target);
          await releaseSwapLock(name, owner.baseDir, owner.dirName);
        }
      }
    },

    async swapIn(dirName: string, staged: string): Promise<Swap> {
      assertSwapDirName(dirName);
      const baseDir = path.resolve(root());
      const target = path.join(baseDir, dirName);
      const previousDir = path.join(baseDir, PREVIOUS_DIR_NAME, dirName);

      swapState.stagedOwners.delete(staged);
      swapState.inFlight.add(target);
      let movedPrevious = false;
      try {
        const hadPrevious = await pathExists(target);
        if (hadPrevious) {
          await fs.mkdir(path.dirname(previousDir), { recursive: true });
          await fs.rm(previousDir, { recursive: true, force: true });
          await fs.rename(target, previousDir);
          movedPrevious = true;
        }
        await fs.rename(staged, target);
        logger.debug('Swapped staged folder into place', {
          context: CONTEXT,
          swap: name,
          dirName,
          hadPrevious,
        });

        return settleSwap({ name, dirName, baseDir, target, previousDir, hasPrevious: hadPrevious });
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
        swapState.inFlight.delete(target);
        await releaseSwapLock(name, baseDir, dirName);
        throw error;
      }
    },

    async moveOut(dirName: string): Promise<Swap> {
      assertSwapDirName(dirName);
      const baseDir = path.resolve(root());
      const target = path.join(baseDir, dirName);
      const previousDir = path.join(baseDir, PREVIOUS_DIR_NAME, dirName);

      await acquireSwapLock(name, baseDir, dirName);
      swapState.inFlight.add(target);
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
        swapState.inFlight.delete(target);
        await releaseSwapLock(name, baseDir, dirName);
        throw error;
      }
    },

    async recoverInterrupted(): Promise<RecoverInterruptedOutcome> {
      const outcome: RecoverInterruptedOutcome = {
        restored: [],
        stagingRemoved: [],
        skippedHeld: [],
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

      let remainingWaitMs = RECOVERY_WAIT_MAX_MS;
      const skippedHeldSet = new Set<string>();
      const decidedNames = new Map<string, 'in-flight' | 'free' | 'released' | 'held'>();

      const checkFolderLock = async (dirName: string): Promise<'in-flight' | 'free' | 'released' | 'held'> => {
        const cached = decidedNames.get(dirName);
        if (cached) return cached;

        const target = path.join(baseDir, dirName);
        if (swapState.inFlight.has(target)) {
          decidedNames.set(dirName, 'in-flight');
          return 'in-flight';
        }

        const lp = lockPathFor(baseDir, dirName);
        let inspected = await inspectSwapLock(lp);
        if (inspected.status === 'absent') {
          decidedNames.set(dirName, 'free');
          return 'free';
        }
        if (inspected.status === 'stale' || inspected.status === 'reentrant') {
          await releaseSwapLock(name, baseDir, dirName);
          decidedNames.set(dirName, 'free');
          return 'free';
        }

        // Held by another live process: wait within the shared 2-second budget.
        while (remainingWaitMs > 0) {
          const step = Math.min(RECOVERY_WAIT_POLL_MS, remainingWaitMs);
          await sleep(step);
          remainingWaitMs -= step;
          inspected = await inspectSwapLock(lp);
          if (inspected.status === 'absent') {
            decidedNames.set(dirName, 'released');
            return 'released';
          }
          if (inspected.status === 'stale' || inspected.status === 'reentrant') {
            await releaseSwapLock(name, baseDir, dirName);
            decidedNames.set(dirName, 'free');
            return 'free';
          }
        }

        skippedHeldSet.add(dirName);
        decidedNames.set(dirName, 'held');
        logger.debug('Swap lock still held by another process; skipping recovery for folder', {
          context: CONTEXT,
          swap: name,
          dirName,
          holderPid: inspected.pid,
        });
        return 'held';
      };

      const previousEntries = await fs.readdir(previousRoot).catch(() => [] as string[]);
      for (const dirName of previousEntries) {
        const status = await checkFolderLock(dirName);
        if (status === 'in-flight' || status === 'held') {
          logger.debug('Previous copy belongs to a swap in progress; leaving it', {
            context: CONTEXT,
            swap: name,
            dirName,
          });
          continue;
        }
        const prevPath = path.join(previousRoot, dirName);
        if (status === 'released' && !(await pathExists(prevPath))) {
          continue;
        }
        const target = path.join(baseDir, dirName);
        logger.warn('Restoring a folder whose swap was interrupted', {
          context: CONTEXT,
          swap: name,
          dirName,
        });
        await fs.rm(target, { recursive: true, force: true });
        await fs.rename(prevPath, target);
        outcome.restored.push(dirName);
      }

      const stagingEntries = await fs.readdir(stagingRoot).catch(() => [] as string[]);
      for (const entry of stagingEntries) {
        const match = /^(.+)-[0-9a-f]{12}$/.exec(entry);
        const dirName = match ? match[1] : null;
        if (dirName) {
          const status = await checkFolderLock(dirName);
          if (status === 'in-flight' || status === 'held') continue;
          const entryPath = path.join(stagingRoot, entry);
          if (status === 'released' && !(await pathExists(entryPath))) continue;
          await fs.rm(entryPath, { recursive: true, force: true });
          outcome.stagingRemoved.push(entry);
        } else {
          const owned = [...swapState.inFlight].some(
            (inFlightTarget) =>
              path.dirname(inFlightTarget) === baseDir &&
              entry.startsWith(`${path.basename(inFlightTarget)}-`),
          );
          if (owned) continue;
          await fs.rm(path.join(stagingRoot, entry), { recursive: true, force: true });
          outcome.stagingRemoved.push(entry);
        }
      }

      // Clean up any stale .locks entries that have nothing left in .previous or .staging.
      const lockFiles = await fs.readdir(locksRoot).catch(() => [] as string[]);
      for (const file of lockFiles) {
        if (!file.endsWith('.lock')) continue;
        const dirName = file.slice(0, -'.lock'.length);
        if (decidedNames.has(dirName)) continue;
        if (swapState.inFlight.has(path.join(baseDir, dirName))) continue;
        const inspected = await inspectSwapLock(path.join(locksRoot, file)).catch(() => null);
        if (inspected && (inspected.status === 'stale' || inspected.status === 'reentrant')) {
          await releaseSwapLock(name, baseDir, dirName);
        }
      }

      outcome.skippedHeld = [...skippedHeldSet];

      if (outcome.restored.length > 0 || outcome.stagingRemoved.length > 0 || outcome.skippedHeld.length > 0) {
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
