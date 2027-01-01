/**
 * The one HTTP answer for a refused document-store administration call.
 *
 * A `StoreAdminError` is a refusal the operator can act on: it is returned as
 * `{ error, code }` under the status its class gives the code. Anything else is a
 * fault: a failed read goes on to the middleware (`503` `READ_FAILED`), and the
 * rest is logged whole and answered with a 500 that carries the reason without
 * any place on disk.
 */

import { logger } from '@/lib/logger';
import { errorResponse, refusalResponse, type ApiResponse } from '@/lib/api/responses';
import { StoreAdminError } from '@/lib/mount-index/store-admin';
import { isReadFailure } from '@/lib/database/repository-errors';
import { toError } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';

/**
 * @param err   whatever the store operation threw
 * @param label the attempted operation as a verb phrase ("convert mount point")
 * @param ctx   log context for the unexpected-fault case
 * @param typed the folder this request named, which the answer may say back
 */
export function storeAdminFailure(
  err: unknown,
  label: string,
  ctx: Record<string, unknown>,
  typed: readonly string[] = []
): ApiResponse {
  if (err instanceof StoreAdminError) {
    logger.debug(`[Mount Points v1] Refused to ${label}`, { ...ctx, code: err.code });
    return refusalResponse(err, typed);
  }
  // The database could not answer: the middleware says so, and that asking again may do.
  if (isReadFailure(err)) {
    logger.debug(`[Mount Points v1] A read failed while trying to ${label}`, ctx);
    throw err;
  }
  logger.error(`[Mount Points v1] Error trying to ${label}`, ctx, toError(err));
  return errorResponse(`Failed to ${label}: ${publicErrorMessage(err, undefined, typed)}`, 500, { typed });
}
