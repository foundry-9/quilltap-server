/**
 * Model management — asking a provider's own server to download, load, unload
 * or delete a model.
 *
 * Only a provider whose server keeps its own cache of models can do this
 * (llama.cpp in router mode is the bundled one). Such a plugin sets
 * `modelManagement` — a `ProviderModelManager` from `@quilltap/plugin-types` —
 * and this module is the one place the host looks for it, checks it and calls
 * it. Nothing else may reach into a plugin for these calls.
 *
 * The shape is checked at run time as well as typed: a third-party plugin is
 * JavaScript by the time it is loaded, and one that sets only some of the
 * methods is treated as not managing models rather than failing mid-action.
 *
 * Every call takes the profile's own base URL, which is rewritten for Docker
 * here exactly as the provider registry rewrites it for chat.
 *
 * @module llm/model-management
 */

import type {
  ManagedModel,
  ManagedModelStatus,
  ModelServerState,
  ProviderModelManager,
} from '@quilltap/plugin-types'
import { providerRegistry } from '@/lib/plugins/provider-registry'
import { rewriteLocalhostUrl } from '@/lib/host-rewrite'
import { logger } from '@/lib/logger'

export type { ManagedModel, ManagedModelStatus, ModelServerState, ProviderModelManager }

/** The actions a caller may ask for on one model. */
export const MODEL_MANAGEMENT_ACTIONS = ['load', 'unload', 'download', 'remove'] as const
export type ModelManagementAction = (typeof MODEL_MANAGEMENT_ACTIONS)[number]

const MANAGER_METHODS = ['describe', ...MODEL_MANAGEMENT_ACTIONS] as const

function readManager(providerName: string): ProviderModelManager | null {
  const candidate = providerRegistry.getProvider(providerName)?.modelManagement
  if (!candidate || typeof candidate !== 'object') return null
  const methods = candidate as unknown as Record<string, unknown>
  return MANAGER_METHODS.every((name) => typeof methods[name] === 'function') ? candidate : null
}

/** Whether a provider's plugin can manage the models on its server. */
export function providerManagesModels(providerName: string): boolean {
  return readManager(providerName) !== null
}

function requireManager(providerName: string): ProviderModelManager {
  const manager = readManager(providerName)
  if (!manager) {
    throw new Error(`Provider '${providerName}' does not manage models`)
  }
  return manager
}

function resolveBaseUrl(baseUrl?: string): string | undefined {
  return baseUrl ? rewriteLocalhostUrl(baseUrl) : undefined
}

/** What the provider's server holds and what each model is doing. */
export async function describeModelServer(
  providerName: string,
  apiKey: string,
  baseUrl?: string
): Promise<ModelServerState> {
  const manager = requireManager(providerName)
  logger.debug('[ModelManagement] Reading model server state', { provider: providerName, hasBaseUrl: !!baseUrl })
  return manager.describe(apiKey, resolveBaseUrl(baseUrl))
}

/** Ask the provider's server to load, unload, download or delete one model. */
export async function runModelManagementAction(
  action: ModelManagementAction,
  providerName: string,
  apiKey: string,
  baseUrl: string | undefined,
  model: string
): Promise<void> {
  const manager = requireManager(providerName)
  logger.info('[ModelManagement] Running model action', { provider: providerName, action, model })
  await manager[action](apiKey, resolveBaseUrl(baseUrl), model)
}
