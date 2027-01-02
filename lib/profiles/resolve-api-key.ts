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
 * Every kind of profile asks here: the image paths (story backgrounds,
 * avatars, wardrobe and item pictures, the `generate_image` tool, the avatar
 * preview, the Concierge's image understudy), the embedding calls and their
 * held jobs, the background tasks, and every call by a connection profile
 * (`openModelRoute`, `resolveConnectionProfileApiKey`). So a plugin whose image provider needs no key works
 * without one, and receives `''` as its key (the plugin SDK's contract). For
 * a provider that needs a key, and for one no installed plugin answers to,
 * each path behaves as it did when "usable" meant "has an `apiKeyId`".
 *
 * Design: docs/developer/features/complete/refactor-4-17-profile-kernel.md §5.8.
 *
 * @module profiles/resolve-api-key
 */

import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures'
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
 * `key-off`: the key is there and the person has switched it off.
 *
 * A key that could not be read is none of these: the read throws.
 */
export type ProfileApiKeyFailure =
  | { ok: false; reason: 'no-key' | 'key-missing' }
  | { ok: false; reason: 'key-off'; keyLabel: string }

export type ProfileApiKeyResult = { ok: true; apiKey: string } | ProfileApiKeyFailure

/** A stored key, as far as key resolution reads it. */
interface StoredKey {
  key_value?: string | null
  label?: string
  isActive?: boolean
}

/** The key store, as far as key resolution reads it. */
export interface ProfileKeyRepos {
  connections: {
    findApiKeyById(id: string): Promise<StoredKey | null>
  }
}

/** Whether the person has switched this key off. Nothing sends such a key. */
export function isKeySwitchedOff(key: Pick<StoredKey, 'isActive'>): boolean {
  return key.isActive === false
}

/** The sentence for a key that is switched off, and what to do about it. */
export function switchedOffKeyMessage(
  keyLabel: string,
  wayOn = 'Switch it on under API Keys, or choose another key for this profile.',
): string {
  return `The API key "${keyLabel}" is switched off. ${wayOn}`
}

/** One sentence per reason, for the person. */
export function describeKeyFailure(failure: ProfileApiKeyFailure): string {
  switch (failure.reason) {
    case 'no-key':
      return 'No API key configured for this connection profile'
    case 'key-missing':
      return 'API key not found. Choose another key for this profile.'
    case 'key-off':
      return switchedOffKeyMessage(failure.keyLabel)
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
 * sent (and fails as `key-missing` when its row is gone or empty, as `key-off`
 * when it is switched off), whatever the provider; without one, a provider that needs no key gets `''` and any
 * other fails as `no-key`. Never logs the key, and never puts it in a
 * failure.
 *
 * @throws RepositoryReadError | InvalidRowError when the key cannot be read,
 * which is never taken for a key that is gone or off
 */
export async function resolveProfileApiKey<P extends StoredKeyedProfile>(
  repos: ProfileKeyRepos,
  profile: P,
  rule?: ProfileKeyRule<P> | null,
): Promise<ProfileApiKeyResult> {
  if (profile.apiKeyId) {
    const { apiKeyId } = profile
    const row = await withStrictRepositoryFailures(() => repos.connections.findApiKeyById(apiKeyId))
    if (!row?.key_value) {
      logger.debug('[Profiles] The profile\'s API key row is gone or empty', {
        context: LOG_CONTEXT,
        profileId: profile.id,
        apiKeyId: profile.apiKeyId,
      })
      return { ok: false, reason: 'key-missing' }
    }
    if (isKeySwitchedOff(row)) {
      logger.debug('[Profiles] The profile\'s API key is switched off', {
        context: LOG_CONTEXT,
        profileId: profile.id,
        apiKeyId,
      })
      return { ok: false, reason: 'key-off', keyLabel: row.label ?? 'unnamed' }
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
