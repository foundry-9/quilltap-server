/**
 * Request Context Middleware
 *
 * Provides request context (user, repositories, session) to API route handlers.
 * Ensures server readiness before processing requests.
 */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getServerSession, type ExtendedSession } from '@/lib/auth/session';
import { getRepositoriesSafe, type RepositoryContainer } from '@/lib/repositories/factory';
import { startupState, type StartupStop } from '@/lib/startup/startup-state';
import { logger } from '@/lib/logger';
import { validationError, serverError, badRequest } from '@/lib/api/responses';
import { guardRequestBodyParsers, RequestBodyParseError } from '@/lib/api/request-body';
import type { User } from '@/lib/schemas/types';
import { ProjectStoreUnavailableError } from '@/lib/projects/project-store/schema';
import { GroupStoreUnavailableError } from '@/lib/groups/group-store/schema';
import { CharacterVaultUnavailableError } from '@/lib/characters/vault/layout';
import { CharacterArchivedError } from '@/lib/characters/archive-guard';
import { refuseUndeclaredAction } from './actions';

const contextLogger = logger.child({ module: 'api-context-middleware' });

/**
 * Wait for server startup to complete before processing requests.
 * This ensures plugins and providers are fully loaded.
 */
async function ensureServerReady(): Promise<void> {
  // Without a resolved key, startup stops before readiness (instrumentation
  // returns early) and only the operator can move it on — through /setup or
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
      contextLogger.warn('Server startup not complete after 30s, proceeding anyway', {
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

/**
 * Type for route handlers with context
 */
export type ContextHandler<T = NextResponse> = (
  request: NextRequest,
  context: RequestContext
) => Promise<T>;

/**
 * Type for route handlers with context and route params
 */
export type ContextParamsHandler<P = Record<string, string | string[]>, T = NextResponse> = (
  request: NextRequest,
  context: RequestContext,
  params: P
) => Promise<T>;

// ============================================================================
// Internal helpers
// ============================================================================

type ContextBuildResult = { context: RequestContext } | { response: NextResponse };

/**
 * The readiness gate every request that runs app or plugin code passes first:
 * wait for start-up (`ensureServerReady`), then answer at once while the
 * database key is not resolved — **423** `{ error: 'Locked', unlockUrl,
 * pepperState }` while a passphrase is pending, **503** `{ error: 'Setup
 * required', setupUrl, pepperState }` while first-run setup is needed — or
 * while start-up has stopped for good — **503** `{ error: 'Start-up stopped',
 * reason, errorMessage, statusUrl }` plus `instanceLockConflict` or
 * `versionGuardBlock` (`startupState.getStartupStop()`). A start-up that is
 * still running is waited for up to 30 seconds and then let through, as
 * before. Returns that early response, or null when the request may go on.
 * Any other error is thrown. `buildRequestContext` (every `/api/v1/` route with a
 * context) and `/api/plugin-routes/[...path]` both call it; it is the one
 * copy of the gate.
 */
export async function checkServerReadiness(): Promise<NextResponse | null> {
  try {
    await ensureServerReady();
  } catch (error) {
    if (error instanceof StartupStoppedError) {
      // Same family as the setup 503: an `error` string plus what the
      // start-up screen already shows for this state.
      const { reason, errorMessage, instanceLockConflict, versionGuardBlock } = error.stop;
      return NextResponse.json(
        {
          error: 'Start-up stopped',
          reason,
          errorMessage,
          statusUrl: '/api/v1/system/startup-status',
          ...(instanceLockConflict ? { instanceLockConflict } : {}),
          ...(versionGuardBlock ? { versionGuardBlock } : {}),
        },
        { status: 503 }
      );
    }
    if (error instanceof PepperNotReadyError) {
      // Locked (passphrase pending) answers 423, like /api/health; a key that
      // still needs first-run setup keeps its 503.
      if (error.pepperState === 'needs-passphrase') {
        return NextResponse.json(
          { error: 'Locked', unlockUrl: '/unlock', pepperState: error.pepperState },
          { status: 423 }
        );
      }
      return NextResponse.json(
        { error: 'Setup required', setupUrl: '/setup', pepperState: error.pepperState },
        { status: 503 }
      );
    }
    throw error;
  }
  return null;
}

/**
 * Shared context-building logic: ensures server readiness, validates the
 * session, and resolves the user record. Returns either a ready context or an
 * early-exit response — callers check which they got before proceeding.
 */
async function buildRequestContext(): Promise<ContextBuildResult> {
  const notReady = await checkServerReadiness();
  if (notReady) return { response: notReady };

  const session = await getServerSession();

  if (!session?.user?.id) {
    contextLogger.error('Failed to get user session');
    return { response: NextResponse.json({ error: 'Internal server error' }, { status: 500 }) };
  }

  const repos = await getRepositoriesSafe();
  const user = await repos.users.findById(session.user.id);

  if (!user) {
    contextLogger.warn('User not found', { userId: session.user.id });
    return { response: NextResponse.json({ error: 'User not found' }, { status: 500 }) };
  }

  return { context: { user, repos, session } };
}

// ============================================================================
// Public API
// ============================================================================

/**
 * Wrap an API route handler with context
 */
export async function withContext<T>(
  handler: ContextHandler<T>
): Promise<T | NextResponse> {
  const result = await buildRequestContext();
  if ('response' in result) return result.response;
  return handler({} as NextRequest, result.context);
}

/**
 * Wrap an API route handler with context and params
 */
export async function withContextParams<P extends Record<string, string | string[]>, T>(
  request: NextRequest,
  params: P,
  handler: ContextParamsHandler<P, T>
): Promise<T | NextResponse> {
  const result = await buildRequestContext();
  if ('response' in result) return result.response;
  return handler(request, result.context, params);
}

/**
 * Catch handler errors and return appropriate responses.
 * ZodErrors and unparseable request bodies become 400s; everything else becomes 500.
 */
async function handleRouteError(
  request: NextRequest,
  handlerFn: () => Promise<NextResponse>
): Promise<NextResponse> {
  // Tag the request's own body parsers so a malformed body is told apart
  // from any other SyntaxError the handler might raise (#221).
  guardRequestBodyParsers(request);
  try {
    return await handlerFn();
  } catch (error) {
    if (error instanceof z.ZodError) {
      return validationError(error);
    }
    if (error instanceof RequestBodyParseError) {
      contextLogger.debug(`[${request.method} ${new URL(request.url).pathname}] Unparseable request body`, {
        kind: error.kind,
      });
      return badRequest(error.message);
    }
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
      return NextResponse.json(
        { error: 'Project document store unavailable', projectId: error.projectId },
        { status: 503 },
      );
    }
    if (error instanceof GroupStoreUnavailableError) {
      contextLogger.error(`[${method} ${url}] Group document store unavailable`, {
        groupId: error.groupId,
        officialMountPointId: error.officialMountPointId,
      });
      return NextResponse.json(
        { error: 'Group document store unavailable', groupId: error.groupId },
        { status: 503 },
      );
    }
    if (error instanceof CharacterVaultUnavailableError) {
      contextLogger.error(`[${method} ${url}] Character vault unavailable`, {
        characterId: error.characterId,
        characterDocumentMountPointId: error.characterDocumentMountPointId,
      });
      return NextResponse.json(
        { error: 'Character vault unavailable', characterId: error.characterId },
        { status: 503 },
      );
    }
    // A write that reached an archived character (the tombstone guard) is the
    // caller's conflict, not a crash.
    if (error instanceof CharacterArchivedError) {
      contextLogger.warn(`[${method} ${url}] Write refused: character is archived`, { error: error.message });
      return NextResponse.json(
        { error: 'This character is archived; rehydrate it to make changes.' },
        { status: 409 },
      );
    }
    contextLogger.error(`[${method} ${url}] Unhandled route error`, {}, error instanceof Error ? error : undefined);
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
    request: NextRequest,
    context: RequestContext
  ) => Promise<NextResponse>
): (request: NextRequest) => Promise<NextResponse> {
  return async (request: NextRequest) => {
    const refused = refuseUndeclaredAction(request);
    if (refused) return refused;
    const result = await buildRequestContext();
    if ('response' in result) return result.response;
    return handleRouteError(request, () => handler(request, result.context));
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
    request: NextRequest,
    context: RequestContext,
    params: P
  ) => Promise<NextResponse>
): (
  request: NextRequest,
  context: { params: Promise<P> }
) => Promise<NextResponse> {
  return async (request: NextRequest, context: { params: Promise<P> }) => {
    const refused = refuseUndeclaredAction(request);
    if (refused) return refused;
    const result = await buildRequestContext();
    if ('response' in result) return result.response;
    const params = await context.params;
    return handleRouteError(request, () => handler(request, result.context, params));
  };
}

/**
 * Wrap a route handler that must answer without a request context — before
 * start-up finishes, while the database is locked, or with no user at all
 * (the unlock and setup routes, start-up status, the theme list). It only
 * refuses an undeclared `?action=` (the 400 every other route gives) and then
 * runs the handler as it is: no start-up wait, no session, no error mapping.
 * The handler's parameters after the request are kept, so Next.js sees the
 * same route context; a handler that took no request is given one.
 */
export function createContextFreeHandler<F extends (request: NextRequest, ...rest: never[]) => Promise<Response>>(
  handler: F
): (request: NextRequest, ...rest: RestAfterRequest<Parameters<F>>) => ReturnType<F> {
  return (request: NextRequest, ...rest: RestAfterRequest<Parameters<F>>) => {
    const refused = refuseUndeclaredAction(request);
    if (refused) return Promise.resolve(refused) as ReturnType<F>;
    return (handler as unknown as (request: NextRequest, ...rest: unknown[]) => ReturnType<F>)(request, ...rest);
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
