/**
 * Whether a profile needs an API key, and whether it can be used as it
 * stands — pure, so the browser and the server ask the same question.
 *
 * "Needs a key" is a provider fact (`configRequirements.requiresApiKey`, read
 * through `providerRequiresApiKey`), not "has an `apiKeyId`": a plugin whose
 * provider runs without a key works without one. The facts are an argument:
 * the server passes what the provider catalogue says
 * (`lib/profiles/resolve-api-key.ts`), the browser what
 * `GET /api/v1/providers` says (`useProvidersQuery` with a `select`). Facts
 * that are missing — the list not loaded, or no installed plugin answers to
 * the provider — count as "needs a key", so such a profile is usable exactly
 * when it carries one, as before keyless providers existed.
 *
 * This module imports nothing server-side; keep it that way, because client
 * code imports it. Design: docs/developer/features/complete/refactor-4-17-profile-kernel.md §5.8.
 *
 * @module profiles/usability
 */

import { providerRequiresApiKey, type ApiKeyConfigRequirements } from '@/lib/llm/api-key-support'

/**
 * What a provider says about keys, as far as these questions read it: the
 * catalogue's `ProviderFacts` and a `GET /api/v1/providers` row both fit.
 */
export interface ProviderKeyFacts {
  configRequirements?: ApiKeyConfigRequirements | null
}

/**
 * The one part of a profile kind's descriptor these questions read: a row
 * that needs no key whatever its provider says (a Courier connection
 * profile). The kind descriptors (`lib/profiles/descriptors.ts`, Phase 9)
 * carry it as `keyless`.
 */
export interface ProfileKeyRule<P> {
  keyless?: (profile: P) => boolean
}

/** The profile fields these questions read. */
export interface KeyedProfile {
  apiKeyId?: string | null
}

/**
 * Whether the profile must carry an API key before it can be used: not when
 * its kind says the row needs none, otherwise when its provider requires one
 * (or the provider's facts are unknown).
 */
export function profileNeedsKey<P>(
  profile: P,
  facts: ProviderKeyFacts | null | undefined,
  rule?: ProfileKeyRule<P> | null,
): boolean {
  if (rule?.keyless?.(profile)) return false
  return providerRequiresApiKey(facts?.configRequirements)
}

/**
 * Whether the profile can be used as it stands: it carries a key, or it
 * needs none. A key it names is not looked up here; whether the key row
 * still exists is `resolveProfileApiKey`'s question, asked when the key is
 * read.
 */
export function isProfileUsable<P extends KeyedProfile>(
  profile: P,
  facts: ProviderKeyFacts | null | undefined,
  rule?: ProfileKeyRule<P> | null,
): boolean {
  if (profile.apiKeyId) return true
  return !profileNeedsKey(profile, facts, rule)
}
