/**
 * Whether a local connection profile's server is answering.
 *
 * "Fallback to Local" sends background work to a local Ollama or llama.cpp
 * profile ahead of the provider's cheapest model — but only while that server
 * is up. A profile that merely exists is not enough: a laptop whose Ollama is
 * not running would have every title, summary and memory extraction fail
 * against a closed port (#421).
 *
 * Reads are synchronous so `getCheapLLMProvider` stays synchronous for its
 * many callers, the way `cheap-model-resolver` does it: a miss or a stale
 * entry starts a probe in the background and returns what is cached. A
 * profile never probed counts as unreachable, so the first background call of
 * a process goes to the provider's cheapest model and the next finds the
 * answer. The probe is the plugin's own connection check (`validateApiKey`,
 * which carries its own timeout) and only reads, so it is safe in the job
 * child too; each process keeps its own cache.
 *
 * @module llm/local-reachability
 */

import { isUnreadableError } from '@/lib/database/repository-errors'
import { logger } from '@/lib/logger'
import { providerRegistry } from '@/lib/plugins/provider-registry'
import { ensurePluginsLoaded } from '@/lib/plugins/ensure-loaded'
import { getDefaultBaseUrl } from '@/lib/plugins/provider-validation'
import { isKeySwitchedOff } from '@/lib/profiles/resolve-api-key'
import { getRepositories } from '@/lib/repositories/factory'
import { processSingleton } from '@/lib/utils/process-singleton'
import { createSingleFlight } from '@/lib/utils/single-flight'
import type { ConnectionProfile } from '@/lib/schemas/types'
import { isLocalProvider } from './local-providers'
import { getErrorMessage } from '@/lib/error-utils'

/** How long a server that answered is trusted before it is asked again. */
export const LOCAL_REACHABLE_TTL_MS = 2 * 60 * 1000

/** How long a server that did not answer is left alone before the next try. */
export const LOCAL_UNREACHABLE_TTL_MS = 60 * 1000

interface CacheEntry {
  reachable: boolean
  checkedAt: number
}

interface ReachabilityState {
  entries: Map<string, CacheEntry>
}

const state = processSingleton<ReachabilityState>('llm.localReachability', () => ({
  entries: new Map(),
}))

const lookups = createSingleFlight<boolean>('llm.localReachability')

type ProfileForProbe = Pick<ConnectionProfile, 'provider' | 'apiKeyId' | 'baseUrl'>

function cacheKey(profile: ProfileForProbe): string {
  return `${profile.provider}|${profile.apiKeyId ?? ''}|${profile.baseUrl ?? ''}`
}

function isFresh(entry: CacheEntry, now: number): boolean {
  const ttl = entry.reachable ? LOCAL_REACHABLE_TTL_MS : LOCAL_UNREACHABLE_TTL_MS
  return now - entry.checkedAt < ttl
}

/**
 * Ask the profile's server now (deduplicated per cache key) and cache the
 * answer. Resolves to false for a provider that is not local, and when the
 * server does not answer or the check throws. When the key cannot be read the
 * server was not asked: the last answer stands, and nothing is kept.
 */
export function refreshLocalReachability(profile: ProfileForProbe): Promise<boolean> {
  if (!isLocalProvider(profile.provider)) return Promise.resolve(false)
  const key = cacheKey(profile)
  return lookups.run(key, async (): Promise<boolean> => {
    await ensurePluginsLoaded()
    let reachable = false
    try {
      // A llama-server may sit behind `--api-key`: being local never skips
      // the key lookup.
      let apiKey = ''
      if (profile.apiKeyId) {
        const row = await getRepositories().connections.findApiKeyById(profile.apiKeyId)
        apiKey = row && !isKeySwitchedOff(row) ? row.key_value : ''
      }
      const baseUrl = profile.baseUrl || getDefaultBaseUrl(profile.provider)
      reachable = await providerRegistry.validateApiKey(profile.provider, apiKey, baseUrl)
    } catch (error) {
      if (isUnreadableError(error)) {
        const known = state.entries.get(key)?.reachable ?? false
        logger.warn('[LocalReachability] Could not read the API key to check a local server with; keeping what is known', {
          context: 'local-reachability',
          provider: profile.provider,
          known,
          error: getErrorMessage(error),
        })
        return known
      }
      logger.debug('[LocalReachability] Local server check failed', {
        context: 'local-reachability',
        provider: profile.provider,
        error: getErrorMessage(error),
      })
      reachable = false
    }
    const previous = state.entries.get(key)
    state.entries.set(key, { reachable, checkedAt: Date.now() })
    if (!previous || previous.reachable !== reachable) {
      logger.info('[LocalReachability] Local server is ' + (reachable ? 'answering' : 'not answering'), {
        context: 'local-reachability',
        provider: profile.provider,
        baseUrl: profile.baseUrl ?? null,
      })
    } else {
      logger.debug('[LocalReachability] Local server checked', {
        context: 'local-reachability',
        provider: profile.provider,
        reachable,
      })
    }
    return reachable
  })
}

/**
 * The cached answer for this local profile's server: true only when it
 * answered its last check. A missing or stale entry starts a background check,
 * so a later call finds it; the stale answer is returned meanwhile.
 */
export function isLocalProfileReachable(profile: ProfileForProbe): boolean {
  if (!isLocalProvider(profile.provider)) return false
  const entry = state.entries.get(cacheKey(profile))
  if (!entry || !isFresh(entry, Date.now())) {
    void refreshLocalReachability(profile)
  }
  return entry?.reachable ?? false
}

/** Test seam: forget every cached answer. */
export function clearLocalReachabilityCache(): void {
  state.entries.clear()
  lookups.clear()
}
