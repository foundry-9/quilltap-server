/**
 * Connection-profile key helpers for the callers that hold a profile id, a
 * cheap-model selection, or a connection profile and want the consoles'
 * failure sentence. Every one of them resolves through the one door for the
 * key a stored profile sends, `resolveProfileApiKey`
 * (`lib/profiles/resolve-api-key.ts`), under the connection kind's key rule
 * (a Courier profile needs none), so they agree at the edges (#635): a
 * provider that needs no key gets `''`, local or hosted; a key the profile
 * names whose row is gone is a failure everywhere.
 *
 * `pricing-fetcher`'s `getApiKeyForProvider` and `embedding-service`'s
 * `getApiKeyForProfile` operate on different inputs (a list of profiles
 * filtered by provider; an embedding profile already in hand) and stay
 * specialized.
 */

import { getRepositories } from '@/lib/repositories/factory'
import { logger } from '@/lib/logger'
import { resolveProfileApiKey, type ProfileKeyRepos } from '@/lib/profiles/resolve-api-key'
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

/**
 * The decrypted API key a connection profile sends, by id: its stored key, or
 * `''` when its provider (or its kind) needs none. Null when the profile is
 * gone, its provider needs a key it does not name, or the key it names is
 * gone.
 */
export async function getApiKeyForConnectionProfile(
  profileId: string,
): Promise<string | null> {
  const repos = getRepositories()
  const profile = await repos.connections.findById(profileId)
  if (!profile) {
    logger.debug('[ApiKeys] Connection profile not found for key resolution', { profileId })
    return null
  }
  const key = await resolveProfileApiKey(repos, profile, CONNECTION_KEY_RULE)
  return key.ok ? key.apiKey : null
}

/**
 * The decrypted API key for a cheap-LLM selection, through its connection
 * profile ({@link getApiKeyForConnectionProfile}). A selection with no profile
 * sends `''` when it is local and has no key otherwise (null). Local is not
 * keyless: a llama-server behind `--api-key` still gets the key its profile
 * names.
 */
export async function getApiKeyForCheapLLMSelection(
  selection: CheapLLMSelection,
): Promise<string | null> {
  if (!selection.connectionProfileId) return selection.isLocal ? '' : null
  return getApiKeyForConnectionProfile(selection.connectionProfileId)
}

/**
 * Why a profile could not produce the API key its provider needs.
 *
 * `no-api-key-configured` — the provider demands a key and the profile names
 * none. `api-key-not-found` — the profile names one and the row is gone; a
 * dangling `apiKeyId` fails loudly whatever the provider, because the user
 * attached it on purpose and going out unauthenticated instead is the
 * silent-wrong-answer kind of failure.
 */
export type ProfileApiKeyFailure = 'no-api-key-configured' | 'api-key-not-found'

export type ProfileApiKeyResolution =
  | { ok: true; apiKey: string }
  | { ok: false; reason: ProfileApiKeyFailure }

/**
 * The sentence adopters of {@link resolveConnectionProfileApiKey} surface for
 * a failed resolution — one wording for every console and help-chat path.
 */
export function describeProfileApiKeyFailure(reason: ProfileApiKeyFailure): string {
  return reason === 'no-api-key-configured'
    ? 'No API key configured for this connection profile'
    : 'API key not found'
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
  return { ok: false, reason: key.reason === 'no-key' ? 'no-api-key-configured' : 'api-key-not-found' }
}
