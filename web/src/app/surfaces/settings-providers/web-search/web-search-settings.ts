/**
 * The instance-wide web search settings and the installed search providers,
 * and the one writer of the global choice: the port of
 * `lib/hooks/use-web-search-settings.ts`. The Settings card (L23), the project
 * page (L17) and the chat sidebar (L7) all read the provider list from here
 * (#433). Each function is called in an injection context.
 */

import { inject } from '@angular/core';
import { QueryClient, injectMutation, injectQuery } from '@tanstack/angular-query';

import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { WEB_SEARCH_SETTINGS_URL, type WebSearchSettingsResponse } from '@/lib/ui/web-search-settings';

export type { WebSearchProviderOption, WebSearchSettingsResponse } from '@/lib/ui/web-search-settings';

/** Read the global choice and the provider list. */
export function injectWebSearchSettings() {
  return injectQuery(() => ({
    queryKey: queryKeys.settings.webSearch,
    queryFn: ({ signal }: { signal: AbortSignal }) => apiFetch<WebSearchSettingsResponse>(WEB_SEARCH_SETTINGS_URL, { signal }),
  }));
}

/** Save the global choice (null = automatic); the answer replaces the cached settings. */
export function injectSaveWebSearchSettings() {
  const queryClient = inject(QueryClient);
  return injectMutation(() => ({
    mutationFn: (providerName: string | null) =>
      apiFetch<WebSearchSettingsResponse>(WEB_SEARCH_SETTINGS_URL, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ providerName }),
      }),
    onSuccess: (settings: WebSearchSettingsResponse) => {
      queryClient.setQueryData(queryKeys.settings.webSearch, settings);
    },
  }));
}
