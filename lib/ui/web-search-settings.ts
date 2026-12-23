/**
 * The web search settings' address and answer (`GET` and `PUT
 * /api/v1/settings/web-search`), shared by React's hooks
 * (`lib/hooks/use-web-search-settings.ts`) and the Angular app (5.0 port).
 *
 * @module lib/ui/web-search-settings
 */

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
