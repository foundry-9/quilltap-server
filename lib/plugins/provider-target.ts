/**
 * A provider request's target — the provider, the key and the base URL —
 * checked before the host asks the provider anything.
 *
 * The one place a stored key is loaded for a model list or a probe: the
 * provider door (`lib/plugins/provider-door.ts`) resolves every list and
 * every probe here, and `POST /api/v1/models`'s model-management actions do
 * too. One rule for all of them: the provider name is upper-cased; a named
 * key must exist (404 otherwise) and be saved for that provider, or for a
 * legacy name of the same plugin (400 otherwise); a provider that requires a
 * base URL or an API key gets one (400 otherwise), unless the caller says it
 * has its own answer for a missing one (`baseUrlOptional`, `keyOptional`).
 *
 * An unsaved key (`apiKey`, the setup wizard's "test before saving") is used
 * instead of a stored one and never stored. Neither kind of key is ever
 * logged, put in a message or returned anywhere but to the caller.
 *
 * @module plugins/provider-target
 */

import { logger } from '@/lib/logger'
import type { RepositoryContainer } from '@/lib/repositories/factory'
import { requiresApiKey, requiresBaseUrl } from './provider-validation'
import { resolveProviderName } from './provider-catalogue'

/** What the caller asked to reach. */
export interface ProviderTargetInput {
  provider: string
  apiKeyId?: string | null
  /** A key that has not been stored; used instead of `apiKeyId`. */
  apiKey?: string | null
  baseUrl?: string | null
}

export interface ProviderTargetOptions {
  /**
   * A missing base URL is not refused: the caller reaches the provider at its
   * own default address (an embedding profile's "Leave empty for default URL"),
   * or checks the configuration itself.
   */
  baseUrlOptional?: boolean
  /**
   * A missing key is not refused: the caller has its own answer for it (the
   * plugin's built-in model list, or its own configuration check).
   */
  keyOptional?: boolean
}

/** A checked target, or why it cannot be reached (with the HTTP status to answer). */
export type ProviderTargetResult =
  | { ok: true; provider: string; apiKey: string; baseUrl: string | undefined }
  | { ok: false; status: 400 | 404; message: string }

/** Whether a key saved under `keyProvider` belongs to the provider the request names. */
function keyBelongsTo(keyProvider: string, provider: string): boolean {
  if (keyProvider.toUpperCase() === provider) return true
  // A legacy name and the current name are one plugin (`GOOGLE_IMAGEN` → `GOOGLE`).
  return resolveProviderName(keyProvider).toUpperCase() === resolveProviderName(provider).toUpperCase()
}

/**
 * Resolve and check a provider request's target. A stored key's value is
 * read from the key store by id; an unsaved key comes from the request.
 */
export async function resolveProviderTarget(
  repos: Pick<RepositoryContainer, 'connections'>,
  input: ProviderTargetInput,
  options: ProviderTargetOptions = {},
): Promise<ProviderTargetResult> {
  const provider = input.provider.toUpperCase()
  const baseUrl = input.baseUrl || undefined

  let apiKey = ''
  if (input.apiKey) {
    logger.debug('[ProviderTarget] Using an unsaved API key', { provider })
    apiKey = input.apiKey
  } else if (input.apiKeyId) {
    const keyRow = await repos.connections.findApiKeyById(input.apiKeyId)
    if (!keyRow) {
      logger.debug('[ProviderTarget] Named API key not found', { provider })
      return { ok: false, status: 404, message: 'API key not found' }
    }
    // A stored key goes only to the provider it was saved for — the rule a
    // profile save enforces — never to whatever address the request names.
    if (!keyBelongsTo(keyRow.provider, provider)) {
      logger.warn('[ProviderTarget] Named API key belongs to another provider', {
        provider,
        keyProvider: keyRow.provider,
      })
      return { ok: false, status: 400, message: 'API key provider does not match the requested provider' }
    }
    apiKey = keyRow.key_value ?? ''
  }

  if (!options.baseUrlOptional && requiresBaseUrl(provider) && !baseUrl) {
    logger.debug('[ProviderTarget] Base URL required but missing', { provider })
    return { ok: false, status: 400, message: `Base URL is required for ${provider} provider` }
  }
  if (!options.keyOptional && requiresApiKey(provider) && !apiKey) {
    logger.debug('[ProviderTarget] API key required but missing', { provider })
    return { ok: false, status: 400, message: `API key is required for ${provider} provider` }
  }

  logger.debug('[ProviderTarget] Target resolved', {
    provider,
    hasApiKey: !!apiKey,
    unsavedKey: !!input.apiKey,
    hasBaseUrl: !!baseUrl,
  })
  return { ok: true, provider, apiKey, baseUrl }
}
