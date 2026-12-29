/**
 * The one way to throw "it is there, or may be there, and could not be read".
 *
 * Whoever finds the fault logs it, because nobody after does: the repository
 * guards (`safeQuery`, `safeWrite`) pass an `UnreadableError` on without a
 * second error line, and one that still has a fallback answers empty.
 * `__tests__/unit/architecture/repository-failures.test.ts` fails on one that
 * is made without this.
 *
 * @module database/log-unreadable
 */

import { logger } from '@/lib/logger';
import type { UnreadableError } from './repository-errors';

/**
 * Log the error, with its reason, and hand it back to be thrown.
 *
 * @param message what happened, as the log says it
 * @param context what it happened to; the code and the reason are added
 */
export function loggedUnreadable<E extends UnreadableError>(error: E, message: string, context: Record<string, unknown>): E {
  logger.error(message, { ...context, code: error.code, error: error.message });
  return error;
}
