/**
 * Action Parameter Middleware
 *
 * Routes a request by its `?action=` query parameter, typed by the API contract
 * (`lib/api/contract/`). Each primitive takes the verb's registry entry first:
 *
 * ```ts
 * import { API } from '@/lib/api/contract';
 *
 * // POST /api/v1/characters?action=import, or a plain create
 * export const POST = createContextHandler(
 *   withCollectionActionDispatch(API['/api/v1/characters'].POST, { import: handleImport, … }, handleCreate)
 * );
 * ```
 *
 * The handler table must name exactly the actions the entry declares — a
 * missing one and an extra one (spread-in included) are both type errors — and
 * the fallback is required when the entry has a `default` and refused when it
 * has none. A verb with no actions does not dispatch at all: its entry has no
 * `actions`, and the request wrapper (`checkDeclaredAction`, called by
 * `createContextHandler` and friends) answers any `?action=` with a 400 before
 * the handler runs.
 */

import { NextRequest, NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import type { ActionsOf } from '@/lib/api/contract/define';
import { checkDeclaredAction, unknownActionBody } from '@/lib/api/contract/check';
import { errorResponse } from '@/lib/api/responses';
import type { RequestContext } from './context';

const actionLogger = logger.child({ module: 'api-action-middleware' });

/**
 * Handler function type for action dispatch
 */
export type ActionHandler<P = Record<string, string>> = (
  request: NextRequest,
  context: RequestContext,
  params: P
) => Promise<NextResponse>;

/**
 * A verb entry that declares actions. Only the names matter to a dispatch, so
 * an operation's metadata is not part of the constraint.
 */
type SpecWithActions = { readonly actions: { readonly [action: string]: object } };
/** …and a default (no `?action=`), so the dispatch needs a fallback. */
type SpecWithDefault = SpecWithActions & { readonly default: object };
/** …and no default, so the dispatch takes no fallback. */
type SpecWithoutDefault = SpecWithActions & { readonly default?: undefined };

/**
 * A handler table for the verb `S`: every declared action, and nothing else.
 * `H` is inferred from the table itself, so a spread-in key the entry does not
 * declare is caught as surely as a written one.
 */
export type ActionTable<S extends SpecWithActions, H, F> = { [K in keyof H]: K extends ActionsOf<S> ? F : never } & {
  [K in ActionsOf<S>]: F;
};

/**
 * Extract the action parameter from a request URL
 *
 * @param request - The incoming request
 * @returns The action parameter value or null if not present
 */
export function getActionParam(request: NextRequest): string | null {
  return request.nextUrl.searchParams.get('action');
}

/**
 * The one 400 every unknown `?action=` in the API answers with; the body is
 * the contract's (`unknownActionBody`).
 */
function unknownActionResponse(
  request: NextRequest,
  action: string,
  availableActions: readonly string[]
): NextResponse {
  actionLogger.warn('Unknown action requested', {
    action,
    availableActions,
    method: request.method,
    path: request.nextUrl.pathname,
  });

  const body = unknownActionBody(action, availableActions);
  return errorResponse(body.error, 400, { extra: { availableActions: body.availableActions } });
}

/**
 * The 400 for an undeclared `?action=`, or null when the request may go on.
 *
 * Called by the request wrappers (`createContextHandler`,
 * `createContextParamsHandler`, `createContextFreeHandler`) before anything
 * else, so a verb's handler never sees an action its registry entry does not
 * declare. See `lib/api/contract/check.ts` for the rules.
 */
export function refuseUndeclaredAction(request: NextRequest): NextResponse | null {
  // `nextUrl`, as `getActionParam` reads it, so the wrapper and the dispatcher see one URL.
  const check = checkDeclaredAction({ method: request.method, url: request.nextUrl.href });
  if (check.ok) {
    if (check.action !== null && check.route === null) {
      actionLogger.debug('Action on a path outside the API registry; not checked', {
        action: check.action,
        method: request.method,
        path: request.nextUrl.pathname,
      });
    }
    return null;
  }
  return unknownActionResponse(request, check.action, check.body.availableActions);
}

/**
 * The 400 body for a route that takes only actions and was called without one.
 */
function actionRequiredResponse(
  request: NextRequest,
  availableActions: readonly string[]
): NextResponse {
  actionLogger.warn('No action param and no default handler', {
    method: request.method,
    path: request.nextUrl.pathname,
    availableActions,
  });

  return errorResponse('Action parameter required', 400, { extra: { availableActions: [...availableActions] } });
}

function dispatch<R extends Response>(
  request: NextRequest,
  handlers: Record<string, () => Promise<R>>,
  fallback: (() => Promise<R>) | undefined
): Promise<R | NextResponse> {
  const action = getActionParam(request);
  const availableActions = Object.keys(handlers);

  if (action === null) {
    if (fallback) {
      return fallback();
    }
    return Promise.resolve(actionRequiredResponse(request, availableActions));
  }

  if (Object.prototype.hasOwnProperty.call(handlers, action)) {
    actionLogger.debug('Dispatching action', { action, method: request.method, path: request.nextUrl.pathname });
    return handlers[action]();
  }

  return Promise.resolve(unknownActionResponse(request, action, availableActions));
}

/**
 * Dispatch a request to one of a map of action thunks by its `?action=` param.
 *
 * This is the single source of truth for how `?action=` is interpreted:
 *
 * - **No `action` parameter at all** → `fallback` (the plain CRUD verb: list,
 *   create, update, delete the entity). Without a fallback the route takes only
 *   actions, and the answer is a 400 `Action parameter required`.
 * - **A known action** → its thunk.
 * - **Anything else** — an unknown name, *or a bare `?action=`* — → a 400
 *   `Unknown action` listing the actions that exist. The request wrapper has
 *   already refused an action the registry does not declare; this is the same
 *   rule, kept where the table is.
 *
 * An unknown action must never fall through to the fallback: on a `DELETE`
 * route the fallback deletes the whole entity, on a `POST` route it creates
 * one, and on a `GET` route it quietly serves a body the caller did not ask
 * for (Bug 74).
 *
 * Handlers that must load the entity first (to 404 before anything else) do so
 * and then call this with thunks closing over it:
 *
 * ```ts
 * const chat = await repos.chats.findById(chatId);
 * if (!chat) return notFound('Chat');
 * return dispatchAction(req, API['/api/v1/chats/[id]'].POST, {
 *   'regenerate-title': () => handleRegenerateTitle(chatId, chat, ctx),
 *   …
 * }, () => handleUpdate(chatId, chat, ctx));
 * ```
 *
 * The thunks answer `NextResponse` on ordinary JSON routes and plain `Response` where an
 * action streams bytes.
 */
export function dispatchAction<S extends SpecWithDefault, H>(
  request: NextRequest,
  spec: S,
  handlers: ActionTable<S, H, () => Promise<NextResponse>>,
  fallback: () => Promise<NextResponse>
): Promise<NextResponse>;
export function dispatchAction<S extends SpecWithoutDefault, H>(
  request: NextRequest,
  spec: S,
  handlers: ActionTable<S, H, () => Promise<NextResponse>>
): Promise<NextResponse>;
export function dispatchAction<S extends SpecWithDefault, H>(
  request: NextRequest,
  spec: S,
  handlers: ActionTable<S, H, () => Promise<Response>>,
  fallback: () => Promise<Response>
): Promise<Response>;
export function dispatchAction<S extends SpecWithoutDefault, H>(
  request: NextRequest,
  spec: S,
  handlers: ActionTable<S, H, () => Promise<Response>>
): Promise<Response>;
export function dispatchAction(
  request: NextRequest,
  _spec: SpecWithActions,
  handlers: Record<string, () => Promise<Response>>,
  fallback?: () => Promise<Response>
): Promise<Response> {
  return dispatch(request, handlers, fallback);
}

/**
 * Create a handler that dispatches to action-specific handlers taking
 * `(request, context, params)`. The same rules as `dispatchAction`.
 *
 * @example
 * ```ts
 * export const POST = createContextParamsHandler<{ id: string }>(
 *   withActionDispatch(API['/api/v1/characters/[id]/wardrobe'].POST, { duplicate: handleDuplicate, … }, handleCreate)
 * );
 * ```
 */
export function withActionDispatch<S extends SpecWithDefault, H, P = Record<string, string>>(
  spec: S,
  actions: ActionTable<S, H, ActionHandler<P>>,
  defaultHandler: ActionHandler<P>
): ActionHandler<P>;
export function withActionDispatch<S extends SpecWithoutDefault, H, P = Record<string, string>>(
  spec: S,
  actions: ActionTable<S, H, ActionHandler<P>>
): ActionHandler<P>;
export function withActionDispatch<P>(
  _spec: SpecWithActions,
  actions: Record<string, ActionHandler<P>>,
  defaultHandler?: ActionHandler<P>
): ActionHandler<P> {
  return (request: NextRequest, context: RequestContext, params: P) => {
    const thunks = Object.fromEntries(
      Object.entries(actions).map(([name, handler]) => [name, () => handler(request, context, params)])
    );
    return dispatch(
      request,
      thunks,
      defaultHandler ? () => defaultHandler(request, context, params) : undefined
    );
  };
}

/**
 * `withActionDispatch` for collection endpoints (no route params), in the shape
 * `createContextHandler` takes.
 */
export function withCollectionActionDispatch<S extends SpecWithDefault, H>(
  spec: S,
  actions: ActionTable<S, H, ActionHandler<Record<string, never>>>,
  defaultHandler: ActionHandler<Record<string, never>>
): (request: NextRequest, context: RequestContext) => Promise<NextResponse>;
export function withCollectionActionDispatch<S extends SpecWithoutDefault, H>(
  spec: S,
  actions: ActionTable<S, H, ActionHandler<Record<string, never>>>
): (request: NextRequest, context: RequestContext) => Promise<NextResponse>;
export function withCollectionActionDispatch(
  spec: SpecWithActions,
  actions: Record<string, ActionHandler<Record<string, never>>>,
  defaultHandler?: ActionHandler<Record<string, never>>
): (request: NextRequest, context: RequestContext) => Promise<NextResponse> {
  const dispatchHandler = (withActionDispatch as (
    s: SpecWithActions,
    a: Record<string, ActionHandler<Record<string, never>>>,
    d?: ActionHandler<Record<string, never>>
  ) => ActionHandler<Record<string, never>>)(spec, actions, defaultHandler);
  return (request: NextRequest, context: RequestContext) => {
    return dispatchHandler(request, context, {} as Record<string, never>);
  };
}

/**
 * Type guard to check if an action is valid
 *
 * @param action - Action string to check
 * @param validActions - Array of valid action names
 * @returns True if action is in the valid list
 */
export function isValidAction<T extends string>(
  action: string | null,
  validActions: readonly T[]
): action is T {
  return action !== null && (validActions as readonly string[]).includes(action);
}

/**
 * Get all query parameters except 'action'
 *
 * Useful when actions need to access other query params.
 *
 * @param request - The incoming request
 * @returns Object with all query params except action
 */
export function getQueryParamsWithoutAction(
  request: NextRequest
): Record<string, string> {
  const params: Record<string, string> = {};

  request.nextUrl.searchParams.forEach((value, key) => {
    if (key !== 'action') {
      params[key] = value;
    }
  });

  return params;
}
