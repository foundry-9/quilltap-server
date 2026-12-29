/**
 * Request Context Middleware
 *
 * Provides request context (user, repositories, session) to API route handlers.
 * Ensures server readiness before processing requests.
 */

import { z } from 'zod';
import { getServerSession, type ExtendedSession } from '@/lib/auth/session';
import { getRepositoriesSafe, type RepositoryContainer } from '@/lib/repositories/factory';
import { startupState, type StartupStop } from '@/lib/startup/startup-state';
import { logger } from '@/lib/logger';
import { validationError, serverError, badRequest, errorResponse, glyphSvgErrorResponse, type ApiResponse } from '@/lib/api/responses';
import { guardRequestBodyParsers, RequestBodyParseError, unreadableBodyOf } from '@/lib/api/request-body';
import type { User } from '@/lib/schemas/types';
import { ProjectStoreUnavailableError } from '@/lib/projects/project-store/schema';
import { GroupStoreUnavailableError } from '@/lib/groups/group-store/schema';
import { CharacterVaultUnavailableError } from '@/lib/characters/vault/layout';
import { CharacterArchivedError } from '@/lib/characters/archive-guard';
import { FixedPathOccupiedError, FIXED_PATH_OCCUPIED_CODE } from '@/lib/mount-index/fixed-path-occupied-error';
import { refuseUndeclaredAction } from './actions';
import { getErrorMessage, toError } from '@/lib/error-utils';
import { isDatabaseUnavailableError, isInvalidRowError, isRowGoneError, isUnreadableError } from '@/lib/database/repository-errors';
import { runStoppable, RunStoppedError, wasCurrentRunInterrupted } from '@/lib/process/stoppable-runs';

const contextLogger = logger.child({ module: 'api-context-middleware' });

/**
 * Wait for server startup to complete before processing requests.
 * This ensures plugins and providers are fully loaded.
 */
async function ensureServerReady(): Promise<void> {
  // Without a resolved key, startup stops before readiness (start-up halts
  // at the passphrase gate) and only the operator can move it on — through /setup or
  // /unlock. Waiting out the 30s below would hold the browser's connections
  // open for nothing and starve the very navigation to those pages, so refuse
  // at once.
  if (!startupState.isPepperResolved()) {
    const pepperState = startupState.getPepperState();
    contextLogger.debug('Refusing API request — database key not resolved', {
      pepperState,
      lockedMode: startupState.isLockedMode(),
    });
    throw new PepperNotReadyError(pepperState);
  }

  if (!startupState.isReady()) {
    // A start-up that has stopped for good (an instance lock conflict, the
    // version guard, the `failed` phase) will never become ready in this
    // process: refuse at once rather than wait for it.
    refuseIfStartupStopped();
    const isReady = await startupState.waitForReady(30000);
    if (!isReady) {
      // Start-up may have stopped while this request waited (`failed`
      // resolves the wait early).
      refuseIfStartupStopped();
      // A request may go on only once start-up has run its migrations: until
      // then the database it would read and write is still being changed
      // under it (#611). Ask the client to come back instead.
      if (startupState.areStartupMigrationsPending()) {
        contextLogger.warn('Server startup still migrating after 30s; refusing API request with 503', {
          currentPhase: startupState.getPhase(),
          retryAfterSeconds: STARTUP_RETRY_AFTER_SECONDS,
        });
        throw new StartupInProgressError(startupState.getPhase());
      }
      contextLogger.warn('Server startup not complete after 30s, migrations done; proceeding', {
        currentPhase: startupState.getPhase(),
      });
    }
  }

  if (!startupState.isPepperResolved()) {
    const pepperState = startupState.getPepperState();
    throw new PepperNotReadyError(pepperState);
  }
}

/** Throw `StartupStoppedError` when start-up has stopped for good. */
function refuseIfStartupStopped(): void {
  const stop = startupState.getStartupStop();
  if (!stop) return;
  contextLogger.debug('Refusing API request — start-up has stopped', {
    reason: stop.reason,
    errorMessage: stop.errorMessage,
    phase: startupState.getPhase(),
  });
  throw new StartupStoppedError(stop);
}

/** How long a request refused mid-migration asks its client to wait (Retry-After). */
const STARTUP_RETRY_AFTER_SECONDS = 5;

/**
 * Error thrown when a request has waited out the start-up wait and start-up
 * has still not run its migrations
 */
class StartupInProgressError extends Error {
  public phase: string;
  constructor(phase: string) {
    super('Start-up in progress');
    this.name = 'StartupInProgressError';
    this.phase = phase;
  }
}

/**
 * Error thrown when start-up has stopped and will not finish in this process
 */
class StartupStoppedError extends Error {
  public stop: StartupStop;
  constructor(stop: StartupStop) {
    super('Start-up stopped');
    this.name = 'StartupStoppedError';
    this.stop = stop;
  }
}

/**
 * Error thrown when the pepper vault is not yet resolved
 */
class PepperNotReadyError extends Error {
  public pepperState: string;
  constructor(pepperState: string) {
    super('Setup required');
    this.name = 'PepperNotReadyError';
    this.pepperState = pepperState;
  }
}

/**
 * Context provided to route handlers
 */
export interface RequestContext {
  /** The user entity from the database */
  user: User;
  /** Repository container for data access */
  repos: RepositoryContainer;
  /** The session object with user info */
  session: ExtendedSession;
}

// ============================================================================
// Internal helpers
// ============================================================================

type ContextBuildResult = { context: RequestContext } | { response: ApiResponse };

/** The answer to a request a locked instance will not serve, or a lock cut short. */
function lockedResponse(): ApiResponse {
  return errorResponse('Locked', 423, { extra: { unlockUrl: '/unlock', pepperState: 'needs-passphrase' } });
}

/**
 * Serve a request that has passed the readiness gate as a run the lock can stop
 * (`lib/process/stoppable-runs.ts`). The gate looks once, when the request
 * arrives; this covers it until it answers. At a lock, a request that ends in
 * time with its work done sends its answer; one that failed or gave something
 * up because it was stopped, that is still going when the lock stops waiting, or that arrives
 * while the lock is under way, answers the same **423** as the gate. A stream
 * it answers with is a run of its own.
 */
export async function runGatedRequest<T extends Response>(
  what: string,
  run: () => Promise<T>,
): Promise<T | ApiResponse> {
  let cutOff!: (response: ApiResponse) => void;
  const cut = new Promise<ApiResponse>((resolve) => { cutOff = resolve; });
  let wasCut = false;

  const served = runStoppable<T | ApiResponse>(`request ${what}`, async (signal) => {
    const response = await run();
    if (wasCut) {
      contextLogger.debug('Discarding the answer of a request the lock cut off', { what, status: response?.status });
      await response?.body?.cancel().catch(() => undefined);
      return lockedResponse();
    }
    // A route that caught the stop and answered with less than was asked
    // for did not do its work either.
    if (signal.aborted && (response?.status >= 400 || wasCurrentRunInterrupted())) {
      contextLogger.debug('A request was cut short by a lock', { what, status: response.status });
      return lockedResponse();
    }
    return response;
  }, {
    // `route()` in server/app.ts marks it open, under its route pattern.
    operation: false,
    close: () => {
      wasCut = true;
      cutOff(lockedResponse());
    },
  }).catch((error: unknown) => {
    if (error instanceof RunStoppedError) return lockedResponse();
    throw error;
  });
  return Promise.race([served, cut]);
}

/**
 * The readiness gate every request that runs app or plugin code passes first:
 * wait for start-up (`ensureServerReady`), then answer at once while the
 * database key is not resolved — **423** `{ error: 'Locked', unlockUrl,
 * pepperState }` while a passphrase is pending, **503** `{ error: 'Setup
 * required', setupUrl, pepperState }` while first-run setup is needed — or
 * while start-up has stopped for good — **503** `{ error: 'Start-up stopped',
 * reason, errorMessage, statusUrl }` plus `instanceLockConflict` or
 * `versionGuardBlock` (`startupState.getStartupStop()`). A start-up that is
 * still running is waited for up to 30 seconds; if its migrations have still
 * not run by then the answer is **503** `{ error: 'Start-up in progress',
 * phase, statusUrl }` with `Retry-After`, otherwise the request is let
 * through (#611). Returns that early response, or null when the request may go on.
 * Any other error is thrown. `serveWithContext` (every `/api/v1/` route with a
 * context) and `/api/plugin-routes/[...path]` both call it; it is the one
 * copy of the gate.
 */
export async function checkServerReadiness(): Promise<ApiResponse | null> {
  try {
    await ensureServerReady();
  } catch (error) {
    if (error instanceof StartupStoppedError) {
      // Same family as the setup 503: an `error` string plus what the
      // start-up screen already shows for this state.
      const { reason, errorMessage, instanceLockConflict, versionGuardBlock } = error.stop;
      return errorResponse('Start-up stopped', 503, {
        extra: {
          reason,
          errorMessage,
          statusUrl: '/api/v1/system/startup-status',
          ...(instanceLockConflict ? { instanceLockConflict } : {}),
          ...(versionGuardBlock ? { versionGuardBlock } : {}),
        },
      });
    }
    if (error instanceof StartupInProgressError) {
      return errorResponse('Start-up in progress', 503, {
        extra: { phase: error.phase, statusUrl: '/api/v1/system/startup-status' },
        headers: { 'Retry-After': String(STARTUP_RETRY_AFTER_SECONDS) },
      });
    }
    if (error instanceof PepperNotReadyError) {
      // Locked (passphrase pending) answers 423, like /api/health; a key that
      // still needs first-run setup keeps its 503.
      if (error.pepperState === 'needs-passphrase') {
        return lockedResponse();
      }
      return errorResponse('Setup required', 503, { extra: { setupUrl: '/setup', pepperState: error.pepperState } });
    }
    throw error;
  }
  return null;
}

/**
 * Run `run` only once the instance is ready — the readiness gate
 * (`checkServerReadiness`) answers first, and its 423 / 503 is returned in
 * place of `run`'s answer. For a context-free route whose reads must answer
 * on the unlock and start-up screens but whose writes (or some actions) must
 * wait like any other `/api/v1/` route's. `what` names the request in the
 * debug log.
 */
export async function whenServerReady<T extends Response>(
  what: string,
  run: () => Promise<T>,
): Promise<T | ApiResponse> {
  const notReady = await checkServerReadiness();
  if (notReady) {
    contextLogger.debug('Refusing a context-free request until the instance is ready', {
      what,
      status: notReady.status,
    });
    return notReady;
  }
  return runGatedRequest(what, run);
}

/**
 * Shared context-building logic, for a request past the readiness gate:
 * validates the session and resolves the user record. Returns either a ready
 * context or an early-exit response — callers check which they got before
 * proceeding.
 */
async function buildRequestContext(): Promise<ContextBuildResult> {
  const session = await getServerSession();

  if (!session?.user?.id) {
    contextLogger.error('Failed to get user session');
    return { response: serverError('Internal server error') };
  }

  const repos = await getRepositoriesSafe();
  const user = await repos.users.findById(session.user.id);

  if (!user) {
    contextLogger.warn('User not found', { userId: session.user.id });
    return { response: errorResponse('User not found', 500) };
  }

  return { context: { user, repos, session } };
}

// ============================================================================
// Public API
// ============================================================================

/**
 * The readiness gate, then the request as a run ({@link runGatedRequest}): its
 * context, then its handler, whose errors become responses.
 */
async function serveWithContext(
  request: Request,
  handler: (context: RequestContext) => Promise<ApiResponse>
): Promise<ApiResponse> {
  const notReady = await checkServerReadiness();
  if (notReady) return notReady;
  return runGatedRequest(`${request.method} ${pathOf(request)}`, async () => {
    // The context reads the user's row, so what that read throws is mapped as
    // well. A failed read does not throw there yet: the users repository
    // answers null for it, and `getServerSession` answers null for any error.
    return handleRouteError(request, async () => {
      const result = await buildRequestContext();
      if ('response' in result) return result.response;
      return handler(result.context);
    });
  });
}

/** The request's path for a log line, without its query. */
function pathOf(request: Request): string {
  return request.url?.split('?')[0].replace(/^[a-z]+:\/\/[^/]+/i, '') ?? '';
}

/** The 400 for a body that could not be read. */
function unreadableBodyResponse(request: Request, error: RequestBodyParseError): ApiResponse {
  contextLogger.debug(`[${request.method} ${pathOf(request)}] Unparseable request body`, { kind: error.kind });
  return badRequest(error.message);
}

/**
 * Catch handler errors and return appropriate responses.
 * ZodErrors and unparseable request bodies become 400s, a read that failed a
 * 503 and a damaged stored row a 500, each with a code; a record that went
 * before it was written a 404; everything else becomes 500.
 */
async function handleRouteError(
  request: Request,
  handlerFn: () => Promise<ApiResponse>
): Promise<ApiResponse> {
  // Tag the request's own body parsers so a malformed body is told apart
  // from any other SyntaxError the handler might raise (#221).
  guardRequestBodyParsers(request);
  try {
    const response = await handlerFn();
    // A handler whose own catch answered a server error, when what failed was
    // reading the caller's body: the answer is the same 400.
    const unreadable = response?.status >= 500 ? unreadableBodyOf(request) : null;
    return unreadable ? unreadableBodyResponse(request, unreadable) : response;
  } catch (error) {
    if (error instanceof RunStoppedError) return lockedResponse();
    if (error instanceof z.ZodError) {
      return validationError(error);
    }
    if (error instanceof RequestBodyParseError) {
      return unreadableBodyResponse(request, error);
    }
    // A glyph SVG the sanitiser refused, from any surface's write.
    const glyphRefusal = glyphSvgErrorResponse(error);
    if (glyphRefusal) return glyphRefusal;
    const method = request.method;
    const url = new URL(request.url).pathname;
    // A project/group/character whose backing document store (or character vault)
    // is missing is a broken invariant: the store-only read overlay throws rather
    // than silently returning a hollow entity. Map each to a deliberate, contextful
    // 503 instead of an opaque 500 so callers and logs can tell store degradation
    // apart from a generic crash.
    if (error instanceof ProjectStoreUnavailableError) {
      contextLogger.error(`[${method} ${url}] Project document store unavailable`, {
        projectId: error.projectId,
        officialMountPointId: error.officialMountPointId,
      });
      return errorResponse('Project document store unavailable', 503, { extra: { projectId: error.projectId } });
    }
    if (error instanceof GroupStoreUnavailableError) {
      contextLogger.error(`[${method} ${url}] Group document store unavailable`, {
        groupId: error.groupId,
        officialMountPointId: error.officialMountPointId,
      });
      return errorResponse('Group document store unavailable', 503, { extra: { groupId: error.groupId } });
    }
    if (error instanceof CharacterVaultUnavailableError) {
      contextLogger.error(`[${method} ${url}] Character vault unavailable`, {
        characterId: error.characterId,
        characterDocumentMountPointId: error.characterDocumentMountPointId,
      });
      return errorResponse('Character vault unavailable', 503, { extra: { characterId: error.characterId } });
    }
    // A write that reached an archived character (the tombstone guard) is the
    // caller's conflict, not a crash.
    if (error instanceof CharacterArchivedError) {
      contextLogger.warn(`[${method} ${url}] Write refused: character is archived`, { error: error.message });
      return errorResponse('This character is archived; rehydrate it to make changes.', 409);
    }
    // A save or a clear of a file Quilltap keeps at a fixed path, where an
    // upload that is not a document sits: the message names the file, so the
    // user can rename it (#1033).
    if (error instanceof FixedPathOccupiedError) {
      contextLogger.warn(`[${method} ${url}] Write refused: an upload holds the file's path`, {
        mountPointId: error.mountPointId,
        relativePath: error.relativePath,
      });
      return errorResponse(error.message, 409, { code: FIXED_PATH_OCCUPIED_CODE });
    }
    // The database could not answer (locked, damaged, not open). Asking again
    // may do, and the answer says so; the driver's words stay in the log.
    if (isDatabaseUnavailableError(error) || (isUnreadableError(error) && error.code === 'READ_FAILED')) {
      contextLogger.error(`[${method} ${url}] A read failed`, { error: getErrorMessage(error) });
      return errorResponse(
        'The archives declined to open just now, and so the answer could not be read. Kindly try again in a moment.',
        503,
        { code: 'READ_FAILED' },
      );
    }
    // A row is there and does not fit its schema. Nobody's request is at fault,
    // and asking again will not mend it: the answer names the row.
    if (isInvalidRowError(error)) {
      contextLogger.error(`[${method} ${url}] A stored row is damaged`, {
        table: error.collection,
        id: error.id,
        issues: error.issues,
      });
      return errorResponse(
        'The record is in the archives, but it has suffered some calamity and can no longer be read.',
        500,
        { code: 'INVALID_ROW', details: { table: error.collection, id: error.id } },
      );
    }
    // The record went between the route's own look at it and the write.
    if (isRowGoneError(error)) {
      contextLogger.debug(`[${method} ${url}] The record went before it was written`, { what: error.what });
      return errorResponse(error.message, 404);
    }
    contextLogger.error(`[${method} ${url}] Unhandled route error`, {}, toError(error));
    return serverError('Internal server error');
  }
}

/**
 * Higher-order function to create a route handler with context
 *
 * Creates a complete route handler that can be directly exported.
 * An `?action=` the API registry does not declare for this route and verb is a
 * 400 before anything else, the start-up wait included (`refuseUndeclaredAction`).
 * Automatically catches ZodErrors (returning 400) and unhandled errors (returning 500).
 */
export function createContextHandler(
  handler: (
    request: Request,
    context: RequestContext
  ) => Promise<ApiResponse>
): (request: Request) => Promise<ApiResponse> {
  return async (request: Request) => {
    const refused = refuseUndeclaredAction(request);
    if (refused) return refused;
    return serveWithContext(request, (requestContext) => handler(request, requestContext));
  };
}

/**
 * Higher-order function to create a route handler with context and params
 *
 * Creates a complete route handler that can be directly exported for routes
 * with dynamic parameters like [id]. Refuses an undeclared `?action=` first,
 * as `createContextHandler` does.
 */
export function createContextParamsHandler<P extends Record<string, string | string[]>>(
  handler: (
    request: Request,
    context: RequestContext,
    params: P
  ) => Promise<ApiResponse>
): (
  request: Request,
  context: { params: Promise<P> }
) => Promise<ApiResponse> {
  return async (request: Request, context: { params: Promise<P> }) => {
    const refused = refuseUndeclaredAction(request);
    if (refused) return refused;
    return serveWithContext(request, async (requestContext) =>
      handler(request, requestContext, await context.params));
  };
}

/**
 * Wrap a route handler that must answer without a request context — before
 * start-up finishes, while the database is locked, or with no user at all
 * (the unlock and setup routes, start-up status, the theme list). It only
 * refuses an undeclared `?action=` (the 400 every other route gives) and then
 * runs the handler as it is: no start-up wait, no session, no error mapping.
 * The handler's parameters after the request are kept, so the router's route
 * context reaches it; a handler that took no request is given one.
 */
export function createContextFreeHandler<F extends (request: Request, ...rest: never[]) => Promise<Response>>(
  handler: F
): (request: Request, ...rest: RestAfterRequest<Parameters<F>>) => ReturnType<F> {
  return (request: Request, ...rest: RestAfterRequest<Parameters<F>>) => {
    const refused = refuseUndeclaredAction(request);
    if (refused) return Promise.resolve(refused) as ReturnType<F>;
    return (handler as unknown as (request: Request, ...rest: unknown[]) => ReturnType<F>)(request, ...rest);
  };
}

/** A handler's parameters after the request (none for a handler that takes none). */
type RestAfterRequest<A extends unknown[]> = A extends [unknown, ...infer Rest] ? Rest : [];

/**
 * Check if a resource exists (type guard)
 */
export function exists<T>(resource: T | null | undefined): resource is T {
  return resource != null;
}
