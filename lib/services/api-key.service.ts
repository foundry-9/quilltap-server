/**
 * Connection-profile key helpers for the callers that hold a profile id, a
 * cheap-model selection, or a connection profile and want the consoles'
 * failure sentence. Every one of them resolves through the one door for the
 * key a stored profile sends, `resolveProfileApiKey`
 * (`lib/profiles/resolve-api-key.ts`), under the connection kind's key rule
 * (a Courier profile needs none), so they agree at the edges (#635): a
 * provider that needs no key gets `''`, local or hosted; a key the profile
 * names whose row is gone, or that is switched off, is a failure everywhere.
 *
 * A caller that also needs the provider opens the profile with
 * `openModelRoute` (`lib/llm/model-route.ts`) instead.
 */

import { getRepositories } from '@/lib/repositories/factory'
import { isUnreadableError } from '@/lib/database/repository-errors'
import { logger } from '@/lib/logger'
import { describeKeyFailure, resolveProfileApiKey, type ProfileKeyRepos } from '@/lib/profiles/resolve-api-key'
import { isCourierProfile } from '@/lib/profiles/kind-descriptors'
import type { ProfileKeyRule } from '@/lib/profiles/usability'
import type { CheapLLMSelection } from '@/lib/llm/cheap-llm'

/** The connection profile fields key resolution reads. */
interface ConnectionKeyFields {
  id?: string
  provider?: string | null
  apiKeyId?: string | null
  transport?: string | null
}

/** The connection kind's key rule: a Courier profile sends no key. */
const CONNECTION_KEY_RULE: ProfileKeyRule<ConnectionKeyFields> = { keyless: isCourierProfile }

/** The key a background task's model is sent, or the sentence that says why there is none. */
export type CheapLLMApiKeyResult = { ok: true; apiKey: string } | { ok: false; message: string }

/**
 * The decrypted API key for a cheap-LLM selection, through its connection
 * profile. A selection with no profile sends `''` when it is local and has no
 * key otherwise. Local is not keyless: a llama-server behind `--api-key`
 * still gets the key its profile names.
 */
export async function resolveCheapLLMApiKey(selection: CheapLLMSelection): Promise<CheapLLMApiKeyResult> {
  const { connectionProfileId: profileId } = selection
  if (!profileId) {
    return selection.isLocal
      ? { ok: true, apiKey: '' }
      : { ok: false, message: 'No connection profile to take an API key from' }
  }
  const repos = getRepositories()
  const profile = await repos.connections.findById(profileId)
  if (!profile) {
    logger.debug('[ApiKeys] Connection profile not found for key resolution', { profileId })
    return { ok: false, message: 'Connection profile not found' }
  }
  const key = await resolveProfileApiKey(repos, profile, CONNECTION_KEY_RULE)
  return key.ok ? key : { ok: false, message: describeKeyFailure(key) }
}

/**
 * Why a profile could not produce the API key its provider needs.
 *
 * `no-api-key-configured` — the provider demands a key and the profile names
 * none. `api-key-not-found` — the profile names one and the row is gone; a
 * dangling `apiKeyId` fails loudly whatever the provider, because the user
 * attached it on purpose and going out unauthenticated instead is the
 * silent-wrong-answer kind of failure. `api-key-switched-off` — the key is
 * there and the person has switched it off.
 */
export type ProfileApiKeyFailure =
  | { ok: false; reason: 'no-api-key-configured' | 'api-key-not-found' }
  | { ok: false; reason: 'api-key-switched-off'; keyLabel: string }

export type ProfileApiKeyResolution = { ok: true; apiKey: string } | ProfileApiKeyFailure

/**
 * The sentence adopters of {@link resolveConnectionProfileApiKey} surface for
 * a failed resolution — one wording for every console and help-chat path.
 */
export function describeProfileApiKeyFailure(failure: ProfileApiKeyFailure): string {
  switch (failure.reason) {
    case 'no-api-key-configured':
      return describeKeyFailure({ ok: false, reason: 'no-key' })
    case 'api-key-not-found':
      return describeKeyFailure({ ok: false, reason: 'key-missing' })
    case 'api-key-switched-off':
      return describeKeyFailure({ ok: false, reason: 'key-off', keyLabel: failure.keyLabel })
  }
}

/**
 * The decrypted API key a connection profile should send, with the reason
 * when it has none: `resolveProfileApiKey` under the connection kind's rule.
 * A key the profile names is sent whatever the provider (an OpenAI-Compatible
 * endpoint that merely accepts one must still get it, Bug 81); without one, a
 * provider or a Courier profile that needs none gets `''`.
 */
export async function resolveConnectionProfileApiKey(
  repos: ProfileKeyRepos,
  profile: ConnectionKeyFields,
): Promise<ProfileApiKeyResolution> {
  const key = await resolveProfileApiKey(repos, profile, CONNECTION_KEY_RULE)
  if (key.ok) return key
  if (key.reason === 'key-off') return { ok: false, reason: 'api-key-switched-off', keyLabel: key.keyLabel }
  return { ok: false, reason: key.reason === 'no-key' ? 'no-api-key-configured' : 'api-key-not-found' }
}

/**
 * {@link resolveConnectionProfileApiKey} for a turn, which has something to do
 * with or without the key: record a held post, or go on to the next stand-in.
 * So it does not throw when the key cannot be read, and says that as what it
 * is, never as a key that is gone or off.
 */
export async function resolveTurnProfileKey(
  repos: ProfileKeyRepos,
  profile: ConnectionKeyFields & { name?: string },
): Promise<{ ok: true; apiKey: string } | { ok: false; message: string }> {
  try {
    const key = await resolveConnectionProfileApiKey(repos, profile)
    if (key.ok) return key
    logger.debug('[ApiKeys] The turn\'s profile has no API key to send', { profileId: profile.id, reason: key.reason })
    return { ok: false, message: describeProfileApiKeyFailure(key) }
  } catch (error) {
    if (!isUnreadableError(error)) throw error
    logger.warn('[ApiKeys] Could not read the API key of the turn\'s profile', { profileId: profile.id, error: error.message })
    return { ok: false, message: `The API key of the profile "${profile.name ?? profile.id}" could not be read, so nothing was sent. Try again in a moment.` }
  }
}
