/**
 * When the instance lock refuses this process.
 *
 * The lock is taken in three places — start-up (`claimInstanceLockForStartup`,
 * before anything opens a database file), the migration layer's connection
 * (`migrations/lib/database-utils.ts`) and the SQLite backend's `connect()`,
 * the last two through {@link acquireInstanceLockOrReport} — and a refusal
 * from any of them is reported here, once, the same way: logged, and handed to
 * the startup state, which is what puts the "Database In Use" screen up
 * instead of a generic start-up failure.
 *
 * Only a `held` lock has a holder. For an `unreadable` or `incomplete` lock
 * file the error's holder fields are placeholders (PID 0, an "unknown" host),
 * so the log and the screen carry the error's own kind and message instead of
 * naming a holder that does not exist.
 *
 * @module startup/instance-lock-conflict
 */

import { logger } from '@/lib/logger';
import { getInstanceLockPath } from '@/lib/paths';
import { startupState } from '@/lib/startup/startup-state';
import {
  acquireInstanceLock,
  CORRUPT_LOCK_SETTLE_MS,
  InstanceLockError,
} from '@/lib/database/backends/sqlite/instance-lock';

const log = logger.child({ module: 'instance-lock-conflict' });

/**
 * Log an instance-lock refusal and record it for the lock-conflict screen.
 * Never throws: the caller rethrows or stops start-up as it sees fit.
 *
 * @param refused what the lock refused, as it reads after "Cannot …":
 *   `'start'`, `'run migrations'`, `'open the database'`
 */
export function reportInstanceLockConflict(error: InstanceLockError, refused: string): void {
  if (error.kind === 'held') {
    log.error(`Cannot ${refused}: another instance holds the database lock`, {
      kind: error.kind,
      conflictPid: error.lockInfo.pid,
      conflictHostname: error.lockInfo.hostname,
      conflictStartedAt: error.lockInfo.startedAt,
      conflictEnvironment: error.lockInfo.environment,
      lockPath: error.lockPath,
    });
  } else {
    log.error(`Cannot ${refused}: the instance lock file is ${error.kind}`, {
      kind: error.kind,
      message: error.message,
      lockPath: error.lockPath,
    });
  }

  try {
    startupState.setInstanceLockConflict({
      kind: error.kind,
      message: error.message,
      pid: error.lockInfo.pid,
      hostname: error.lockInfo.hostname,
      environment: error.lockInfo.environment,
      startedAt: error.lockInfo.startedAt,
      lockPath: error.lockPath,
    });
  } catch (stateError) {
    // The startup state is a plain in-process object; this is belt and braces.
    log.debug('Could not record the instance-lock conflict in the startup state', {
      error: stateError instanceof Error ? stateError.message : String(stateError),
    });
  }
}

/**
 * Take the instance lock, or report the refusal and rethrow it. What the
 * migration layer's connection and the SQLite backend's `connect()` do before
 * they open a database; any error that is not a lock refusal passes through
 * unreported.
 *
 * @param refused what a refusal stops, as it reads after "Cannot …"
 * @throws {InstanceLockError} when the lock refuses this process
 */
export function acquireInstanceLockOrReport(lockPath: string, refused: string): void {
  try {
    acquireInstanceLock(lockPath);
  } catch (error) {
    if (error instanceof InstanceLockError) {
      reportInstanceLockConflict(error, refused);
    } else {
      log.debug('Instance lock acquisition failed for a reason other than a refusal', {
        lockPath,
        refused,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    throw error;
  }
}

const INCOMPLETE_LOCK_RETRY_MS = 1_000;

/**
 * How long start-up waits on a lock file caught half-written (kind
 * `incomplete`) before it reports one. Such a file either fills in as another
 * process finishes writing it (then held, and reported) or, once it has sat
 * untouched past the lock's settle window (`CORRUPT_LOCK_SETTLE_MS`), is a
 * crash's leftover the next attempt claims — so the wait is that window plus
 * one retry. The migration layer's retries used to ride this out on a cold
 * start; start-up claiming first must too.
 */
export const INCOMPLETE_LOCK_WAIT_MS = CORRUPT_LOCK_SETTLE_MS + INCOMPLETE_LOCK_RETRY_MS;

/**
 * Take the instance lock at the start of start-up, before anything opens or
 * rewrites a database file (encryption conversion, the version guard, the
 * daily optimize, migrations). Re-entrant: the migration layer and the backend
 * re-claim the same lock later.
 *
 * Resolves false when the lock refuses — the conflict is reported and start-up
 * should stop and leave the server up, so the lock-conflict screen can show.
 * A half-written lock file is waited on first ({@link INCOMPLETE_LOCK_WAIT_MS}).
 * Any other failure rejects, to start-up's fatal-error path.
 */
export async function claimInstanceLockForStartup(
  { waitMs = INCOMPLETE_LOCK_WAIT_MS, retryMs = INCOMPLETE_LOCK_RETRY_MS } = {},
): Promise<boolean> {
  const lockPath = getInstanceLockPath();
  const deadline = Date.now() + waitMs;

  for (;;) {
    try {
      acquireInstanceLock(lockPath);
      log.debug('Instance lock claimed for start-up', { lockPath });
      return true;
    } catch (error) {
      if (!(error instanceof InstanceLockError)) throw error;

      if (error.kind === 'incomplete' && Date.now() < deadline) {
        log.debug('Instance lock file is half-written; waiting before trying again', {
          lockPath,
          retryMs,
          remainingMs: deadline - Date.now(),
        });
        await new Promise((resolve) => setTimeout(resolve, retryMs));
        continue;
      }

      reportInstanceLockConflict(error, 'start');
      return false;
    }
  }
}
