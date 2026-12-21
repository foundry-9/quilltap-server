/**
 * The unknown-action 400, decided from the registry before any handler runs.
 *
 * `createContextHandler`, `createContextParamsHandler` and
 * `createContextFreeHandler` (`lib/api/middleware/context.ts`) call
 * `checkDeclaredAction` first — before the start-up wait and the 423 — so an
 * invented `?action=` is the caller's error on every verb of every route,
 * whatever state the server is in. A verb that takes no actions has no
 * `actions` in its entry and refuses every `?action=`; that is how a handler
 * says "no actions": it does not.
 *
 * The rules:
 * 1. No `action` parameter: pass.
 * 2. The path matches a registry route and the action is declared on the
 *    request's verb: pass.
 * 3. Otherwise: 400 `{ error: 'Unknown action: <name>', availableActions }`,
 *    listing the verb's declared names (`[]` when it has none). A bare
 *    `?action=` is an unknown action named ''.
 * 4. A path that matches no route passes (the caller logs it). The router
 *    (`server/http/router.ts`) sends a request only to a route file whose
 *    pattern matches, and every route file
 *    has an entry, so only a test with an invented URL reaches this.
 *
 * Data only: the caller turns the refusal into a response.
 */
import { matchRoute, verbSpecOf, type ApiPath } from './index';

/** The body of every unknown-action 400 in the API. `availableActions` sits at the top level, where clients have always read it. */
export interface UnknownActionBody {
  error: string;
  availableActions: string[];
}

export function unknownActionBody(action: string, availableActions: readonly string[]): UnknownActionBody {
  return { error: `Unknown action: ${action}`, availableActions: [...availableActions] };
}

export type ActionCheck =
  | { ok: true; action: string | null; route: ApiPath | null }
  | { ok: false; action: string; route: ApiPath; status: 400; body: UnknownActionBody };

/** Check a request's `?action=` against its route's entry. `HEAD` is checked as `GET`, which answers it. */
export function checkDeclaredAction(request: { method: string; url: string }): ActionCheck {
  const url = new URL(request.url);
  const action = url.searchParams.get('action');
  if (action === null) return { ok: true, action, route: null };

  const route = matchRoute(url.pathname);
  if (route === null) return { ok: true, action, route };

  const method = request.method.toUpperCase();
  const spec = verbSpecOf(route, method === 'HEAD' ? 'GET' : method);
  const declared = spec?.actions ? Object.keys(spec.actions) : [];
  if (Object.prototype.hasOwnProperty.call(spec?.actions ?? {}, action)) return { ok: true, action, route };

  return { ok: false, action, route, status: 400, body: unknownActionBody(action, declared) };
}
