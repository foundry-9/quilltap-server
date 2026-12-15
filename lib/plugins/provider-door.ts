/**
 * The provider door — the one way the host lists a provider's models or
 * probes it, for every kind of profile.
 *
 * Two functions, each keyed on the capability (`chat`, `image`,
 * `embedding`), never on a provider's name:
 *
 * - {@link listProviderModels}: chat asks the provider (`getAvailableModels`)
 *   and adds the plugin's model details; image asks the provider with a key
 *   (or with none, for a provider that needs none) and otherwise gives the
 *   plugin's built-in list, with LoRA support resolved; embedding gives the
 *   plugin's declared list, the provider's installed list, or the second
 *   falling back to the first (`source`).
 * - {@link probeProvider}: chat without a model checks the key and address
 *   (`testProviderConnection`); chat with a model sends one short "Hello";
 *   image lists the provider's models with the key; embedding embeds one short
 *   text (the built-in embedder needs no connection).
 *
 * Both resolve who is asked and with which key through `resolveProviderTarget`
 * (`./provider-target.ts`), the only place a stored key is loaded for these
 * calls: a key saved for another provider is refused there, before any
 * provider is asked. An unsaved key (`apiKey`, probes only) is used instead of
 * a stored one; neither is ever logged or put in a message.
 *
 * Writes to `provider_models`, by capability and source: a chat list always
 * (`modelType: 'chat'`, with the base URL); an image list only when the
 * provider answered (`'image'`); an embedding list only when it is the
 * plugin's declared list (`'embedding'`). Probes write nothing.
 *
 * Server-only: it reads the plugin registries and the key store. Browser code
 * reaches it through `POST /api/v1/models` (`lib/hooks/use-provider-models.ts`).
 * Design: docs/developer/features/complete/refactor-4-17-profile-kernel.md §5.7.
 *
 * @module plugins/provider-door
 */

import type { ImageLoraSupport, ModelWarning } from '@quilltap/plugin-sdk'
import { isLocalEmbeddingProvider } from '@quilltap/plugin-sdk'
import { logger } from '@/lib/logger'
import { getErrorMessage } from '@/lib/error-utils'
import type { RepositoryContainer } from '@/lib/repositories/factory'
import type { EmbeddingProfile } from '@/lib/schemas/profile.types'
import type { ProviderCapability } from '@/lib/schemas/provider-kind'
import { createLLMProvider } from '@/lib/llm'
import { createImageProvider } from '@/lib/llm/plugin-factory'
import { truncateText } from '@/lib/utils/truncate-text'
import { resolveLoraSupport } from '@/lib/image-gen/lora-support'
import { generateEmbedding } from '@/lib/embedding/embedding-service'
import { profileNeedsKey } from '@/lib/profiles/usability'
import { providerRegistry } from './provider-registry'
import { providerConfigRequirements } from './provider-catalogue'
import {
  embeddingProviderRefusal,
  getEmbeddingModels,
  getEmbeddingProviders,
  testProviderConnection,
  validateProviderConfig,
} from './provider-validation'
import { resolveProviderTarget, type ProviderTargetResult } from './provider-target'

// ============================================================================
// TYPES
// ============================================================================

export type { ProviderCapability }

/**
 * Where a list comes from: `provider` asks the provider, `builtin` gives the
 * plugin's own list without asking, `auto` asks when it can and falls back
 * to the plugin's list. Chat always asks; image reads `builtin` and treats the
 * other two as `auto`.
 */
export type ModelListSource = 'auto' | 'provider' | 'builtin'

export interface ListProviderModelsInput {
  capability: ProviderCapability
  provider: string
  apiKeyId?: string | null
  baseUrl?: string | null
  source?: ModelListSource
}

/** One model in a list, with what the plugin says about it. */
export interface ProviderModelInfo {
  id: string
  /** Chat: the provider's or plugin's display name. */
  displayName?: string
  /** Embedding: the plugin's name for the model. */
  name?: string
  dimensions?: number
  description?: string
  /** Embedding: listed by the provider as installed. */
  installed?: boolean
  warnings?: ModelWarning[]
  deprecated?: boolean
  experimental?: boolean
  missingCapabilities?: string[]
  maxOutputTokens?: number
  contextWindow?: number
  supportsThinking?: boolean
  thinksByDefault?: boolean
}

export interface ProviderModelList {
  provider: string
  models: string[]
  modelsWithInfo: ProviderModelInfo[]
  count: number
  /** `provider` when the provider answered; `builtin` for the plugin's own list. */
  source: 'provider' | 'builtin'
  /** Why asking the provider failed, when the list fell back to the plugin's. */
  fetchError?: string
  /** Image: LoRA support per listed model (absent for a model with none). */
  loraSupport?: Record<string, ImageLoraSupport>
  /** Image: the plugin's built-in list. */
  supportedModels?: string[]
}

/** A request the door will not send, with the HTTP status to answer. */
export interface ProviderDoorRefusal {
  ok: false
  status: 400 | 404
  message: string
  reason: ProviderDoorRefusalReason
}

export type ProviderDoorRefusalReason =
  | 'key-not-found'
  | 'key-for-another-provider'
  | 'key-required'
  | 'base-url-required'
  | 'invalid-config'
  | 'provider-unavailable'

export type ListProviderModelsResult = { ok: true; list: ProviderModelList } | ProviderDoorRefusal

/** Sampling settings a chat probe's test message carries. */
export interface ProbeParameters {
  temperature?: number
  max_tokens?: number
  top_p?: number
}

export interface ProbeProviderInput {
  capability: ProviderCapability
  provider: string
  apiKeyId?: string | null
  /** A key that has not been stored; used instead of `apiKeyId`, never stored. */
  apiKey?: string | null
  baseUrl?: string | null
  /** Chat: with a model, the probe sends a test message. Embedding: the model to embed with. */
  modelName?: string | null
  parameters?: ProbeParameters
  /** Embedding: the width to ask for. */
  dimensions?: number | null
}

export type ProbeProviderResult =
  | ProviderDoorRefusal
  | {
      ok: true
      passed: true
      provider: string
      message?: string
      modelName?: string
      responsePreview?: string
      modelCount?: number
      dimensions?: number
    }
  | {
      ok: true
      passed: false
      provider: string
      error: string
      /** `no-response`: a chat model answered with nothing. */
      reason?: 'no-response'
    }

type DoorRepos = Pick<RepositoryContainer, 'connections' | 'providerModels'>

const TEST_PROMPT = 'Hello! Please respond with a brief greeting to confirm the connection is working.'
const EMBEDDING_TEST_TEXT = 'Quilltap embedding connection test'

// ============================================================================
// SHARED
// ============================================================================

function refusal(status: 400 | 404, message: string, reason: ProviderDoorRefusalReason): ProviderDoorRefusal {
  return { ok: false, status, message, reason }
}

/** A target refusal from `resolveProviderTarget`, named for what it says. */
function targetRefusal(target: Extract<ProviderTargetResult, { ok: false }>): ProviderDoorRefusal {
  if (target.status === 404) return refusal(404, target.message, 'key-not-found')
  if (target.message.startsWith('API key provider')) return refusal(400, target.message, 'key-for-another-provider')
  if (target.message.startsWith('Base URL')) return refusal(400, target.message, 'base-url-required')
  return refusal(400, target.message, 'key-required')
}

/** Whether a provider needs a key before it can be asked (Phase 6's rule, from the catalogue). */
function providerNeedsKey(provider: string): boolean {
  const configRequirements = providerConfigRequirements(provider)
  return profileNeedsKey({ apiKeyId: null }, configRequirements ? { configRequirements } : null)
}

// ============================================================================
// LISTS
// ============================================================================

/**
 * List a provider's models for one capability. A thrown error is the
 * provider's own failure where the list has no fallback (chat, and an
 * embedding list asked of the provider alone).
 */
export async function listProviderModels(
  repos: DoorRepos,
  input: ListProviderModelsInput,
): Promise<ListProviderModelsResult> {
  logger.debug('[ProviderDoor] List requested', {
    capability: input.capability,
    provider: input.provider,
    source: input.source ?? 'auto',
    hasApiKeyId: !!input.apiKeyId,
    hasBaseUrl: !!input.baseUrl,
  })
  switch (input.capability) {
    case 'chat':
      return listChatModels(repos, input)
    case 'image':
      return listImageModels(repos, input)
    case 'embedding':
      return listEmbeddingModels(repos, input)
  }
}

async function listChatModels(repos: DoorRepos, input: ListProviderModelsInput): Promise<ListProviderModelsResult> {
  const target = await resolveProviderTarget(repos, input)
  if (!target.ok) return targetRefusal(target)
  const { provider, apiKey, baseUrl } = target

  const llmProvider = await createLLMProvider(provider, baseUrl)
  const models = await llmProvider.getAvailableModels(apiKey)
  const modelMetadata = llmProvider.getModelsWithMetadata ? await llmProvider.getModelsWithMetadata(apiKey) : []
  const staticModelInfo = providerRegistry.getProvider(provider)?.text?.getModelInfo?.() || []

  const modelsWithInfo: ProviderModelInfo[] = models.map((modelId) => {
    const metadata =
      modelMetadata.find((m) => m.id === modelId) ||
      (llmProvider.getModelMetadata ? llmProvider.getModelMetadata(modelId) : undefined)
    const staticInfo = staticModelInfo.find((m) => m.id === modelId)
    return {
      id: modelId,
      displayName: metadata?.displayName,
      warnings: metadata?.warnings,
      deprecated: metadata?.deprecated,
      experimental: metadata?.experimental,
      missingCapabilities: metadata?.missingCapabilities,
      maxOutputTokens: staticInfo?.maxOutputTokens,
      contextWindow: staticInfo?.contextWindow,
      // Thinking facts travel with the model so the connection-profile editor
      // can seed the multi-character prefill box the way the server would
      // (bug 85). `thinksByDefault` is the load-bearing one: a model that
      // reasons unasked is one the user never opted into.
      supportsThinking: staticInfo?.supportsThinking,
      thinksByDefault: staticInfo?.thinksByDefault,
    }
  })

  try {
    await repos.providerModels.upsertModelsForProvider(
      provider,
      modelsWithInfo.map((m) => ({
        modelId: m.id,
        displayName: m.displayName,
        contextWindow: m.contextWindow,
        maxOutputTokens: m.maxOutputTokens,
        deprecated: m.deprecated,
        experimental: m.experimental,
      })),
      'chat',
      baseUrl,
    )
  } catch (cacheError) {
    logger.warn('[ProviderDoor] Failed to cache chat models', { provider, error: getErrorMessage(cacheError) })
  }

  logger.debug('[ProviderDoor] Chat models listed', { provider, count: models.length })
  return { ok: true, list: { provider, models, modelsWithInfo, count: models.length, source: 'provider' } }
}

async function listImageModels(repos: DoorRepos, input: ListProviderModelsInput): Promise<ListProviderModelsResult> {
  const provider = input.provider
  let imageProvider: ReturnType<typeof createImageProvider>
  try {
    imageProvider = createImageProvider(provider, input.baseUrl || undefined)
  } catch (error) {
    logger.debug('[ProviderDoor] Image provider not available', { provider, error: getErrorMessage(error) })
    return refusal(400, `Provider ${provider} is not available`, 'provider-unavailable')
  }

  let apiKey: string | null = null
  if (input.apiKeyId) {
    const target = await resolveProviderTarget(repos, input, { baseUrlOptional: true, keyOptional: true })
    if (!target.ok) return targetRefusal(target)
    apiKey = target.apiKey
  } else if (input.source !== 'builtin' && !providerNeedsKey(provider)) {
    // A plugin whose provider needs no key is asked live without one.
    apiKey = ''
  }

  // `source` is honest: 'provider' only when the provider's API was asked and
  // answered; otherwise 'builtin' (the plugin's curated list), with the
  // live-fetch error surfaced.
  let models: string[]
  let source: 'provider' | 'builtin' = 'builtin'
  let fetchError: string | undefined
  if (apiKey !== null && input.source !== 'builtin') {
    try {
      models = await imageProvider.getAvailableModels(apiKey)
      source = 'provider'
      logger.debug('[ProviderDoor] Live-fetched image models', { provider, count: models.length })
    } catch (error) {
      fetchError = getErrorMessage(error)
      logger.warn('[ProviderDoor] Image provider did not list its models', { provider, error: fetchError })
      models = imageProvider.supportedModels
    }
  } else {
    models = imageProvider.supportedModels
    logger.debug('[ProviderDoor] Built-in image models', { provider, count: models.length })
  }

  // Only a list the provider answered is cached; the built-in list would
  // masquerade as provider-confirmed on later reads.
  if (source === 'provider') {
    try {
      await repos.providerModels.upsertModelsForProvider(
        provider,
        models.map((modelId) => ({ modelId, displayName: modelId })),
        'image',
        undefined,
      )
    } catch (cacheError) {
      logger.warn('[ProviderDoor] Failed to cache image models', { provider, error: getErrorMessage(cacheError) })
    }
  }

  // Models that resolve nothing are absent from the map, which is the
  // editor's signal to offer no LoRA rows at all.
  const loraSupport: Record<string, ImageLoraSupport> = {}
  for (const modelId of models) {
    const support = resolveLoraSupport(provider, modelId)
    if (support) loraSupport[modelId] = support
  }

  return {
    ok: true,
    list: {
      provider,
      models,
      modelsWithInfo: models.map((id) => ({ id })),
      count: models.length,
      source,
      supportedModels: imageProvider.supportedModels,
      loraSupport,
      ...(fetchError ? { fetchError } : {}),
    },
  }
}

async function listEmbeddingModels(repos: DoorRepos, input: ListProviderModelsInput): Promise<ListProviderModelsResult> {
  const provider = input.provider.toUpperCase()
  const source = input.source ?? 'auto'
  const embeddingProviders = getEmbeddingProviders()
  if (!embeddingProviders.includes(provider)) {
    return refusal(400, 'Invalid provider. Must be one of: ' + embeddingProviders.join(', '), 'provider-unavailable')
  }

  if (source === 'builtin') return { ok: true, list: await declaredEmbeddingList(repos, provider) }

  const baseUrl = input.baseUrl || undefined
  let embeddingProvider: ReturnType<typeof providerRegistry.createEmbeddingProvider>
  try {
    embeddingProvider = providerRegistry.createEmbeddingProvider(provider, baseUrl)
  } catch {
    if (source === 'auto') return { ok: true, list: await declaredEmbeddingList(repos, provider) }
    return refusal(400, `Provider ${provider} does not support embeddings`, 'provider-unavailable')
  }

  // A local provider (the built-in embedder) and one without a list have
  // nothing installed to name.
  if (isLocalEmbeddingProvider(embeddingProvider) || !embeddingProvider.getAvailableModels) {
    if (source === 'auto') return { ok: true, list: await declaredEmbeddingList(repos, provider) }
    return { ok: true, list: { provider, models: [], modelsWithInfo: [], count: 0, source: 'provider' } }
  }

  // A blank base URL means the provider's own default address (the editor
  // says "Leave empty for default URL"), which the instance above already has.
  const target = await resolveProviderTarget(
    repos,
    { provider, apiKeyId: input.apiKeyId, baseUrl },
    { baseUrlOptional: true, keyOptional: source === 'auto' },
  )
  if (!target.ok) return targetRefusal(target)
  if (source === 'auto' && !target.apiKey && providerNeedsKey(provider)) {
    return { ok: true, list: await declaredEmbeddingList(repos, provider) }
  }

  let modelIds: string[]
  try {
    modelIds = await embeddingProvider.getAvailableModels(target.apiKey)
  } catch (error) {
    if (source !== 'auto') throw error
    const fetchError = getErrorMessage(error)
    logger.warn('[ProviderDoor] Embedding provider did not list its models', { provider, error: fetchError })
    return { ok: true, list: { ...(await declaredEmbeddingList(repos, provider)), fetchError } }
  }

  // The declared details where the plugin has them, else bare ids.
  const declared = getEmbeddingModels(provider)
  const modelsWithInfo: ProviderModelInfo[] = modelIds.map((id) => {
    const staticInfo = declared.find((m) => m.id === id)
    return {
      id,
      name: staticInfo?.name || id,
      dimensions: staticInfo?.dimensions,
      description: staticInfo?.description,
      installed: true,
    }
  })
  logger.debug('[ProviderDoor] Embedding models listed by the provider', { provider, count: modelIds.length })
  return { ok: true, list: { provider, models: modelIds, modelsWithInfo, count: modelIds.length, source: 'provider' } }
}

/** The plugin's declared embedding models, cached as embedding models. */
async function declaredEmbeddingList(repos: DoorRepos, provider: string): Promise<ProviderModelList> {
  const declared = getEmbeddingModels(provider)
  try {
    await repos.providerModels.upsertModelsForProvider(
      provider,
      declared.map((m) => ({ modelId: m.id, displayName: m.name })),
      'embedding',
      undefined,
    )
  } catch (cacheError) {
    logger.warn('[ProviderDoor] Failed to cache embedding models', { provider, error: getErrorMessage(cacheError) })
  }
  logger.debug('[ProviderDoor] Declared embedding models', { provider, count: declared.length })
  return {
    provider,
    models: declared.map((m) => m.id),
    modelsWithInfo: declared,
    count: declared.length,
    source: 'builtin',
  }
}

// ============================================================================
// PROBES
// ============================================================================

/**
 * Probe a provider for one capability. A refusal is a request the door would
 * not send; `passed: false` is the provider's own answer (or failure).
 */
export async function probeProvider(repos: DoorRepos, input: ProbeProviderInput): Promise<ProbeProviderResult> {
  logger.debug('[ProviderDoor] Probe requested', {
    capability: input.capability,
    provider: input.provider,
    hasApiKeyId: !!input.apiKeyId,
    unsavedKey: !!input.apiKey,
    hasBaseUrl: !!input.baseUrl,
    hasModel: !!input.modelName,
  })
  switch (input.capability) {
    case 'chat':
      return input.modelName ? probeChatMessage(repos, input) : probeChatConnection(repos, input)
    case 'image':
      return probeImage(repos, input)
    case 'embedding':
      return probeEmbedding(repos, input)
  }
}

/** The target of a probe: the key and address, with the caller's own checks left to it. */
function probeTarget(repos: DoorRepos, input: ProbeProviderInput) {
  return resolveProviderTarget(repos, input, { baseUrlOptional: true, keyOptional: true })
}

async function probeChatConnection(repos: DoorRepos, input: ProbeProviderInput): Promise<ProbeProviderResult> {
  const provider = input.provider
  const target = await probeTarget(repos, input)
  if (!target.ok) return targetRefusal(target)
  const baseUrl = input.baseUrl || undefined

  const config = validateProviderConfig(provider, { apiKey: target.apiKey, baseUrl })
  if (!config.valid) {
    logger.debug('[ProviderDoor] Chat probe configuration refused', { provider, errors: config.errors })
    return refusal(400, config.errors[0] || 'Configuration validation failed', 'invalid-config')
  }

  const result = await testProviderConnection(provider, target.apiKey, baseUrl)
  if (result.valid) {
    logger.info('[ProviderDoor] Connection test passed', { provider })
    return { ok: true, passed: true, provider, message: `Successfully connected to ${provider}` }
  }
  logger.warn('[ProviderDoor] Connection test failed', { provider, error: result.error })
  return { ok: true, passed: false, provider, error: result.error ?? 'Connection test failed' }
}

async function probeChatMessage(repos: DoorRepos, input: ProbeProviderInput): Promise<ProbeProviderResult> {
  const provider = input.provider
  const modelName = input.modelName ?? ''
  const parameters = input.parameters ?? {}
  const target = await probeTarget(repos, input)
  if (!target.ok) return targetRefusal(target)
  const baseUrl = input.baseUrl || undefined

  const config = validateProviderConfig(provider, { apiKey: target.apiKey, baseUrl })
  if (!config.valid) {
    logger.debug('[ProviderDoor] Test message configuration refused', { provider, errors: config.errors })
    return refusal(400, config.errors[0] || 'Configuration validation failed', 'invalid-config')
  }

  const llmProvider = await createLLMProvider(provider, baseUrl)
  const requestParams = {
    model: modelName,
    messages: [{ role: 'user' as const, content: TEST_PROMPT }],
    temperature: parameters.temperature,
    maxTokens: parameters.max_tokens || 50,
    topP: parameters.top_p,
  }

  try {
    const response = await llmProvider.sendMessage(requestParams, target.apiKey)
    if (response && response.content !== undefined && response.content !== null) {
      const preview = truncateText(response.content, 100, { ellipsis: '...' })
      const message =
        preview.length === 0
          ? 'Test message successful! Model responded but returned empty content.'
          : `Test message successful! Model responded: "${preview}"`
      logger.info('[ProviderDoor] Test message answered', { provider, modelName })
      return {
        ok: true,
        passed: true,
        provider,
        modelName,
        message,
        responsePreview: truncateText(response.content, 200, { ellipsis: '' }),
      }
    }
    logger.warn('[ProviderDoor] Test message had no reply', { provider, modelName })
    return { ok: true, passed: false, provider, error: 'No response received from model', reason: 'no-response' }
  } catch (error) {
    const message = getErrorMessage(error, 'Failed to send test message')
    logger.warn('[ProviderDoor] Test message failed', { provider, modelName, error: message })
    return { ok: true, passed: false, provider, error: message }
  }
}

async function probeImage(repos: DoorRepos, input: ProbeProviderInput): Promise<ProbeProviderResult> {
  const provider = input.provider
  const target = await probeTarget(repos, input)
  if (!target.ok) return targetRefusal(target)

  let imageProvider: ReturnType<typeof createImageProvider>
  try {
    imageProvider = createImageProvider(provider, input.baseUrl || undefined)
  } catch {
    return refusal(400, `Provider ${provider} is not available`, 'provider-unavailable')
  }

  // A provider that needs a key is not asked without one being named.
  if (!input.apiKeyId && !input.apiKey && providerNeedsKey(provider)) {
    return refusal(400, `API key is required for ${provider.toUpperCase()} provider`, 'key-required')
  }

  try {
    const models = await imageProvider.getAvailableModels(target.apiKey)
    if (models && models.length > 0) {
      logger.info('[ProviderDoor] Image key check passed', { provider, modelCount: models.length })
      return { ok: true, passed: true, provider, message: 'API key is valid', modelCount: models.length }
    }
    return { ok: true, passed: false, provider, error: 'No models available with this API key' }
  } catch (error) {
    const message = getErrorMessage(error)
    logger.warn('[ProviderDoor] Image key check failed', { provider, error: message })
    return { ok: true, passed: false, provider, error: `Validation failed: ${message}` }
  }
}

async function probeEmbedding(repos: DoorRepos, input: ProbeProviderInput): Promise<ProbeProviderResult> {
  const provider = input.provider
  const providerRefusal = embeddingProviderRefusal(provider)
  if (providerRefusal) return refusal(400, providerRefusal, 'provider-unavailable')

  // The built-in (TF-IDF) embedder has no provider to call and is fitted
  // later from the instance's own text.
  if (provider === 'BUILTIN') {
    return { ok: true, passed: true, provider, message: 'Built-in embeddings need no connection.' }
  }

  const target = await probeTarget(repos, input)
  if (!target.ok) return targetRefusal(target)

  const now = new Date().toISOString()
  const transientProfile: EmbeddingProfile = {
    id: '00000000-0000-4000-8000-000000000000',
    name: 'Connection test',
    provider,
    apiKeyId: input.apiKeyId ?? null,
    baseUrl: input.baseUrl ?? null,
    modelName: input.modelName ?? '',
    dimensions: input.dimensions ?? null,
    truncateToDimensions: null,
    normalizeL2: true,
    isDefault: false,
    tags: [],
    createdAt: now,
    updatedAt: now,
  }

  try {
    const result = await generateEmbedding(EMBEDDING_TEST_TEXT, transientProfile, { resolvedApiKey: target.apiKey })
    logger.debug('[ProviderDoor] Test embedding succeeded', {
      provider,
      modelName: transientProfile.modelName,
      dimensions: result.dimensions,
    })
    return { ok: true, passed: true, provider, dimensions: result.dimensions }
  } catch (error) {
    const message = getErrorMessage(error)
    logger.warn('[ProviderDoor] Test embedding failed', { provider, modelName: transientProfile.modelName, error: message })
    return { ok: true, passed: false, provider, error: message }
  }
}
