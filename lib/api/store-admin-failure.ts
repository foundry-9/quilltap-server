/**
 * The one HTTP answer for a refused document-store administration call.
 *
 * A `StoreAdminError` is a refusal the operator can act on: it is returned as
 * `{ error, code }` under the status its code maps to. Anything else is a
 * fault: logged whole, and answered with a 500 that carries the reason without
 * any place on disk.
 */

import { logger } from '@/lib/logger';
import { errorResponse, type ApiResponse } from '@/lib/api/responses';
import { StoreAdminError, type StoreAdminErrorCode } from '@/lib/mount-index/store-admin';
import { toError } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';

const STATUS: Record<StoreAdminErrorCode, number> = {
  NOT_FOUND: 404,
  INVALID: 400,
  CONFLICT: 409,
  UNAVAILABLE: 409,
  // The store is whole and the request was well-formed, but the server could
  // not carry it out (a disk that would not take every file).
  INCOMPLETE: 500,
};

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
    return errorResponse(err.message, STATUS[err.code], { code: err.code, typed });
  }
  logger.error(`[Mount Points v1] Error trying to ${label}`, ctx, toError(err));
  return errorResponse(`Failed to ${label}: ${publicErrorMessage(err, undefined, typed)}`, 500, { typed });
}
