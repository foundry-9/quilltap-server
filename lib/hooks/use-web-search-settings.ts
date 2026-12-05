'use client'

/**
 * The instance-wide web search settings and the installed search providers
 * (`GET /api/v1/settings/web-search`), and the one writer of the global choice.
 * The Settings card, the project page and the chat sidebar all read the
 * provider list from here (#433).
 *
 * @module hooks/use-web-search-settings
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { queryKeys } from '@/lib/query/keys'
import { apiFetch } from '@/lib/query/fetcher'

export const WEB_SEARCH_SETTINGS_URL = '/api/v1/settings/web-search'

/** One installed search provider; only `ready` ones can be chosen. */
export interface WebSearchProviderOption {
  providerName: string
  displayName: string
  requiresApiKey: boolean
  ready: boolean
}

export interface WebSearchSettingsResponse {
  providerName?: string | null
  providers?: WebSearchProviderOption[]
}

/** Read the global choice and the provider list. */
export function useWebSearchSettings() {
  return useQuery({
    queryKey: queryKeys.settings.webSearch,
    queryFn: ({ signal }) => apiFetch<WebSearchSettingsResponse>(WEB_SEARCH_SETTINGS_URL, { signal }),
  })
}

/** Save the global choice (null = automatic); the answer replaces the cached settings. */
export function useSaveWebSearchSettings() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (providerName: string | null) =>
      apiFetch<WebSearchSettingsResponse>(WEB_SEARCH_SETTINGS_URL, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ providerName }),
      }),
    onSuccess: (settings) => {
      queryClient.setQueryData(queryKeys.settings.webSearch, settings)
    },
  })
}
