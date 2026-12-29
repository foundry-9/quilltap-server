/**
 * The one way to prefer an answer over a failed read.
 *
 * A finder that throws leaves the choice to its caller, and this is where the
 * caller makes it, in sight and with a reason. `architecture/read-or.json`
 * counts the calls and `__tests__/unit/lib/database/read-or-chokepoint.test.ts`
 * says where they may be.
 *
 * @module database/repositories/read-or
 */

import { logger } from '@/lib/logger';
import { isUnreadableError } from '../repository-errors';

/**
 * A read whose failure this caller may show as `fallback`. For a listing or a
 * decoration only: never where the answer feeds a write, a delete or a decision.
 *
 * It covers what could not be read (`isUnreadableError`). A mistake in our own
 * code and a refusal by the domain are thrown.
 *
 * @param why what is shown without the answer, in at least three words
 */
export async function readOr<T>(fallback: T, read: () => Promise<T>, why: string): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (!isUnreadableError(error)) throw error;
    logger.warn('Going on without something that could not be read', {
      why,
      code: error.code,
      error: error.message,
    });
    return fallback;
  }
}
