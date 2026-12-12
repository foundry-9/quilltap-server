/**
 * Native web search — the one answer to "will this connection profile search
 * the web on the provider's side?".
 *
 * Two things must hold: the profile asks for it (`useNativeWebSearch`) and the
 * provider plugin supports it (`supportsWebSearch`). That test is
 * `nativeWebSearchSupported`, and it is written nowhere else: `buildTools`
 * applies it (with the surface's own gate) to the provider it has already
 * created, and every surface that sends `webSearchEnabled` reads the answer
 * `buildTools` returns (`BuiltTools.useNativeWebSearch`). A surface that must
 * know before it builds tools (to word its prompt) asks
 * `profileUsesNativeWebSearch`, which creates the provider and asks the same
 * predicate.
 *
 * Distinct from the `search_web` tool, which is `allowWebSearch` on the
 * profile plus a configured search provider. A profile may have either, both
 * or neither.
 *
 * @module llm/native-web-search
 */

import { createLLMProvider } from '@/lib/llm'
import { logger } from '@/lib/logger'
import type { ConnectionProfile } from '@/lib/schemas/types'
import { getErrorMessage } from '@/lib/error-utils'

/** The fields of a connection profile the answer depends on. */
export type NativeWebSearchProfile = Pick<ConnectionProfile, 'provider' | 'useNativeWebSearch'> & {
  baseUrl?: string | null
}

/**
 * The rule itself, pure: the profile asks for native web search and the
 * provider supports it. `provider` is the provider instance for this profile
 * (or anything carrying its `supportsWebSearch` flag).
 */
export function nativeWebSearchSupported(
  profile: Pick<ConnectionProfile, 'useNativeWebSearch'>,
  provider: { supportsWebSearch?: boolean | null },
): boolean {
  return !!profile.useNativeWebSearch && !!provider.supportsWebSearch
}

/** Never throws: a provider that cannot be created reads as "no native search". */
export async function profileUsesNativeWebSearch(profile: NativeWebSearchProfile): Promise<boolean> {
  if (!profile.useNativeWebSearch) return false
  try {
    const provider = await createLLMProvider(profile.provider, profile.baseUrl || undefined)
    const supported = nativeWebSearchSupported(profile, provider)
    logger.debug('[NativeWebSearch] Resolved for profile', { provider: profile.provider, supported })
    return supported
  } catch (error) {
    logger.warn('[NativeWebSearch] Provider lookup failed; treating native web search as off', {
      provider: profile.provider,
      error: getErrorMessage(error),
    })
    return false
  }
}
