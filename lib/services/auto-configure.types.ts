/**
 * What Auto-Configure answers, as types alone: the service
 * (`auto-configure.service.ts`) re-exports them, and the browser reads them
 * from here without the server code behind it.
 *
 * @module services/auto-configure.types
 */

import type { ModelFactSource } from '@/lib/llm/model-fact-source.types'
import type { ModelCapability } from '@/lib/schemas/profile.types'

/** The fields Auto-Configure sets, each reported with its source. */
export type AutoConfigureField =
  | 'maxContext'
  | 'maxTokens'
  | 'temperature'
  | 'topP'
  | 'isDangerousCompatible'
  | 'modelClass'
  | 'capability'
  | 'supportsTools'
  | 'supportsImages'

/** The settings an Auto-Configure run on a saved profile can leave as they were. */
export type AutoConfigureKeptSetting = 'temperature' | 'topP' | 'isDangerousCompatible' | 'pseudoToolMode'

/**
 * Result of auto-configuration analysis
 */
export interface AutoConfigureResult {
  /** Maximum context window size in tokens */
  maxContext: number
  /** Maximum output/completion tokens */
  maxTokens: number
  /** Recommended temperature setting (0-2) */
  temperature: number
  /** Recommended top_p / nucleus sampling setting (0-1) */
  topP: number
  /** Whether this model is known to be uncensored / unmoderated */
  isDangerousCompatible: boolean
  /** Recommended model class tier name, derived from the limits */
  modelClass: string
  /** How capable the model is, as the analysis LLM judges it; null when no LLM answered or it could not say */
  capability: ModelCapability | null
  /** Native tool calling on this route: true / false when a catalog says, null when unknown */
  supportsTools: boolean | null
  /** Image input on this route: true / false when a catalog says, null when unknown */
  supportsImages: boolean | null
  /**
   * A tool-mode recommendation: 'simple-json' when the route is known to lack
   * native tool calling — a catalog says so, or its own logs show native
   * calls failing — otherwise null (leave the profile's mode alone).
   */
  pseudoToolMode: 'simple-json' | null
  /** Where each field came from */
  fieldSources: Record<AutoConfigureField, ModelFactSource>
  /** Source URLs used for the analysis */
  searchSources: string[]
  /** Why the provider's live catalog could not be read, when it was tried and failed */
  catalogError?: string
}
