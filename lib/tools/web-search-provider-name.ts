/**
 * Which names a `search_web` provider choice may store.
 *
 * Every write of a choice is checked here: the instance-wide one
 * (`PUT /api/v1/settings/web-search`, through
 * {@link InstalledSearchProviderNameSchema}), a project's
 * `webSearchProviderName` (the project `PUT`) and a chat's (the chat `PUT`),
 * both through {@link isInstalledSearchProvider} in their handlers. The name
 * must belong to an installed search provider plugin. One installed without an
 * API key is accepted — the key may come later, and `resolveSearchProvider`
 * passes over a choice that cannot run. `null` (inherit / automatic) is never
 * checked. Restores and imports do not come through here: a backup may name a
 * plugin this instance lacks, and the resolver passes over such a name.
 *
 * The chat and project checks sit in their handlers, not in the route schemas,
 * so the schemas stay free of the plugin registry's import chain.
 *
 * @module tools/web-search-provider-name
 */

import { logger } from '@/lib/logger'
import { searchProviderRegistry } from '@/lib/plugins/search-provider-registry'
import { WebSearchProviderNameSchema } from '@/lib/schemas/settings.types'

/** The refusal for a name no installed search plugin has. */
export const UNKNOWN_SEARCH_PROVIDER_MESSAGE = 'Unknown web search provider: no installed search plugin has that name'

/** Whether `name` is an installed search provider's `metadata.providerName` (ready or not). */
export function isInstalledSearchProvider(name: string): boolean {
  const installed = !!searchProviderRegistry.getProvider(name)
  if (!installed) {
    logger.debug('Web search provider choice names no installed provider', {
      provider: name,
      installed: searchProviderRegistry.getAllProviders().map((p) => p.metadata.providerName),
    })
  }
  return installed
}

/**
 * A provider name for a write: trimmed, 1–100 characters, and installed.
 * Callers add `.nullable()`; null means "automatic" and is never checked.
 */
export const InstalledSearchProviderNameSchema = WebSearchProviderNameSchema.refine(
  isInstalledSearchProvider,
  { message: UNKNOWN_SEARCH_PROVIDER_MESSAGE },
)
