/**
 * Stop both filesystem watchers when the process stops.
 *
 * Registered beside the watchers' start calls in the `schedulers-and-watchers`
 * start-up phase (`lib/startup/phases/server.ts`), as a
 * shutdown drain of the process lifecycle (`lib/process-lifecycle.ts`). Every
 * drain starts synchronously at the stop signal, so the mount watchers close
 * and their timers clear at once, and the teardown that closes the databases
 * waits for the drain: a debounce timer firing after that would reach for a
 * closed database. The `files/` watcher's deferred deletes are left to the
 * next startup reconciliation, which removes a record whose file is gone,
 * rather than written against a connection that is closing.
 *
 * The ways out that skip the drain (a fatal error, a lost lock) tear down and
 * exit in one synchronous step, so no watcher timer runs after the close.
 *
 * @module startup/watcher-shutdown
 */

import { logger } from '@/lib/logger';
import { registerShutdownDrain } from '@/lib/process-lifecycle';
import { stopWatcher } from '@/lib/file-storage/watcher';
import { stopMountWatchers } from '@/lib/mount-index/watcher';

/** The drain's name; registering again under it (a hot reload) replaces it. */
export const WATCHER_SHUTDOWN_DRAIN = 'filesystem watchers';

async function stopFilesystemWatchers(): Promise<void> {
  logger.debug('Stopping filesystem watchers for shutdown', { context: 'watcher-shutdown' });
  try {
    stopMountWatchers();
  } catch (err) {
    logger.warn('Error stopping mount watchers at shutdown', {
      context: 'watcher-shutdown',
      error: err instanceof Error ? err.message : String(err),
    });
  }
  try {
    await stopWatcher({ flushPendingDeletes: false });
  } catch (err) {
    logger.warn('Error stopping the files watcher at shutdown', {
      context: 'watcher-shutdown',
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

export function registerWatcherShutdownDrain(): void {
  registerShutdownDrain(WATCHER_SHUTDOWN_DRAIN, stopFilesystemWatchers);
}
