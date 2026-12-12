/**
 * The job child's answer to an uncaught exception or an unhandled rejection.
 *
 * The child runs the LLM stream consumers whose transient failures (an undici
 * socket error, `TypeError: terminated`, a client abort, a `JSON.parse` of a
 * truncated chunk) escape to these process-level events. The server outlives
 * those, and so does the child: exiting would lose every in-flight job and
 * spend the parent's restart budget. What is recoverable is decided once, by
 * `isRecoverableUncaughtException` / `isRecoverableUnhandledRejection` in
 * `lib/process-lifecycle.ts`; anything else still exits non-zero so the parent
 * restarts the child.
 */

import { logger } from '@/lib/logger';
import {
  isRecoverableUncaughtException,
  isRecoverableUnhandledRejection,
} from '@/lib/process-lifecycle';
import { getErrorMessage } from '@/lib/error-utils';

const log = logger.child({ module: 'jobs:child:crash-containment' });

/** The slice of `process` the handlers need: events in, an exit out. */
export interface CrashContainmentTarget {
  on(event: 'uncaughtException', listener: (error: Error) => void): unknown;
  on(event: 'unhandledRejection', listener: (reason: unknown) => void): unknown;
  exit(code: number): never | void;
}

function describe(reason: unknown): { error: string; stack?: string } {
  return {
    error: getErrorMessage(reason),
    stack: reason instanceof Error ? reason.stack : undefined,
  };
}

/** Install the child's `uncaughtException` and `unhandledRejection` handlers. */
export function installChildCrashContainment(target: CrashContainmentTarget = process): void {
  target.on('uncaughtException', (error: Error) => {
    if (isRecoverableUncaughtException(error)) {
      log.warn('Recoverable uncaught exception in job-runner child; carrying on', describe(error));
      return;
    }
    log.error('Uncaught exception in job-runner child', describe(error));
    // Let the parent restart us — exit non-zero.
    target.exit(1);
  });

  target.on('unhandledRejection', (reason: unknown) => {
    if (isRecoverableUnhandledRejection(reason)) {
      log.warn('Recoverable unhandled rejection in job-runner child; carrying on', describe(reason));
      return;
    }
    log.error('Unhandled rejection in job-runner child', describe(reason));
    target.exit(1);
  });

  log.debug('Job-runner child crash containment installed');
}
