/**
 * Whether a connection profile can search the web: through the `search_web`
 * tool (the profile permits it and a search provider is configured), or by
 * the provider's own native web search, which needs no search provider.
 *
 * Client-safe and pure; the one place this rule is written for the pickers
 * that warn when the web is out of reach.
 *
 * @module lib/llm/profile-web-reach
 */

/** The parts of a connection profile that decide web search. */
export interface WebReachProfile {
  /** The profile may offer the `search_web` tool. */
  allowWebSearch?: boolean | null
  /** The profile asks for the provider's own web search. */
  useNativeWebSearch?: boolean | null
}

/** True when the profile can search the web, given whether a search provider is configured. */
export function profileCanSearchWeb(
  profile: WebReachProfile,
  { webSearchConfigured }: { webSearchConfigured: boolean },
): boolean {
  return Boolean(profile.useNativeWebSearch) || (webSearchConfigured && Boolean(profile.allowWebSearch))
}
