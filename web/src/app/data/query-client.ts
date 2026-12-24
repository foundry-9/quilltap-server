import type { EnvironmentProviders, Provider } from '@angular/core';
import { provideTanStackQuery } from '@tanstack/angular-query';

import { makeQueryClient } from '@/lib/query/query-client';

/**
 * The app's one query cache (spec 2 §5.4): a `QueryClient` made by
 * `makeQueryClient` (`lib/query/query-client.ts`), which holds its defaults.
 * Provided once, at bootstrap.
 */
export function provideQueryClient(): (Provider | EnvironmentProviders)[] {
  return [provideTanStackQuery(makeQueryClient)];
}
