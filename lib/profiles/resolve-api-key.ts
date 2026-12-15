/**
 * The server half of profile usability: the provider's key requirement read
 * from the provider catalogue, and the decrypted key a profile sends.
 *
 * SERVER ONLY. It reads the provider catalogue (and through it the plugin
 * registries) and the key store; a `'use client'` file must never import it,
 * directly or through another module
 * (`__tests__/unit/architecture/client-server-only-modules.test.ts`). The
 * pure questions are in `lib/profiles/usability.ts`.
 *
 * Every image path asks here (story backgrounds, avatars, wardrobe and item
 * pictures, the `generate_image` tool, the avatar preview, the Concierge's
 * image understudy), so a plugin whose image provider needs no key works
 * without one, and receives `''` as its key (the plugin SDK's contract). For
 * a provider that needs a key, and for one no installed plugin answers to,
 * each path behaves as it did when "usable" meant "has an `apiKeyId`".
 *
 * Design: docs/developer/features/complete/refactor-4-17-profile-kernel.md §5.8.
 *
 * @module profiles/resolve-api-key
 */

import { logger } from '@/lib/logger'
import { providerConfigRequirements } from '@/lib/plugins/provider-catalogue'
import {
  isProfileUsable,
  profileNeedsKey,
  type KeyedProfile,
  type ProfileKeyRule,
  type ProviderKeyFacts,
} from './usability'

const LOG_CONTEXT = 'profiles.resolve-api-key'

/** The profile fields the server questions read. */
export interface StoredKeyedProfile extends KeyedProfile {
  id?: string
  provider?: string | null
}

/**
 * Why a profile could not give the key it should send. `no-key`: its
 * provider needs a key (or is unknown) and the profile names none.
 * `key-missing`: the profile names a key whose row is gone or holds no value.
 */
export type ProfileApiKeyFailure = 'no-key' | 'key-missing'

export type ProfileApiKeyResult =
  | { ok: true; apiKey: string }
  | { ok: false; reason: ProfileApiKeyFailure }

/** The key store, as far as key resolution reads it. */
export interface ProfileKeyRepos {
  connections: {
    findApiKeyById(id: string): Promise<{ key_value?: string | null } | null>
  }
}

/** The installed provider's key facts, or null when no plugin answers to it. */
function keyFactsFor(profile: StoredKeyedProfile): ProviderKeyFacts | null {
  if (!profile.provider) return null
  const configRequirements = providerConfigRequirements(profile.provider)
  return configRequirements ? { configRequirements } : null
}

/**
 * Whether the stored profile must carry a key, with the plugins installed
 * now: not when its kind says the row needs none (a Courier connection
 * profile), otherwise when its provider requires one or no installed plugin
 * answers to it. Key association asks this before it offers a key.
 */
export function storedProfileNeedsKey<P extends StoredKeyedProfile>(
  profile: P,
  rule?: ProfileKeyRule<P> | null,
): boolean {
  return profileNeedsKey(profile, keyFactsFor(profile), rule)
}

/**
 * Whether the stored profile can be used with the plugins installed now: it
 * carries a key, or its provider (as the catalogue knows it) needs none.
 */
export function isStoredProfileUsable<P extends StoredKeyedProfile>(
  profile: P,
  rule?: ProfileKeyRule<P> | null,
): boolean {
  // A profile with a key is usable whatever its provider; the catalogue is
  // asked only about a profile without one.
  if (profile.apiKeyId) return true
  const usable = isProfileUsable(profile, keyFactsFor(profile), rule)
  logger.debug('[Profiles] Keyless usability checked', {
    context: LOG_CONTEXT,
    profileId: profile.id,
    provider: profile.provider ?? null,
    usable,
  })
  return usable
}

/**
 * The decrypted API key a profile sends. A key the profile names is read and
 * sent (and fails as `key-missing` when its row is gone or empty), whatever
 * the provider; without one, a provider that needs no key gets `''` and any
 * other fails as `no-key`. Never logs the key, and never puts it in a
 * failure.
 */
export async function resolveProfileApiKey<P extends StoredKeyedProfile>(
  repos: ProfileKeyRepos,
  profile: P,
  rule?: ProfileKeyRule<P> | null,
): Promise<ProfileApiKeyResult> {
  if (profile.apiKeyId) {
    const row = await repos.connections.findApiKeyById(profile.apiKeyId)
    if (!row?.key_value) {
      logger.debug('[Profiles] The profile\'s API key row is gone or empty', {
        context: LOG_CONTEXT,
        profileId: profile.id,
        apiKeyId: profile.apiKeyId,
      })
      return { ok: false, reason: 'key-missing' }
    }
    return { ok: true, apiKey: row.key_value }
  }

  if (profileNeedsKey(profile, keyFactsFor(profile), rule)) {
    logger.debug('[Profiles] The profile has no API key and its provider needs one', {
      context: LOG_CONTEXT,
      profileId: profile.id,
      provider: profile.provider ?? null,
    })
    return { ok: false, reason: 'no-key' }
  }

  logger.debug('[Profiles] The profile\'s provider needs no API key; sending none', {
    context: LOG_CONTEXT,
    profileId: profile.id,
    provider: profile.provider ?? null,
  })
  return { ok: true, apiKey: '' }
}
