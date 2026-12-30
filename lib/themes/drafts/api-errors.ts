/**
 * How the theme-draft routes answer a drafts error — one map, so the list
 * route and the item route say the same thing for the same failure.
 *
 * @module lib/themes/drafts/api-errors
 */

import { badRequest, conflict, errorResponse, notFound, type ErrorResponse, type ApiResponse } from '@/lib/api/responses';
import { withoutDiskPaths } from '@/lib/public-error-text';
import {
  DraftFileInUseError,
  DraftManifestInvalidError,
  DraftManifestRevisionConflictError,
  DraftManifestUnreadableError,
  DraftOperationRefusedError,
  DraftNotInstallableError,
  DraftInstallBusyError,
  DraftNotExportableError,
  DraftRevisionConflictError,
  DraftSourceNotFoundError,
  DraftImportRefusedError,
  ThemeDraftNotFoundError,
} from './service';
import { ThemeDraftStoreUnavailableError } from './store';
import { DraftUploadRefusedError } from './uploads';

/** The response for a known drafts error, or null to let it fall through to a 500. */
export function draftErrorResponse(error: unknown): ApiResponse<ErrorResponse> | null {
  if (error instanceof ThemeDraftNotFoundError) return notFound('Theme draft');
  if (error instanceof DraftRevisionConflictError) {
    return errorResponse(error.message, 409, { details: { currentRevision: error.currentRevision } });
  }
  if (error instanceof DraftManifestRevisionConflictError) {
    return errorResponse(error.message, 409, { details: { currentManifestRevision: error.currentRevision } });
  }
  if (error instanceof DraftManifestUnreadableError) return conflict(error.message);
  if (error instanceof DraftManifestInvalidError) return errorResponse(withoutDiskPaths(error.message), 422, { details: { errors: error.errors.map((text) => withoutDiskPaths(text)) } });
  if (error instanceof DraftFileInUseError) return errorResponse(error.message, 409, { details: { path: error.path, usedBy: error.users } });
  if (error instanceof DraftOperationRefusedError) return badRequest(error.message);
  if (error instanceof DraftUploadRefusedError) return errorResponse(error.message, error.reason === 'limit' ? 413 : 422);
  if (error instanceof DraftNotInstallableError) return errorResponse(withoutDiskPaths(error.message), 422, { details: { errors: error.errors.map((text) => withoutDiskPaths(text)) } });
  if (error instanceof DraftInstallBusyError) return conflict(withoutDiskPaths(error.message));
  if (error instanceof DraftNotExportableError) return errorResponse(withoutDiskPaths(error.message), 422, { details: { errors: error.errors.map((text) => withoutDiskPaths(text)) } });
  if (error instanceof DraftSourceNotFoundError) return badRequest(error.message);
  if (error instanceof DraftImportRefusedError) {
    return errorResponse(withoutDiskPaths(error.message), error.reason === 'limit' ? 413 : 422, { details: { errors: error.errors.map((text) => withoutDiskPaths(text)), reason: error.reason } });
  }
  if (error instanceof ThemeDraftStoreUnavailableError) return errorResponse(error.message, 503);
  return null;
}
