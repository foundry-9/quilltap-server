/**
 * Staged folder swap: stage a new copy beside the working copy, swap it in by
 * rename, commit by moving the previous copy out of `.previous` and deleting
 * it, roll back on failure, and recover any swap a previous run did not finish.
 *
 * The one implementation of `.staging` / `.previous` folder swaps across
 * plugins and themes (S15.P9).
 *
 * Server-only: touches the disk. Imports only Node built-ins, the logger,
 * `processSingleton`, `lib/error-utils` and `lib/process/runtime` so the CLI's
 * theme engine bundle can carry it too.
 *
 * @module files/staged-swap
 */

import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getErrorMessage } from '@/lib/error-utils';
import { logger } from '@/lib/logger';
import { isJobChild } from '@/lib/process/runtime';
import { processSingleton } from '@/lib/utils/process-singleton';

const CONTEXT = 'files:staged-swap';
const STAGING_DIR_NAME = '.staging';
const PREVIOUS_DIR_NAME = '.previous';

/**
 * Full target paths (`<resolved root>/<dirName>`) currently between `swapIn`
 * and `commit` / `rollBack` in this process. Shared across bundle copies so
 * recovery never undoes a swap in progress.
 */
const swapState = processSingleton('files.staged-swap.state', () => ({
  inFlight: new Set<string>(),
}));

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

export interface StagedSwap {
  /** Make and return a new empty folder `<root>/.staging/<dirName>-<random>`. */
  stage(dirName: string): Promise<string>;
  /** Delete a staged folder that will not be swapped in. Never throws. */
  discard(staged: string): Promise<void>;
  /** Move `<root>/<dirName>` (if there is one) to `<root>/.previous/<dirName>`, then rename `staged` to `<root>/<dirName>`. */
  swapIn(dirName: string, staged: string): Promise<Swap>;
  /** Move `<root>/<dirName>` to `<root>/.previous/<dirName>`. `commit` deletes it; `rollBack` puts it back. */
  moveOut(dirName: string): Promise<Swap>;
  /** Put back every copy left in `.previous` by a swap that did not finish, and delete leftover staging folders. */
  recoverInterrupted(): Promise<{ restored: string[]; stagingRemoved: string[] }>;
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
    dirName.includes('/') ||
    dirName.includes('\\') ||
    dirName.includes('\0')
  ) {
    throw new Error(`Not a folder name a staged swap can use: ${JSON.stringify(dirName)}`);
  }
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
        swapState.inFlight.delete(target);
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
        swapState.inFlight.delete(target);
      }
    },
  };
}

/**
 * Create a staged-swap helper for folders living under `root()`.
 * `name` identifies the owner in logs (for example `'plugins'` or `'themes'`).
 *
 * The caller serialises swaps of one folder name (the plugin installer's
 * install queue, the themes' install lock): two swaps of one name at once
 * would share one `.previous` copy. The in-flight marks are per process, so a
 * second process working in the same root is not covered.
 */
export function createStagedSwap(name: string, root: () => string): StagedSwap {
  return {
    async stage(dirName: string): Promise<string> {
      assertSwapDirName(dirName);
      const baseDir = path.resolve(root());
      const staged = path.join(baseDir, STAGING_DIR_NAME, `${dirName}-${randomBytes(6).toString('hex')}`);
      await fs.mkdir(staged, { recursive: true });
      logger.debug('Created staging folder', { context: CONTEXT, swap: name, dirName, staged });
      return staged;
    },

    async discard(staged: string): Promise<void> {
      await fs.rm(staged, { recursive: true, force: true }).catch((error) => {
        logger.debug('Could not remove staging folder', {
          context: CONTEXT,
          swap: name,
          staged,
          error: getErrorMessage(error),
        });
      });
    },

    async swapIn(dirName: string, staged: string): Promise<Swap> {
      assertSwapDirName(dirName);
      const baseDir = path.resolve(root());
      const target = path.join(baseDir, dirName);
      const previousDir = path.join(baseDir, PREVIOUS_DIR_NAME, dirName);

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
        throw error;
      }
    },

    async moveOut(dirName: string): Promise<Swap> {
      assertSwapDirName(dirName);
      const baseDir = path.resolve(root());
      const target = path.join(baseDir, dirName);
      const previousDir = path.join(baseDir, PREVIOUS_DIR_NAME, dirName);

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
        throw error;
      }
    },

    async recoverInterrupted(): Promise<{ restored: string[]; stagingRemoved: string[] }> {
      const outcome = { restored: [] as string[], stagingRemoved: [] as string[] };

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

      const previousEntries = await fs.readdir(previousRoot).catch(() => [] as string[]);
      for (const dirName of previousEntries) {
        const target = path.join(baseDir, dirName);
        if (swapState.inFlight.has(target)) {
          logger.debug('Previous copy belongs to a swap in progress; leaving it', {
            context: CONTEXT,
            swap: name,
            dirName,
          });
          continue;
        }
        logger.warn('Restoring a folder whose swap was interrupted', {
          context: CONTEXT,
          swap: name,
          dirName,
        });
        await fs.rm(target, { recursive: true, force: true });
        await fs.rename(path.join(previousRoot, dirName), target);
        outcome.restored.push(dirName);
      }

      const stagingEntries = await fs.readdir(stagingRoot).catch(() => [] as string[]);
      for (const entry of stagingEntries) {
        const owned = [...swapState.inFlight].some(
          (inFlightTarget) =>
            path.dirname(inFlightTarget) === baseDir &&
            entry.startsWith(`${path.basename(inFlightTarget)}-`),
        );
        if (owned) continue;
        await fs.rm(path.join(stagingRoot, entry), { recursive: true, force: true });
        outcome.stagingRemoved.push(entry);
      }

      if (outcome.restored.length > 0 || outcome.stagingRemoved.length > 0) {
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
