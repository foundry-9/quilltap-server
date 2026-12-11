/**
 * Web capabilities — what a research surface could reach on the web for this
 * user, independent of any connection profile: a search provider that has the
 * API key it needs, and a curl plugin with at least one allowed URL pattern.
 *
 * Shared by the Scenario Builder and the wardrobe's Import from Instructions,
 * whose dialogs warn (rather than block) when the wider world is out of reach.
 * `resolveProfileWebReach` adds the connection profile: what a run on it can
 * actually reach. Each surface applies only its own gate on top.
 *
 * Server-only.
 *
 * @module tools/web-capabilities
 */

import { createServiceLogger } from '@/lib/logging/create-logger'
import { toolRegistry } from '@/lib/plugins/tool-registry'
import type { getRepositories } from '@/lib/repositories/factory'
import { isWebSearchConfigured } from '@/lib/tools/handlers/web-search-handler'
import { profileUsesNativeWebSearch, type NativeWebSearchProfile } from '@/lib/llm/native-web-search'
import type { ConnectionProfile } from '@/lib/schemas/types'
import { getErrorMessage } from '@/lib/error-utils'

const logger = createServiceLogger('WebCapabilities')

/** The curl plugin's config row name. */
const CURL_PLUGIN_NAME = 'qtap-plugin-curl'

export interface WebCapabilities {
  /** A search provider is registered and has its API key, so `search_web` can work on a profile that allows it. */
  webSearchConfigured: boolean
  /** The curl plugin is installed with at least one allowed URL pattern. */
  curlConfigured: boolean
}

/** Never throws: a failed curl lookup reads as "curl unavailable". */
export async function resolveWebCapabilities(
  repos: ReturnType<typeof getRepositories>,
  userId: string,
): Promise<WebCapabilities> {
  const webSearchConfigured = await isWebSearchConfigured(userId)
  let curlConfigured = false
  try {
    if (toolRegistry.hasPlugin('curl')) {
      const config = await repos.pluginConfigs.findByPlugin(CURL_PLUGIN_NAME)
      const patterns = (config?.config as { allowedUrlPatterns?: unknown } | undefined)?.allowedUrlPatterns
      curlConfigured = Array.isArray(patterns) && patterns.length > 0
    }
  } catch (error) {
    logger.warn('Curl capability lookup failed; treating curl as unavailable', {
      userId,
      error: getErrorMessage(error),
    })
  }
  logger.debug('Resolved web capabilities', { webSearchConfigured, curlConfigured })
  return { webSearchConfigured, curlConfigured }
}

/** How the web reaches a run on one connection profile. */
export interface ProfileWebReach {
  /** `search_web`: the profile allows it and a search provider has its key. */
  searchTool: boolean
  /** The provider's own web search: the profile asks and the provider supports it (`profileUsesNativeWebSearch`). */
  nativeSearch: boolean
  /** Fetching pages: the curl plugin is installed with at least one allowed URL pattern. */
  webFetch: boolean
}

/**
 * What a run on this profile can reach on the web, by each route. The one
 * place `search_web` reach (`allowWebSearch` plus a configured search
 * provider) and native reach are combined for a profile; a surface applies
 * only its own gate on top (the Scenario Builder's real mode, the wardrobe's
 * "search the web" box). Never throws.
 */
export async function resolveProfileWebReach(
  repos: ReturnType<typeof getRepositories>,
  userId: string,
  profile: NativeWebSearchProfile & Pick<ConnectionProfile, 'allowWebSearch'>,
): Promise<ProfileWebReach> {
  const [capabilities, nativeSearch] = await Promise.all([
    resolveWebCapabilities(repos, userId),
    profileUsesNativeWebSearch(profile),
  ])
  const reach: ProfileWebReach = {
    searchTool: !!profile.allowWebSearch && capabilities.webSearchConfigured,
    nativeSearch,
    webFetch: capabilities.curlConfigured,
  }
  logger.debug('Resolved profile web reach', { provider: profile.provider, ...reach })
  return reach
}
