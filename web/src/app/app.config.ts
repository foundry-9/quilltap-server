import { type ApplicationConfig, provideBrowserGlobalErrorListeners, provideZonelessChangeDetection } from '@angular/core';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query';

/**
 * The query cache's defaults, equal to `makeQueryClient()` in
 * `lib/query/query-client.ts`. That module builds its client from
 * `@tanstack/react-query`, which the Angular app must not bundle; phase A3
 * (spec 2 §5.4) gives both UIs one factory.
 */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        retry: 1,
      },
    },
  });
}

/** Zoneless, standalone, signals: `zone.js` is not installed. */
export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideZonelessChangeDetection(),
    provideTanStackQuery(createQueryClient),
  ],
};
