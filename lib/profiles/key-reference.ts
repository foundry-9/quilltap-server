/**
 * The one check every profile kind makes of the API key a save names
 * (refactor 4.17 profile kernel, §5.4): the key exists, and it was saved for
 * the profile's provider. Connection profiles have applied this rule since
 * before 4.17; the route factory applies it to image and embedding profiles
 * too, which used to check only that the key existed.
 *
 * "Saved for the profile's provider" is the catalogue's comparison
 * (`isSameProvider`), the one the provider door applies to a request: a
 * legacy name and the name it resolves to are one provider, so a key saved
 * under `GOOGLE` serves a profile that still carries `GOOGLE_IMAGEN`.
 *
 * Server only: it reads the provider catalogue.
 *
 * @module profiles/key-reference
 */

import type { RepositoryContainer } from '@/lib/repositories/factory'
import { logger } from '@/lib/logger'
import { isSameProvider } from '@/lib/plugins/provider-catalogue'

/** A save the database refuses: the status and the sentence the route answers with. */
export interface ProfileSaveRefusal {
  status: 400 | 404
  message: string
}

export const KEY_NOT_FOUND_MESSAGE = 'API key not found'
export const KEY_PROVIDER_MISMATCH_MESSAGE = 'API key provider does not match profile provider'

/**
 * Refuse a named key that is not stored (404) or was stored for another
 * provider (400). An absent or cleared key passes. `provider` is the
 * profile's provider after the write.
 */
export async function checkProfileKeyReference(
  repos: Pick<RepositoryContainer, 'connections'>,
  apiKeyId: string | null | undefined,
  provider: string,
): Promise<ProfileSaveRefusal | null> {
  if (!apiKeyId) return null
  const key = await repos.connections.findApiKeyById(apiKeyId)
  if (!key) {
    logger.debug('[Profile key reference] Named API key not found', { apiKeyId })
    return { status: 404, message: KEY_NOT_FOUND_MESSAGE }
  }
  if (!isSameProvider(key.provider, provider)) {
    logger.debug('[Profile key reference] Named API key belongs to another provider', {
      apiKeyId,
      keyProvider: key.provider,
      profileProvider: provider,
    })
    return { status: 400, message: KEY_PROVIDER_MISMATCH_MESSAGE }
  }
  logger.debug('[Profile key reference] Named API key accepted', { apiKeyId, provider })
  return null
}
