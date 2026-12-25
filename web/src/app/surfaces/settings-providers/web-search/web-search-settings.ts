/**
 * The instance-wide web search settings and the installed search providers. The
 * provider select of the Settings card (L23), the project page (L17) and the
 * chat sidebar (L7) reads the list from here (#433); the Settings card saves
 * the global choice itself. Called in an injection context.
 */

import { injectQuery } from '@tanstack/angular-query';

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
