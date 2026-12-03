/**
 * The teardown start-up registers the moment it claims the instance lock.
 *
 * Start-up holds the lock from before the encryption conversion, the daily
 * optimize and the migrations until the SQLite backend connects and registers
 * its own teardown (`backend.ts`, `closeAll`). A stop signal, a fatal error, a
 * lost lock or a start-up failure in that window — a long migration after an
 * upgrade is exactly that window — used to find no teardown registered, and
 * the process exited with the lock file in place and the migration
 * connection open. This provisional teardown closes the migration connection
 * and releases the lock; the backend's registration replaces it when it
 * connects (`lib/process-lifecycle.ts`). It never displaces a teardown already
 * there: start-up runs again after an unlock, in a process whose backend may
 * have registered its own.
 *
 * @module startup/startup-teardown
 */

import { logger } from '@/lib/logger';
import { closeSQLite } from '@/migrations/lib/database-utils';
import {
  registerInstanceLockShutdownHandler,
  releaseActiveInstanceLock,
} from '@/lib/database/backends/sqlite/instance-lock';
import {
  installProcessLifecycleHandlers,
  registerProvisionalDatabaseTeardown,
  tearDownAndExit,
} from '@/lib/process-lifecycle';

const log = logger.child({ module: 'startup-teardown' });

/**
 * Close what start-up holds: the migration layer's connection, then the
 * instance lock. Never throws, so the lock is released whatever the close did.
 */
function closeStartupHoldings(reason: string): void {
  log.debug('Closing start-up\'s migration connection and releasing the instance lock', { reason });
  try {
    closeSQLite();
  } catch (error) {
    log.error('Error closing the migration connection', {
      reason,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  try {
    releaseActiveInstanceLock();
  } catch (error) {
    log.error('Error releasing the instance lock', {
      reason,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Make start-up's holdings the process teardown (unless one is already
 * registered), point the lock heartbeat's
 * lock-loss exit at the lifecycle's tear-down-and-exit, and install the stop
 * and fatal handlers (once per process; `server.ts` normally has already).
 * Call it right after start-up claims the lock.
 */
export function registerStartupTeardown(): void {
  const registered = registerProvisionalDatabaseTeardown(closeStartupHoldings);
  registerInstanceLockShutdownHandler(() => tearDownAndExit('instance lock lost'));
  installProcessLifecycleHandlers();
  log.debug('Start-up\'s process teardown in place', { provisionalRegistered: registered });
}
