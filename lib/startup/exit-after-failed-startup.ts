/**
 * Leave after a start-up failure that must not serve: the process lifecycle's
 * tear-down-and-exit. The teardown it runs is the backend's (its databases,
 * then the instance lock) once the backend has connected, and before that the
 * provisional one start-up registered when it claimed the lock (the migration
 * connection, then the lock: `lib/startup/startup-teardown.ts`).
 *
 * Called by the `encrypt-databases` and `run-migrations` start-up phases
 * (`lib/startup/phases/server.ts`), each of which loads it with `import()`
 * only on failure.
 *
 * @module startup/exit-after-failed-startup
 */

import { getErrorMessage } from '@/lib/error-utils';

export async function exitAfterFailedStartup(reason: string): Promise<never> {
  try {
    const { tearDownAndExit } = await import('@/lib/process-lifecycle');
    tearDownAndExit(reason);
  } catch (teardownError) {
    // Only an import that failed reaches here; tearDownAndExit never throws.
    console.error('[startup] teardown before exit failed:', getErrorMessage(teardownError));
  }
  process.exit(1);
}
