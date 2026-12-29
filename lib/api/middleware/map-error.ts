/**
 * What the API answers for each thing a route handler can throw: the one
 * mapping (docs/developer/features/refactor-5-1-api-layer.md §5.3).
 *
 *  - A request that does not fit is a 400.
 *  - A refusal ({@link isDomainError}) answers what it says itself.
 *  - A read that failed is a 503 `READ_FAILED` and a damaged stored row a 500
 *    `INVALID_ROW`: nobody's request is at fault.
 *  - Anything else is a 500 that says nothing of the fault, which is logged.
 *
 * A new refusal is a `DomainError` (`lib/domain-error.ts`) and needs no line
 * here.
 *
 * @module lib/api/middleware/map-error
 */

import { z } from 'zod';
import { logger } from '@/lib/logger';
import { badRequest, errorResponse, refusalResponse, serverError, validationError, type ApiResponse } from '@/lib/api/responses';
import { RequestBodyParseError } from '@/lib/api/request-body';
import { CharacterVaultUnavailableError } from '@/lib/characters/vault/layout';
import { isInvalidRowError, isReadFailure, isRowGoneError } from '@/lib/database/repository-errors';
import { isDomainError, type DomainError } from '@/lib/domain-error';
import { getErrorMessage, toError } from '@/lib/error-utils';
import { GroupStoreUnavailableError } from '@/lib/groups/group-store/schema';
import { RunStoppedError } from '@/lib/process/stoppable-runs';
import { ProjectStoreUnavailableError } from '@/lib/projects/project-store/schema';

const mapLogger = logger.child({ module: 'api-map-error' });

/** The answer to a request a locked instance will not serve, or a lock cut short. */
export function lockedResponse(): ApiResponse {
  return errorResponse('Locked', 423, { extra: { unlockUrl: '/unlock', pepperState: 'needs-passphrase' } });
}

/** The request's path for a log line, without its query. */
export function pathOf(request: Request): string {
  return request.url?.split('?')[0].replace(/^[a-z]+:\/\/[^/]+/i, '') ?? '';
}

/** A refusal is the caller's to act on, so only one that says something of ours is broken is an error in the log. */
function logRefusal(where: string, error: DomainError): void {
  const { status, code } = error.refusal;
  const context = { refusal: error.name, status, code, message: error.message };
  if (status >= 500) mapLogger.error(`${where} A step failed`, context, error);
  else if (status >= 409 && status <= 423) mapLogger.warn(`${where} Refused`, context);
  else mapLogger.debug(`${where} Refused`, context);
}

/** The answer for whatever a handler threw. */
export function mapRouteError(error: unknown, request: Request): ApiResponse {
  const where = `[${request.method} ${pathOf(request)}]`;

  if (error instanceof RunStoppedError) {
    mapLogger.debug(`${where} Stopped by a lock`);
    return lockedResponse();
  }
  if (error instanceof RequestBodyParseError) {
    mapLogger.debug(`${where} Unparseable request body`, { kind: error.kind });
    return badRequest(error.message);
  }
  // A handler parses its own body, so a bare `ZodError` is taken for the
  // request's. A stored row that does not fit is never one: see below.
  if (error instanceof z.ZodError) {
    mapLogger.debug(`${where} The request does not fit its schema`, { issues: error.issues.length });
    return validationError(error);
  }
  if (isDomainError(error)) {
    logRefusal(where, error);
    return refusalResponse(error);
  }

  // A project, group or character whose document store is missing is a broken
  // invariant: the store-only read overlay throws rather than answer a hollow
  // entity. The answer names whose store it is.
  if (error instanceof ProjectStoreUnavailableError) {
    const { projectId } = error;
    mapLogger.error(`${where} Project document store unavailable`, { projectId, officialMountPointId: error.officialMountPointId });
    return errorResponse('Project document store unavailable', 503, { extra: { projectId } });
  }
  if (error instanceof GroupStoreUnavailableError) {
    const { groupId } = error;
    mapLogger.error(`${where} Group document store unavailable`, { groupId, officialMountPointId: error.officialMountPointId });
    return errorResponse('Group document store unavailable', 503, { extra: { groupId } });
  }
  if (error instanceof CharacterVaultUnavailableError) {
    const { characterId, characterDocumentMountPointId } = error;
    mapLogger.error(`${where} Character vault unavailable`, { characterId, characterDocumentMountPointId });
    return errorResponse('Character vault unavailable', 503, { extra: { characterId } });
  }
  // The database could not answer (locked, damaged, not open). Asking again
  // may do, and the answer says so; the driver's words stay in the log.
  if (isReadFailure(error)) {
    mapLogger.error(`${where} A read failed`, { error: getErrorMessage(error) });
    return errorResponse(
      'The archives declined to open just now, and so the answer could not be read. Kindly try again in a moment.',
      503,
      { code: 'READ_FAILED' },
    );
  }
  // A row is there and does not fit its schema. Nobody's request is at fault,
  // and asking again will not mend it: the answer names the row.
  if (isInvalidRowError(error)) {
    const { collection: table, id, issues } = error;
    mapLogger.error(`${where} A stored row is damaged`, { table, id, issues });
    return errorResponse(
      'The record is in the archives, but it has suffered some calamity and can no longer be read.',
      500,
      { code: 'INVALID_ROW', details: { table, id } },
    );
  }
  // The record went between the route's own look at it and the write.
  if (isRowGoneError(error)) {
    mapLogger.debug(`${where} The record went before it was written`, { what: error.what });
    return errorResponse(error.message, 404);
  }
  mapLogger.error(`${where} Unhandled route error`, {}, toError(error));
  return serverError('Internal server error');
}
