/**
 * QueryClient factory for TanStack Query.
 *
 * A factory rather than a module-level singleton, so each test has a client of
 * its own. Window-focus revalidation is off, and a modest `staleTime` keeps
 * reads from refetching each time a view opens.
 *
 * `QueryClient` comes from `@tanstack/query-core`, the class
 * `@tanstack/angular-query` re-exports.
 */

import { QueryClient } from '@tanstack/query-core'

export function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000, // matches the app's "fresh enough" feel
        refetchOnWindowFocus: false,
        retry: 1,
      },
    },
  })
}
