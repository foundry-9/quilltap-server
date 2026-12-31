/**
 * What follows a change that has been made.
 *
 * A file that has been deleted, moved, written or linked stays so, whatever comes
 * next: the index follows, and somebody looks whether it did. When one of those
 * steps fails, the change is not undone, so to report it as failed is untrue. The
 * caller would not close the documents open on the file, or take it out of what
 * uses it, and a second try finds nothing left to do (S9.P2).
 *
 * A hard link is the exception, since it can be undone: when it cannot be recorded, it
 * is taken back, and only then reported as failed (`linkFile`, S8.P10).
 *
 * So such a step goes through {@link afterChange}, and `steps-after-a-change.test.ts`
 * fails on one that does not. Questions that decide whether the change is made are
 * asked before it, and strictly (`withStrictRepositoryFailures`).
 *
 * @module mount-index/after-change
 */

import { createServiceLogger } from '@/lib/logging/create-logger';
import { getErrorMessage } from '@/lib/error-utils';
import { FileOpError } from './file-op-error';

const logger = createServiceLogger('MountIndex:AfterChange');

/**
 * Take a step that follows a change already made. When it fails, that is logged
 * and the answer is `otherwise`: the change stands, and a scan of the store brings
 * its index up to date. A `VERIFY_FAILED` is no failed step. It is what a look that
 * succeeded has found, and it is thrown on.
 */
export async function afterChange<T>(
  step: string,
  where: Readonly<Record<string, unknown>>,
  run: () => Promise<T>,
  otherwise: T,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof FileOpError && error.code === 'VERIFY_FAILED') throw error;
    logger.warn('A step after a change to a store failed; the change itself was made', {
      step, ...where, error: getErrorMessage(error),
    });
    return otherwise;
  }
}
