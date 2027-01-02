/**
 * The one door to a connection profile that is ready to call: the profile, the
 * key it sends and the provider to send it to, or the sentence that says why
 * there is no such thing (refactor 5.1, S12 §5.4).
 *
 * Six services used to read the key row themselves and went on with no key
 * when it was gone, so the person saw the provider's "unauthorized" in place
 * of "the key was deleted". Here a key that is gone, or switched off, or that
 * the provider needs and the profile does not name, is refused before anything
 * is sent. The key's rule is `resolveProfileApiKey`'s, the one every kind of
 * profile keeps.
 *
 * It says whether a profile that was chosen is ready. WHICH profile by-hand
 * background work runs on is `resolveChatBackgroundModel`'s question
 * (`chat-background-model.ts`), and its answer is a selection whose key the
 * background executor resolves.
 *
 * @module llm/model-route
 */

import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures'
import { createLLMProvider, type TextProvider } from '@/lib/llm'
import { profileParams } from '@/lib/llm/cheap-llm'
import { getErrorMessage } from '@/lib/error-utils'
import { logger } from '@/lib/logger'
import { ensurePluginsLoaded } from '@/lib/plugins/ensure-loaded'
import { connectionProfileBase, isCourierProfile } from '@/lib/profiles/kind-descriptors'
import { describeKeyFailure, resolveProfileApiKey, type ProfileKeyRepos } from '@/lib/profiles/resolve-api-key'
import type { ConnectionProfile } from '@/lib/schemas/types'

const routeLogger = logger.child({ module: 'model-route' })

/** A profile that can be called now. */
export interface ModelRoute {
  profile: ConnectionProfile
  provider: TextProvider
  /** `''` when the provider needs no key and the profile names none. */
  apiKey: string
  /** The profile's own provider parameters ({@link profileParams}). */
  params: Record<string, unknown> | undefined
}

/** Why a profile cannot be called, and the sentence for the person. */
export interface NoModelRoute {
  ok: false
  reason: 'profile-missing' | 'courier' | 'no-key' | 'key-missing' | 'key-off' | 'plugin-missing'
  message: string
}

/** What the door reads. */
export interface ModelRouteRepos {
  connections: ProfileKeyRepos['connections'] & {
    findById(id: string): Promise<ConnectionProfile | null>
  }
}

/**
 * Open a route by a profile, or by its id.
 *
 * @throws when the profile or its key could not be read: a failed read is
 * never taken for a profile or a key that is gone
 */
export async function openModelRoute(
  repos: ModelRouteRepos,
  profileOrId: string | ConnectionProfile,
): Promise<{ ok: true; route: ModelRoute } | NoModelRoute> {
  const refuse = (reason: NoModelRoute['reason'], message: string, detail: Record<string, unknown>): NoModelRoute => {
    routeLogger.info('[ModelRoute] The profile is not ready to call', { reason, ...detail })
    return { ok: false, reason, message }
  }

  const profile = typeof profileOrId === 'string'
    ? await withStrictRepositoryFailures(() => repos.connections.findById(profileOrId))
    : profileOrId
  if (!profile) return refuse('profile-missing', 'Connection profile not found', { profileId: profileOrId })

  const where = { profileId: profile.id, provider: profile.provider }
  if (isCourierProfile(profile)) {
    return refuse(
      'courier',
      `The profile "${profile.name}" is a Courier profile, which is carried by hand and cannot be called. Choose another profile.`,
      where,
    )
  }

  // Whether the provider needs a key is a fact of its plugin.
  await ensurePluginsLoaded()
  const key = await resolveProfileApiKey(repos, profile, connectionProfileBase)
  if (!key.ok) return refuse(key.reason, describeKeyFailure(key), where)

  let provider: TextProvider
  try {
    provider = await createLLMProvider(profile.provider, profile.baseUrl || undefined)
  } catch (error) {
    return refuse(
      'plugin-missing',
      `The provider ${profile.provider} cannot be used: its plugin is missing, switched off or failed to load.`,
      { ...where, error: getErrorMessage(error) },
    )
  }

  routeLogger.debug('[ModelRoute] Opened', { ...where, modelName: profile.modelName, withKey: key.apiKey !== '' })
  return { ok: true, route: { profile, provider, apiKey: key.apiKey, params: profileParams(profile) } }
}

/** {@link openModelRoute} for a caller that reports a failure by throwing: the sentence is the error's message. */
export async function requireModelRoute(
  repos: ModelRouteRepos,
  profileOrId: string | ConnectionProfile,
): Promise<ModelRoute> {
  const opened = await openModelRoute(repos, profileOrId)
  if (!opened.ok) throw new Error(opened.message)
  return opened.route
}
