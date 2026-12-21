/**
 * The API contract's types: what a route, a verb and an operation are.
 *
 * Every `/api/v1/` route, its verbs and the `?action=` names each verb answers
 * are declared once, as data, in `lib/api/contract/resources/` (and the route
 * shapes a factory builds, in `families/`). The dispatch primitives in
 * `lib/api/middleware/actions.ts` take a verb's entry and are typed by it, so a
 * handler table that disagrees with the registry does not compile; the request
 * wrappers answer an undeclared action with a 400 before any handler runs
 * (`check.ts`). Design: docs/developer/features/complete/refactor-4-17-api-contract.md §5.1–§5.4, §5.9.
 *
 * Data and types only: nothing here touches the database, the file system or
 * Next.js, so the server, the client and the scripts can all import it.
 */

import type { ZodType } from 'zod';
import type { ResponseName } from './responses';

export type Verb = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export const VERBS: readonly Verb[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

export type Effect = 'read' | 'write' | 'destructive';

/** What an operation answers with: a JSON body (the default), a server-sent event stream, or stored bytes. */
export type Returns = 'json' | 'sse' | 'bytes';

/**
 * One operation: a verb's default (no `?action=`) or one of its actions.
 * Write it with `read`, `write` or `destructive` below.
 */
export interface OperationSpec {
  /** One line, present tense; says when the operation calls a provider. */
  readonly summary: string;
  /** `read` changes no stored state; `write` creates or changes it; `destructive` deletes, overwrites or cannot be undone. */
  readonly effect: Effect;
  /** Kept for scripts and agents: nothing in the web client calls it. Set by hand, never derived. */
  readonly agentOnly?: true;
  /** Absent: `'json'`. */
  readonly returns?: Returns;
  /**
   * The JSON body's schema, when the route parses its body with one Zod
   * constant. The route imports the same object (`lib/api/contract/schemas/`,
   * or a module the layer map places as low), so the two never disagree.
   */
  readonly input?: ZodType;
  /**
   * The query parameters other than `action`. Where the route parses them with
   * a Zod constant it is that constant; where it reads them one by one it is a
   * description of exactly what it reads, which the route does not parse with.
   * `__tests__/unit/lib/api/contract/query-params.test.ts` holds its keys to
   * the names the route reads.
   */
  readonly query?: ZodType;
  /**
   * The shared type of the JSON body the operation answers with on success,
   * by name: one of `ResponseTypes`' keys (`lib/api/contract/responses/`).
   * Declared where §5.9 of the API-contract spec asks for it (the CLI calls
   * the operation, or three or more client call sites do); the handler builds
   * its body as that type and the clients read it as that type.
   * `__tests__/unit/lib/api/contract/responses.test.ts` holds each name to
   * one declaration, in that folder.
   */
  readonly response?: ResponseName;
}

/** What an operation may carry besides its summary and effect. */
export type OperationOptions = Omit<OperationSpec, 'summary' | 'effect'>;

/** An operation that changes no stored state (it may call a provider). */
export function read(summary: string, options: OperationOptions = {}): OperationSpec {
  return { summary, effect: 'read', ...options };
}

/** An operation that creates or changes stored state. */
export function write(summary: string, options: OperationOptions = {}): OperationSpec {
  return { summary, effect: 'write', ...options };
}

/** An operation that deletes, overwrites without history, restores, or cannot be undone by another call. */
export function destructive(summary: string, options: OperationOptions = {}): OperationSpec {
  return { summary, effect: 'destructive', ...options };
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

/** A route map: path (`/api` and the route file's directory under `server/routes/`, brackets as written) → route. */
export type RouteMap = { readonly [path: string]: RouteSpec };

export interface ResourceSpec<R extends RouteMap = RouteMap> {
  /** The URL segment after `/api/v1/` (`chats`, `mount-points`, `system`, …). */
  readonly name: string;
  /** The feature's house name (CLAUDE.md's table), where it has one: `mount-points` is The Scriptorium. */
  readonly houseName?: string;
  /** One line: what the resource is. */
  readonly summary: string;
  readonly routes: R;
}

/** The action names a verb declares, as a union of string literals. */
export type ActionsOf<S> = S extends { readonly actions: infer A } ? Extract<keyof A, string> : never;

/**
 * Declare one resource. The route paths and action names keep their literal
 * types, so `API['/api/v1/tags/[id]'].PUT` is the exact verb entry the
 * dispatch primitives are typed by.
 */
export function defineResource<const R extends RouteMap>(resource: ResourceSpec<R>): ResourceSpec<R> {
  return resource;
}

/** A verb's action table in the registry: each name, with its operation. */
export type ActionSet<A extends string> = { readonly [K in A]: OperationSpec };
