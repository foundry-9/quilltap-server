/**
 * A provider request's target — the provider, the stored key it names and the
 * base URL — checked before the host asks the provider anything.
 *
 * Shared by every route that addresses a provider directly rather than through
 * a saved connection profile: `POST /api/v1/models` (listing a provider's
 * models, and model management) and `GET /api/v1/embedding-profiles?action=
 * fetch-models`. One rule for all of them: the provider name is upper-cased;
 * a named key must be one of the user's (404 otherwise) and saved for that
 * provider (400 otherwise); a provider that
 * requires a base URL or an API key gets one (400 otherwise). A caller whose
 * blank base URL means "the provider's own default" says so with
 * `baseUrlOptional`.
 *
 * @module plugins/provider-target
 */

import { logger } from '@/lib/logger'
import type { RepositoryContainer } from '@/lib/repositories/factory'
import { requiresApiKey, requiresBaseUrl } from './provider-validation'

/** What the caller asked to reach. */
export interface ProviderTargetInput {
  provider: string
  apiKeyId?: string | null
  baseUrl?: string | null
}

export interface ProviderTargetOptions {
  /**
   * A missing base URL is not refused: the caller reaches the provider at its
   * own default address (an embedding profile's "Leave empty for default URL").
   */
  baseUrlOptional?: boolean
}

/** A checked target, or why it cannot be reached (with the HTTP status to answer). */
export type ProviderTargetResult =
  | { ok: true; provider: string; apiKey: string; baseUrl: string | undefined }
  | { ok: false; status: 400 | 404; message: string }

/**
 * Resolve and check a provider request's target. The key's value is read from
 * the user's stored keys and never comes from the request.
 */
export async function resolveProviderTarget(
  repos: Pick<RepositoryContainer, 'connections'>,
  userId: string,
  input: ProviderTargetInput,
  options: ProviderTargetOptions = {},
): Promise<ProviderTargetResult> {
  const provider = input.provider.toUpperCase()
  const baseUrl = input.baseUrl || undefined

  let apiKey = ''
  if (input.apiKeyId) {
    const keyRow = await repos.connections.findApiKeyByIdAndUserId(input.apiKeyId, userId)
    if (!keyRow) {
      logger.debug('[ProviderTarget] Named API key not found', { provider })
      return { ok: false, status: 404, message: 'API key not found' }
    }
    // A stored key goes only to the provider it was saved for — the rule a
    // profile save enforces — never to whatever address the request names.
    if (keyRow.provider.toUpperCase() !== provider) {
      logger.warn('[ProviderTarget] Named API key belongs to another provider', {
        provider,
        keyProvider: keyRow.provider,
      })
      return { ok: false, status: 400, message: 'API key provider does not match the requested provider' }
    }
    apiKey = keyRow.key_value
  }

  if (!options.baseUrlOptional && requiresBaseUrl(provider) && !baseUrl) {
    logger.debug('[ProviderTarget] Base URL required but missing', { provider })
    return { ok: false, status: 400, message: `Base URL is required for ${provider} provider` }
  }
  if (requiresApiKey(provider) && !apiKey) {
    logger.debug('[ProviderTarget] API key required but missing', { provider })
    return { ok: false, status: 400, message: `API key is required for ${provider} provider` }
  }

  logger.debug('[ProviderTarget] Target resolved', { provider, hasApiKey: !!apiKey, hasBaseUrl: !!baseUrl })
  return { ok: true, provider, apiKey, baseUrl }
}
