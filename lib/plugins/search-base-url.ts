/**
 * The base URL a search provider is called with: the one door for it, read by
 * the search itself (`lib/tools/handlers/web-search-handler.ts`, #579) and by
 * the search key test (`POST /api/v1/api-keys/[id]?action=test`, #607), so a
 * key test and a search reach the same address.
 *
 * @module plugins/search-base-url
 */

import type { SearchProviderPlugin } from '@quilltap/plugin-sdk'
import { logger } from '@/lib/logger'
import { rewriteLocalhostUrl } from '@/lib/host-rewrite'
import { pluginRegistry } from './registry'
import { searchProviderRegistry } from './search-provider-registry'

/** Where a search provider's base URL came from. */
export type SearchBaseUrlSource = 'manifest' | 'plugin-config' | 'none'

/** A search provider's base URL, and where it came from. */
export interface ResolvedSearchBaseUrl {
  baseUrl: string | undefined
  source: SearchBaseUrlSource
}

/**
 * The base URL a search provider is called with. No setting holds a search
 * base URL, so it is the plugin's declared default: the manifest's
 * `searchProviderConfig.baseUrlDefault` (found through the plugin that owns
 * the provider, as the loader recorded it), else the `baseUrlDefault` in the
 * plugin's own `config`. A default the plugin declares is its own endpoint,
 * like a chat provider's, so it is not a `safeFetch` URL; it must still be an
 * http(s) URL with no credentials in it, or nothing is passed. It goes
 * through the localhost rewrite, so a search engine on the host machine is
 * reached from Docker or a VM.
 */
export function resolveSearchBaseUrl(provider: SearchProviderPlugin): ResolvedSearchBaseUrl {
  const providerName = provider.metadata.providerName
  const owner = searchProviderRegistry.getOwningPluginName(providerName)
  const manifestDefault = owner ? pluginRegistry.get(owner)?.manifest.searchProviderConfig?.baseUrlDefault : undefined
  const declared: Array<[SearchBaseUrlSource, string | undefined]> = [
    ['manifest', manifestDefault],
    ['plugin-config', provider.config.baseUrlDefault],
  ]
  for (const [source, candidate] of declared) {
    const raw = candidate?.trim()
    if (!raw) continue
    const refusal = searchBaseUrlProblem(raw)
    if (refusal) {
      logger.warn('A search provider\'s declared base URL is not usable; it is not passed on', {
        provider: providerName,
        owner,
        source,
        reason: refusal,
      })
      return { baseUrl: undefined, source: 'none' }
    }
    const baseUrl = rewriteLocalhostUrl(raw)
    logger.debug('Search provider base URL resolved', { provider: providerName, owner, source, rewritten: baseUrl !== raw })
    return { baseUrl, source }
  }
  logger.debug('Search provider declares no base URL', { provider: providerName, owner })
  return { baseUrl: undefined, source: 'none' }
}

/** Why a declared search base URL cannot be used, or null when it can. */
function searchBaseUrlProblem(raw: string): string | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return 'not a URL'
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return `scheme ${url.protocol} is not http or https`
  if (url.username || url.password) return 'it carries credentials'
  return null
}
