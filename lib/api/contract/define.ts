/**
 * The API contract's types: what a route, a verb and an operation are.
 *
 * Every `/api/v1/` route, its verbs and the `?action=` names each verb answers
 * are declared once, as data, in `lib/api/contract/resources/` (and the route
 * shapes a factory builds, in `families/`). The dispatch primitives in
 * `lib/api/middleware/actions.ts` take a verb's entry and are typed by it, so a
 * handler table that disagrees with the registry does not compile; the request
 * wrappers answer an undeclared action with a 400 before any handler runs
 * (`check.ts`). Design: docs/developer/features/refactor-4-17-api-contract.md §5.1–§5.3.
 *
 * Data and types only: nothing here touches the database, the file system or
 * Next.js, so the server, the client and the scripts can all import it.
 */

export type Verb = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export const VERBS: readonly Verb[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

export type Effect = 'read' | 'write' | 'destructive';

/**
 * One operation: a verb's default (no `?action=`) or one of its actions.
 * The registry carries names only for now; the metadata is optional until the
 * contract's metadata phase makes `summary` and `effect` required.
 */
export interface OperationSpec {
  /** One line, present tense. */
  readonly summary?: string;
  /** `read` changes no stored state; `write` creates or changes it; `destructive` deletes, overwrites or cannot be undone. */
  readonly effect?: Effect;
}

/** One verb of a route: what it does with no `?action=`, and the actions it answers. */
export interface VerbSpec {
  /** Absent: the verb takes only actions, and a request without one is a 400. */
  readonly default?: OperationSpec;
  /** Absent: the verb takes no actions, and any `?action=` is a 400. */
  readonly actions?: { readonly [action: string]: OperationSpec };
}

/** One route: the verbs its `route.ts` exports. */
export type RouteSpec = { readonly [V in Verb]?: VerbSpec };

/** A route map: path (the route file's directory under `app/`, brackets as written) → route. */
export type RouteMap = { readonly [path: string]: RouteSpec };

export interface ResourceSpec<R extends RouteMap = RouteMap> {
  /** The URL segment after `/api/v1/` (`chats`, `mount-points`, `system`, …). */
  readonly name: string;
  readonly routes: R;
}

/** The action names a verb declares, as a union of string literals. */
export type ActionsOf<S extends VerbSpec> = S extends { readonly actions: infer A } ? Extract<keyof A, string> : never;

/**
 * Declare one resource. The route paths and action names keep their literal
 * types, so `API['/api/v1/tags/[id]'].PUT` is the exact verb entry the
 * dispatch primitives are typed by.
 */
export function defineResource<const R extends RouteMap>(resource: { readonly name: string; readonly routes: R }): ResourceSpec<R> {
  return resource;
}

/** A verb's action table in the registry: each name, with its operation. */
export type ActionSet<A extends string> = { readonly [K in A]: OperationSpec };

/**
 * Name a list of actions, each with no metadata yet. The route families
 * (`families/`) build their tables with it, from a fixed list and the extra
 * names one route adds.
 */
export function actionNames<A extends string>(names: readonly A[]): ActionSet<A> {
  return Object.fromEntries(names.map((name) => [name, {}])) as ActionSet<A>;
}
