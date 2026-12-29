/**
 * Safe Query Helper
 *
 * The one place a repository's failure is logged and named.
 *
 * `safeQuery` runs a read. What becomes of its failure depends on whose fault
 * it is (`classifyDatabaseError`, `../sqlite-errors`):
 * - the database could not answer (`environment`): the fallback, when the
 *   caller passed one, else a `RepositoryReadError` with the cause;
 * - an error that already says it could not be read (`UnreadableError`): the
 *   fallback, when the caller passed one, else the same error, not logged
 *   again (`loggedUnreadable` did, where it was made);
 * - anything else (a constraint, a mistake in our own code, a refusal by the
 *   domain): thrown as it is, fallback or not. A mistake is never "no rows".
 *
 * Fallbacks are suspended inside `withStrictRepositoryFailures` — see
 * `./strict-failures` for why the import path cannot afford them.
 *
 * `safeWrite` runs a write. It logs and rethrows the failure as it is, so
 * `isUniqueConstraintError` and every `instanceof` on a refusal go on working,
 * and it has no fallback.
 */

import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { strictRepositoryFailuresActive } from './strict-failures';
import { classifyDatabaseError } from '../sqlite-errors';
import { isUnreadableError, RepositoryReadError } from '../repository-errors';

/**
 * Execute a read with standardized error handling.
 *
 * @overload Rethrow mode — no fallback argument; logs then throws.
 */
export async function safeQuery<R>(
  operation: () => Promise<R>,
  errorMessage: string,
  context?: Record<string, unknown>
): Promise<R>;

/**
 * @overload Fallback mode — returns `fallback` when the data could not be read.
 */
export async function safeQuery<R>(
  operation: () => Promise<R>,
  errorMessage: string,
  context: Record<string, unknown>,
  fallback: R
): Promise<R>;

/**
 * Implementation — uses rest param length to distinguish rethrow vs fallback.
 */
export async function safeQuery<R>(
  operation: () => Promise<R>,
  errorMessage: string,
  context: Record<string, unknown> = {},
  ...rest: [] | [R]
): Promise<R> {
  try {
    return await operation();
  } catch (error) {
    // A caller that asked for a fallback still gets one — unless we are inside
    // a scope that has declared it would rather see the failure than a value
    // indistinguishable from "there was nothing there" (Bug 79).
    const strict = strictRepositoryFailuresActive();
    const mayFallBack = rest.length > 0 && !strict;

    if (isUnreadableError(error)) {
      // Logged where it was made; the line here says only who met it.
      logger.debug(errorMessage, { ...context, unreadable: error.code, answeredWithFallback: mayFallBack });
      if (mayFallBack) return rest[0] as R;
      throw error;
    }

    const errorClass = classifyDatabaseError(error);
    logFailure(error, errorMessage, { ...context, ...(strict ? { strictFailures: true } : {}) }, errorClass === 'programming');
    if (errorClass !== 'environment') throw error;
    if (mayFallBack) return rest[0] as R;
    const collection = typeof context.collection === 'string' ? context.collection : 'database';
    throw new RepositoryReadError(collection, errorMessage, { cause: error });
  }
}

/** Execute a write: a failure is logged and thrown as it is. */
export async function safeWrite<R>(
  operation: () => Promise<R>,
  errorMessage: string,
  context: Record<string, unknown> = {},
): Promise<R> {
  try {
    return await operation();
  } catch (error) {
    if (isUnreadableError(error)) {
      logger.debug(errorMessage, { ...context, unreadable: error.code });
    } else {
      logFailure(error, errorMessage, context, classifyDatabaseError(error) === 'programming');
    }
    throw error;
  }
}

function logFailure(error: unknown, errorMessage: string, context: Record<string, unknown>, programmingError: boolean): void {
  logger.error(errorMessage, {
    ...context,
    error: getErrorMessage(error),
    ...(programmingError ? { programmingError: true } : {}),
  });
}
