/**
 * The provider door's shapes that the browser reads as well as the server: a
 * model list, a model in it, where a list comes from, and a probe's sampling
 * settings.
 *
 * Types only, and no import from server code: `lib/ui/provider-models.ts` and
 * the Angular app (5.0 port) name these, and a type import of
 * `provider-door.ts` itself would put the whole server behind it into the
 * browser's type-check. `provider-door.ts` re-exports every one, so server
 * code goes on importing them from the door.
 *
 * @module lib/plugins/provider-door.types
 */

import type { ImageLoraSupport, ModelWarning } from '@quilltap/plugin-sdk'

/**
 * Where a list comes from: `provider` asks the provider, `builtin` gives the
 * plugin's own list without asking, `auto` asks when it can and falls back
 * to the plugin's list. Chat always asks; image reads `builtin` and treats the
 * other two as `auto`.
 */
export type ModelListSource = 'auto' | 'provider' | 'builtin'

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

/** Sampling settings a chat probe's test message carries. */
export interface ProbeParameters {
  temperature?: number
  max_tokens?: number
  top_p?: number
}
