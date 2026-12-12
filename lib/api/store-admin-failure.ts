/**
 * The one HTTP answer for a refused document-store administration call.
 *
 * A `StoreAdminError` is a refusal the operator can act on: it is returned as
 * `{ error, code }` under the status its code maps to. Anything else is a
 * fault: logged, and answered with a 500 that carries the message (these are
 * operator-only calls on the operator's own instance).
 */

import type { NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import { errorResponse, serverError } from '@/lib/api/responses';
import { StoreAdminError, type StoreAdminErrorCode } from '@/lib/mount-index/store-admin';
import { getErrorMessage, toError } from '@/lib/error-utils';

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
 */
export function storeAdminFailure(
  err: unknown,
  label: string,
  ctx: Record<string, unknown>
): NextResponse {
  if (err instanceof StoreAdminError) {
    logger.debug(`[Mount Points v1] Refused to ${label}`, { ...ctx, code: err.code });
    return errorResponse(err.message, STATUS[err.code], { code: err.code });
  }
  logger.error(`[Mount Points v1] Error trying to ${label}`, ctx, toError(err));
  return serverError(`Failed to ${label}: ${getErrorMessage(err)}`);
}
