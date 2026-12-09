/**
 * Parallel calls against a local model (#435).
 *
 * `chatParallelCalls.maxParallelCalls` lets a chat's background errands
 * (memory extraction, the work after a summary fold) run several model calls
 * at once. A local server (Ollama, llama.cpp) usually answers one request at a
 * time, so the extra calls queue on the server while their deadlines run —
 * and can time out. A multi-slot server can use more, so the setting is never
 * clamped: this module only says so, in the log at the gate and on the
 * settings card.
 *
 * @module llm/local-parallel-calls
 */

import { logger } from '@/lib/logger'
import { getRepositories } from '@/lib/repositories/factory'
import { processSingleton } from '@/lib/utils/process-singleton'
import { buildCheapLLMConfig, getCheapLLMProvider, type CheapLLMSelection } from './cheap-llm'
import { getInstanceSettings } from '@/lib/instance-settings'

/** Routes already warned about, keyed `profile:limit`, so a chat does not repeat it every turn. */
const warned = processSingleton('llm.localParallelCallsWarned', () => new Set<string>())

/**
 * Log a warning, once per process for each profile and limit, when a gate of
 * more than one lane is about to send its calls to a local model.
 */
export function warnIfParallelCallsOnLocal(
  selection: Pick<CheapLLMSelection, 'isLocal' | 'provider' | 'modelName' | 'connectionProfileId'> | null | undefined,
  limit: number,
  where: string,
  meta: Record<string, unknown> = {},
): void {
  if (!selection?.isLocal || limit <= 1) return
  const key = `${selection.connectionProfileId ?? selection.provider}:${limit}`
  if (warned.has(key)) {
    logger.debug('[Parallel Calls] Local model with more than one call at a time (already warned)', {
      where,
      limit,
      ...meta,
    })
    return
  }
  warned.add(key)
  logger.warn('[Parallel Calls] Sending several calls at once to a local model; a single-slot server queues them and they can time out. Set "Parallel calls" to 1 unless the server runs several slots.', {
    where,
    limit,
    provider: selection.provider,
    model: selection.modelName,
    connectionProfileId: selection.connectionProfileId ?? null,
    ...meta,
  })
}

/** The background model a chat on the default connection profile would use, as the settings card shows it. */
export interface DefaultBackgroundRoute {
  isLocal: boolean
  provider: string
  modelName: string
  /** The connection profile's name, when the selection came from one. */
  profileName: string | null
}

/**
 * Resolve the background (cheap) model for a chat on the user's default
 * connection profile. Chats on other profiles may route elsewhere under
 * Provider Cheapest; this is the common case, for the settings card's warning.
 * Null when there is no profile to resolve against or the read fails.
 */
export async function resolveDefaultBackgroundRoute(userId: string): Promise<DefaultBackgroundRoute | null> {
  try {
    const repos = getRepositories()
    const [profiles, chatSettings] = await Promise.all([
      repos.connections.findByUserId(userId),
      getInstanceSettings(),
    ])
    const current = profiles.find(p => p.isDefault) ?? profiles[0]
    if (!current) return null
    const selection = getCheapLLMProvider(current, buildCheapLLMConfig(chatSettings), profiles)
    const profileName = selection.connectionProfileId
      ? profiles.find(p => p.id === selection.connectionProfileId)?.name ?? null
      : null
    logger.debug('[Parallel Calls] Resolved the default background route', {
      provider: selection.provider,
      model: selection.modelName,
      isLocal: selection.isLocal,
    })
    return {
      isLocal: selection.isLocal,
      provider: selection.provider,
      modelName: selection.modelName,
      profileName,
    }
  } catch (error) {
    logger.warn('[Parallel Calls] Could not resolve the default background route', {
      error: error instanceof Error ? error.message : String(error),
    })
    return null
  }
}
