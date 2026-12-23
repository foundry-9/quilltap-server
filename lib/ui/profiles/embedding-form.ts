/**
 * The embedding profile's form: the rows it reads, its draft, what it opens
 * with and the line about a model. Pure; shared by the React editor
 * (`components/profiles/EmbeddingProfileEditor.tsx`) and the Angular one (5.0
 * port).
 *
 * @module lib/ui/profiles/embedding-form
 */

import type { ApiKeyRow } from '@/lib/query/entity-lists'
import { providersForKind, withProviderChosen, type ProfileProviderRow } from '@/lib/ui/profiles/provider-facts'

/** A provider name: a bundled one or any installed plugin that provides embeddings (#511). */
export type EmbeddingProvider = string

export interface EmbeddingModel {
  id: string
  name: string
  dimensions?: number
  description?: string
  /** Whether this model is installed on the server (from dynamic fetch) */
  installed?: boolean
}

/**
 * Vocabulary stats for BUILTIN TF-IDF profiles
 */
export interface VocabularyStats {
  vocabularySize: number
  avgDocLength: number
  includeBigrams: boolean
  fittedAt: string
}

/**
 * Embedding status stats for a profile
 */
export interface EmbeddingStatusStats {
  pending: number
  embedded: number
  failed: number
  total: number
}

export interface EmbeddingProfile {
  id: string
  name: string
  provider: EmbeddingProvider
  apiKeyId?: string
  baseUrl?: string
  modelName: string
  dimensions?: number
  /** Matryoshka slice target — vectors longer than this are truncated before storage. */
  truncateToDimensions?: number | null
  /** Whether stored embeddings are L2-normalised (default true). */
  normalizeL2?: boolean
  isDefault: boolean
  apiKey?: ApiKeyRow | null
  /** Vocabulary stats for BUILTIN profiles */
  vocabularyStats?: VocabularyStats | null
  /** Embedding status stats */
  embeddingStats?: EmbeddingStatusStats | null
}

export interface EmbeddingProfileFormData {
  name: string
  provider: EmbeddingProvider
  apiKeyId: string
  baseUrl: string
  modelName: string
  dimensions: string
  isDefault: boolean
}

/** The built-in TF-IDF embedder: no model to choose, no vector size to set. */
export const BUILTIN_PROVIDER = 'BUILTIN'
export const BUILTIN_MODEL = 'tfidf-bm25-v1'

/** What the editor opens with: the stored profile, or a new one on the first embedding provider. */
export function openingEmbeddingDraft(
  profile: EmbeddingProfile | null,
  initialProvider: string | undefined,
  providers: ProfileProviderRow[],
  apiKeys: ApiKeyRow[],
): EmbeddingProfileFormData {
  if (profile) {
    return {
      name: profile.name || '',
      provider: profile.provider,
      apiKeyId: profile.apiKeyId || '',
      baseUrl: profile.baseUrl || '',
      modelName: profile.modelName || '',
      dimensions: profile.dimensions?.toString() || '',
      isDefault: profile.isDefault || false,
    }
  }
  const choices = providersForKind(providers, 'embedding')
  const preset = initialProvider ? choices.find((p) => p.name === initialProvider)?.name : undefined
  const provider = preset || choices[0]?.name || BUILTIN_PROVIDER
  const blank: EmbeddingProfileFormData = {
    name: '',
    provider,
    apiKeyId: '',
    baseUrl: '',
    modelName: '',
    dimensions: '',
    isDefault: false,
  }
  return withProviderChosen(blank, provider, { rows: providers, keys: apiKeys, fromCard: !!preset })
}

/** A line about a model: its name where it differs from its id, its size, its description. */
export function describeModel(model: EmbeddingModel | undefined): string | null {
  if (!model) return null
  const parts = [
    model.name && model.name !== model.id ? model.name : null,
    model.dimensions ? `${model.dimensions} dimensions` : null,
    model.description || null,
  ].filter(Boolean)
  return parts.length > 0 ? parts.join(' — ') : null
}

/** What a save that begins a re-embedding says. */
export const REEMBEDDING_BEGUN =
  'Re-embedding has begun with the new default profile. Help documentation goes first, then memories and conversations; the Emb badge in the header shows its progress.'
