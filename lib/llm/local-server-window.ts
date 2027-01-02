/**
 * The window of a local server that fixes it at launch, learned from the
 * server's own model catalog (#993).
 *
 * A llama-server decides how much a model may hold when it is started
 * (`--ctx-size`); a request cannot change it. No table can know that figure,
 * so a profile that states no Max Context used to be budgeted at the plugin's
 * provider-wide default of 8,192, whatever the server held. The plugin's live
 * catalog states the real one, for each slot, and this module keeps it for
 * the synchronous readers of `lib/llm/model-context-data.ts`.
 *
 * It applies to any provider that runs locally and publishes a live catalog
 * ({@link windowIsInServerCatalog}), except Ollama: Ollama loads a model with
 * the window a request names, and has its own asking (`ollama-window.ts`).
 *
 * The asking is `resolveLearnedWindow` (`output-ceiling.ts`), the same
 * entry the provider door reads before it sends, so it brings the timeout,
 * the two-minute life of an answer, the pause after a failure and the sharing
 * of one asking between callers. What this module adds is memory: the last
 * figure a server gave stands while the server cannot be asked, or while a
 * router has the model unloaded and so states none. It does not outlive the
 * model: a server restarted with another one is running every request on that,
 * so its window takes the place of the old one, and a server whose catalog no
 * longer lists the model, with no single loaded model to go by, has the figure
 * forgotten (#1079).
 *
 * @module llm/local-server-window
 */

import { logger } from '@/lib/logger'
import { getErrorMessage } from '@/lib/error-utils'
import { rewriteLocalhostUrl } from '@/lib/host-rewrite'
import { hasModelCatalog } from '@/lib/plugins/provider-registry'
import { isKeySwitchedOff } from '@/lib/profiles/resolve-api-key'
import { getRepositories } from '@/lib/repositories/factory'
import { createCache } from '@/lib/utils/cache'
import { isLocalProvider } from './local-providers'
import { resolveLearnedWindow } from './output-ceiling'

/** The last window each server gave for each model. */
const standingWindows = createCache<number>('llm.localServerWindow', { maxEntries: 200 })

/** The server and model a window is asked of. */
export interface LocalServerModel {
  provider: string
  modelName: string
  baseUrl?: string | null
  /** The profile's stored key, for a server started with `--api-key`. */
  apiKeyId?: string | null
}

/** One spelling of a server's address, as the provider door spells it; undefined is the plugin's default. */
function serverUrl(baseUrl: string | null | undefined): string | undefined {
  return baseUrl ? rewriteLocalhostUrl(baseUrl) : undefined
}

function keyFor({ provider, modelName, baseUrl }: LocalServerModel): string {
  return `${provider}|${(serverUrl(baseUrl) ?? '').replace(/\/+$/, '')}|${modelName.toLowerCase()}`
}

/** Does this provider's server fix the window itself, and say in its catalog what it is? */
export function windowIsInServerCatalog(provider: string): boolean {
  return provider !== 'OLLAMA' && isLocalProvider(provider) && hasModelCatalog(provider)
}

/** The window the server last gave for this model, or null (never asks). */
export function peekLocalServerWindow(target: LocalServerModel): number | null {
  return standingWindows.peek(keyFor(target)) ?? null
}

/**
 * Forget every learned window (tests). A plugin reload does not need it: the
 * reload clears the entry the asking reads, so the next request asks afresh.
 */
export function clearLocalServerWindowCache(): void {
  standingWindows.clear()
}

/**
 * Ask the server what window it runs this model with, and remember the
 * answer. Never throws: a server that cannot be asked, or that does not say,
 * leaves what was learned before standing (null when nothing was). A server
 * that answers without listing the model has that figure forgotten.
 */
export async function ensureLocalServerWindow(target: LocalServerModel): Promise<number | null> {
  const { provider, modelName, apiKeyId } = target
  const key = keyFor(target)
  const known = standingWindows.peek(key) ?? null
  const where = { provider, modelName, baseUrl: target.baseUrl ?? null }
  try {
    const row = apiKeyId ? await getRepositories().connections.findApiKeyById(apiKeyId) : null
    const apiKey = row && !isKeySwitchedOff(row) ? row.key_value : ''
    const { contextWindow: window, modelListed } = await resolveLearnedWindow(provider, modelName, apiKey, serverUrl(target.baseUrl))
    if (window === null && modelListed === false) {
      standingWindows.delete(key)
      if (known !== null) {
        logger.info('[LocalServerWindow] The server no longer lists the model; forgetting its window', { ...where, was: known })
      } else {
        logger.debug('[LocalServerWindow] The server does not list the model', where)
      }
      return null
    }
    if (window === null) {
      logger.debug('[LocalServerWindow] The server gave no window for the model; keeping what is known', { ...where, known })
      return known
    }
    standingWindows.set(key, window)
    if (window !== known) {
      logger.info('[LocalServerWindow] Learned the context window from the server', { ...where, window, was: known })
    } else {
      logger.debug('[LocalServerWindow] Context window unchanged', { ...where, window })
    }
    return window
  } catch (error) {
    logger.warn('[LocalServerWindow] Could not ask the server for its context window; keeping what is known', {
      ...where,
      known,
      error: getErrorMessage(error),
    })
    return known
  }
}
