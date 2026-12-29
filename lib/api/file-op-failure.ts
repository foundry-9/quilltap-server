/**
 * The one HTTP answer for a failed document-store file operation.
 *
 * A `FileOpError` / `DatabaseStoreError` is a refusal the caller can act on:
 * it is returned as `{ error, code }` under the status `fileOpStatus` maps the
 * code to. So is an `InventoryRefusal`, under its own status: a store-browser
 * delete, move or copy of an Inventory or Tools file meets the title lint the
 * document tools do (#399). A request body that could not be read is the 400
 * the middleware gives it. Anything else is a fault: logged, and answered with
 * a plain 500.
 *
 * Every mount-point route that runs a file op (the action dispatch, the
 * per-file item route, blob upload) calls this instead of spelling the
 * mapping in its own `catch`.
 */

import { logger } from '@/lib/logger';
import { badRequest, errorResponse, serverError, type ApiResponse } from '@/lib/api/responses';
import { RequestBodyParseError } from '@/lib/api/request-body';
import { FileOpError } from '@/lib/mount-index/file-op-error';
import { DatabaseStoreError } from '@/lib/mount-index/database-store';
import { fileOpStatus } from '@/lib/mount-index/file-op-status';
import { InventoryRefusal } from '@/lib/inventory/errors';
import { toError } from '@/lib/error-utils';

/**
 * @param err   whatever the file op threw
 * @param label the attempted operation as a verb phrase ("move file")
 * @param ctx   log context for the unexpected-fault case
 */
export function fileOpFailure(
  err: unknown,
  label: string,
  ctx: Record<string, unknown>
): ApiResponse {
  if (err instanceof FileOpError || err instanceof DatabaseStoreError) {
    logger.debug(`[Mount Points v1] Refused to ${label}`, { ...ctx, code: err.code });
    return errorResponse(err.message, fileOpStatus(err), { code: err.code });
  }
  if (err instanceof InventoryRefusal) {
    logger.debug(`[Mount Points v1] The Inventory refused to ${label}`, { ...ctx, code: err.code });
    return errorResponse(err.message, err.status, { code: err.code });
  }
  if (err instanceof RequestBodyParseError) {
    logger.debug(`[Mount Points v1] Unparseable request body, trying to ${label}`, { ...ctx, kind: err.kind });
    return badRequest(err.message);
  }
  logger.error(`[Mount Points v1] Error trying to ${label}`, ctx, toError(err));
  return serverError(`Failed to ${label}`);
}
