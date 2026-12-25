/**
 * The setup wizard's and Quick Setup's shared shapes: a provider as the wizard
 * lists it, the parts of an AI stack, and what an existing setup already holds.
 *
 * @module lib/ui/first-run/types
 */

import type { ExistingProfileRef } from './profile-plan'
import type { PluginIconData } from '@/lib/ui/provider-mark'

export interface ProviderInfo {
  id: string
  displayName: string
  description: string
  abbreviation: string
  /** The plugin's icon data, when it supplies one (`GET /api/v1/providers`) */
  icon?: PluginIconData | null
  capabilities: {
    chat: boolean
    imageGeneration: boolean
    embeddings: boolean
    webSearch: boolean
  }
  configRequirements: {
    requiresApiKey: boolean
    requiresBaseUrl: boolean
    apiKeyLabel?: string
    baseUrlLabel?: string
    baseUrlDefault?: string
    baseUrlPlaceholder?: string
  }
}

/**
 * Shown in the key field for a key that already exists (settings mode). It is
 * never a real key: validating with it untouched tests the stored key.
 */
export const EXISTING_KEY_MASK = '********'

export interface ChatConfig {
  provider: string
  model: string
}

export interface CheapConfig {
  /** The wizard offers the first two; Local First is only ever found, and kept. */
  strategy: 'PROVIDER_CHEAPEST' | 'USER_DEFINED' | 'LOCAL_FIRST'
  provider?: string
  model?: string
}

export interface EmbeddingConfig {
  provider: string
  model: string
  dimensions?: number
}

export interface ImageConfig {
  provider: string
  model: string
}

/**
 * The profiles each part was preloaded from, so a save can keep or update
 * them instead of creating duplicates (#268).
 */
export interface ExistingProfiles {
  chat?: ExistingProfileRef
  cheap?: ExistingProfileRef
  embedding?: ExistingProfileRef
  /** The instance's own Built-in (TF-IDF) embedder, whichever profile is the default. */
  builtinEmbedding?: ExistingProfileRef & { isDefault: boolean }
  image?: ExistingProfileRef
}

/** Names already taken, per profile kind. */
export interface TakenProfileNames {
  connection: string[]
  embedding: string[]
  image: string[]
}
