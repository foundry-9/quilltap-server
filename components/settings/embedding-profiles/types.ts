/**
 * Type definitions for embedding profiles. They are
 * `lib/ui/profiles/embedding-form.ts`, which the Angular app shares (5.0
 * port); they are re-exported here.
 */

import type { ApiKeyRow } from '@/lib/hooks/use-profiles'

/** An API key row, as every settings list reads it. */
export type ApiKey = ApiKeyRow

export type {
  EmbeddingModel,
  EmbeddingProfile,
  EmbeddingProfileFormData,
  EmbeddingProvider,
  EmbeddingStatusStats,
  VocabularyStats,
} from '@/lib/ui/profiles/embedding-form'
