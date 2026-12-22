/**
 * The two requests of the browser's door to the provider door: a provider's
 * model list (`POST /api/v1/models`) and a probe
 * (`POST /api/v1/models?action=probe`), with their types.
 *
 * Shared by React's hooks (`lib/hooks/use-provider-models.ts`), the setup
 * wizard's requests (`lib/ui/first-run/wizard-api.ts`) and the Angular app
 * (5.0 port); nothing else in the browser asks a provider for its models or
 * probes it.
 *
 * A list is asked with a stored key (`apiKeyId`) or none; only a probe takes
 * an unsaved key (`apiKey`), which never enters a query key or the cache.
 *
 * Client code: it imports nothing from `lib/plugins/` but the types of
 * `provider-door.types.ts`, which has no server import.
 *
 * @module lib/ui/provider-models
 */

import { apiFetch } from '@/lib/query/fetcher'
import type { ProviderCapability } from '@/lib/schemas/provider-kind'
import type { ModelListSource, ProbeParameters, ProviderModelList } from '@/lib/plugins/provider-door.types'

export type { ProviderCapability, ModelListSource }

/** Which provider to list, with which stored key and address. */
export interface ProviderModelsTarget {
  provider: string
  apiKeyId?: string | null
  baseUrl?: string | null
  /** Image and embedding: where the list comes from (default `auto`). */
  source?: ModelListSource
}

/**
 * A list as `POST /api/v1/models` answers it. A chat list carries only
 * `provider`, `models`, `modelsWithInfo` and `count`.
 */
export type ProviderModelsResponse = Omit<ProviderModelList, 'source'> & {
  source?: ProviderModelList['source']
}

/** What a probe sends. */
export interface ProviderProbeInput {
  provider: string
  apiKeyId?: string | null
  /** A key that has not been stored; used instead of `apiKeyId`, never stored. */
  apiKey?: string
  baseUrl?: string | null
  modelName?: string | null
  parameters?: ProbeParameters
  dimensions?: number | null
}

/**
 * A probe's answer when the provider was asked: `ok` says whether it passed.
 * A refused request (a key that does not exist or was saved for another
 * provider, a missing key or address) is an error carrying the reason.
 */
export interface ProviderProbeResponse {
  ok: boolean
  capability: ProviderCapability
  provider: string
  message?: string
  error?: string
  modelName?: string
  responsePreview?: string
  modelCount?: number
  dimensions?: number
}

const JSON_HEADERS = { 'Content-Type': 'application/json' }

/** Ask for a provider's model list. Throws `ApiFetchError` on a refusal. */
export function requestProviderModels(
  capability: ProviderCapability,
  target: ProviderModelsTarget,
  signal?: AbortSignal,
): Promise<ProviderModelsResponse> {
  return apiFetch<ProviderModelsResponse>('/api/v1/models', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      capability,
      provider: target.provider,
      apiKeyId: target.apiKeyId || undefined,
      baseUrl: target.baseUrl || undefined,
      ...(target.source ? { source: target.source } : {}),
    }),
    signal,
  })
}

/** Probe a provider. Throws `ApiFetchError` on a refusal. */
export function requestProviderProbe(
  capability: ProviderCapability,
  input: ProviderProbeInput,
  signal?: AbortSignal,
): Promise<ProviderProbeResponse> {
  return apiFetch<ProviderProbeResponse>('/api/v1/models?action=probe', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      capability,
      provider: input.provider,
      apiKeyId: input.apiKeyId || undefined,
      apiKey: input.apiKey || undefined,
      baseUrl: input.baseUrl || undefined,
      ...(input.modelName ? { modelName: input.modelName } : {}),
      ...(input.parameters ? { parameters: input.parameters } : {}),
      ...(input.dimensions ? { dimensions: input.dimensions } : {}),
    }),
    signal,
  })
}
