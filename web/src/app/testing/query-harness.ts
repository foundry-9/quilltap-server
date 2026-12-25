/**
 * Spec helpers for code that reads or writes through the query cache.
 * Imported by `*.spec.ts` files only.
 */

import { TestBed } from '@angular/core/testing';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query';
import type { Provider, EnvironmentProviders } from '@angular/core';

/** A JSON answer, as the API sends one. */
export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/** A fresh cache per spec: no retry (a refused request settles at once), nothing kept. */
export function createTestQueryClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
}

/** Configure the test bed with `queryClient` and any further providers. */
export function configureQueryTestBed(
  queryClient: QueryClient,
  providers: (Provider | EnvironmentProviders)[] = [],
): void {
  TestBed.configureTestingModule({ providers: [provideTanStackQuery(() => queryClient), ...providers] });
}

/** Run an `inject…` function where it may inject. */
export function inContext<T>(read: () => T): T {
  return TestBed.runInInjectionContext(read);
}

/** One recorded request. */
export interface RecordedRequest {
  url: string;
  method: string;
  body: unknown;
  signal: AbortSignal | null | undefined;
}

/**
 * A `fetch` that answers by method and address and records what was asked.
 * `routes` maps `"GET /api/v1/x"` to a body, a `Response`, or a function of
 * the request; an address with no route answers 404.
 */
/** What a route answers with: a body, a `Response`, or a function of the request. */
export type RouteAnswer = object | string | number | boolean | null | ((request: RecordedRequest) => unknown);

export function routedFetch(routes: Record<string, RouteAnswer>) {
  const requests: RecordedRequest[] = [];
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    const request: RecordedRequest = {
      url,
      method,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      signal: init?.signal,
    };
    requests.push(request);
    const route = routes[`${method} ${url}`];
    if (route === undefined) return jsonResponse({ error: `No route for ${method} ${url}` }, 404);
    const given = typeof route === 'function' ? (route as (r: RecordedRequest) => unknown)(request) : route;
    // A promised answer is held until it settles; any other is given at once.
    const answer = given instanceof Promise ? ((await given) as unknown) : given;
    return answer instanceof Response ? answer.clone() : jsonResponse(answer);
  };
  return { fetchImpl, requests };
}
