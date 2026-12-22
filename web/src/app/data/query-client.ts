import type { EnvironmentProviders, Provider } from '@angular/core';
import { provideTanStackQuery } from '@tanstack/angular-query';

import { makeQueryClient } from '@/lib/query/query-client';

/**
 * The app's one query cache (spec 2 §5.4): a `QueryClient` made by the factory
 * the React app uses, `makeQueryClient` (`lib/query/query-client.ts`), so both
 * UIs keep the same defaults. Provided once, at bootstrap.
 */
export function provideQueryClient(): (Provider | EnvironmentProviders)[] {
  return [provideTanStackQuery(makeQueryClient)];
}
