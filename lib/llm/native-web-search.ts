/**
 * Native web search — the one answer to "will this connection profile search
 * the web on the provider's side?".
 *
 * Two things must hold: the profile asks for it (`useNativeWebSearch`) and the
 * provider plugin supports it (`supportsWebSearch`). Every surface that sends
 * `webSearchEnabled` reads the answer `buildTools` returns
 * (`BuiltTools.useNativeWebSearch`), which comes from here; a surface that
 * must know before it builds tools (to word its prompt) asks here directly.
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

/** The fields of a connection profile the answer depends on. */
export type NativeWebSearchProfile = Pick<ConnectionProfile, 'provider' | 'useNativeWebSearch'> & {
  baseUrl?: string | null
}

/** Never throws: a provider that cannot be created reads as "no native search". */
export async function profileUsesNativeWebSearch(profile: NativeWebSearchProfile): Promise<boolean> {
  if (!profile.useNativeWebSearch) return false
  try {
    const provider = await createLLMProvider(profile.provider, profile.baseUrl || undefined)
    const supported = !!provider.supportsWebSearch
    logger.debug('[NativeWebSearch] Resolved for profile', { provider: profile.provider, supported })
    return supported
  } catch (error) {
    logger.warn('[NativeWebSearch] Provider lookup failed; treating native web search as off', {
      provider: profile.provider,
      error: error instanceof Error ? error.message : String(error),
    })
    return false
  }
}
