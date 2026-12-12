/**
 * Built-in Embeddings Provider Plugin for Quilltap
 *
 * This plugin provides offline, zero-dependency text embeddings using
 * TF-IDF with BM25 enhancement and Porter stemming.
 *
 * Key features:
 * - No API keys required
 * - Works entirely offline
 * - Zero external dependencies
 * - Porter stemming for word normalization
 * - BM25-enhanced TF-IDF for better relevance scoring
 * - Bigram support for phrase matching
 *
 * The embeddings are vocabulary-based, meaning all documents must be
 * processed with the same vocabulary. When documents are added or
 * updated, the vocabulary should be refitted and all embeddings regenerated.
 */

import type { EmbeddingModelInfo, ProviderPlugin } from '@quilltap/plugin-sdk';
import { BuiltinEmbeddingProvider, BUILTIN_MODEL_NAME } from './embedding-provider';

/**
 * The Built-in Embeddings Provider Plugin
 *
 * A provider plugin with only an embedding part (manifest capability
 * `EMBEDDING_PROVIDER`): it offers no chat models and no image generation.
 *
 * The host also imports this module directly, without the plugin loader and
 * so without the SDK it lends (the embedding refit job reads
 * `TfIdfVectorizer`), so it imports only types from the SDK; the plugin build
 * fails if its bundle requires the SDK at run time.
 */
export const plugin: ProviderPlugin = {
  metadata: {
    providerName: 'BUILTIN',
    displayName: 'Built-in (TF-IDF)',
    description: 'Offline embeddings using TF-IDF with BM25 enhancement - no API keys required',
    abbreviation: 'TF',
  },

  config: {
    requiresApiKey: false,
    requiresBaseUrl: false,
  },

  /**
   * Validate API key
   *
   * Built-in provider does not use API keys, always returns true.
   */
  validateApiKey: async () => {
    return true;
  },

  embedding: {
    /**
     * Factory method to create the embedding provider
     *
     * Returns a LocalEmbeddingProvider that must be fitted on a corpus
     * before use. The vocabulary state should be persisted to the database.
     */
    createProvider: () => {
      return new BuiltinEmbeddingProvider(true); // Include bigrams
    },

    /**
     * Get embedding models
     *
     * Returns information about the TF-IDF embedding model.
     * Note: dimensions are not fixed - they depend on vocabulary size.
     */
    getModels: (): EmbeddingModelInfo[] => {
      return [
        {
          id: BUILTIN_MODEL_NAME,
          name: 'TF-IDF with BM25',
          description:
            'Offline embedding model using TF-IDF with BM25 enhancement and Porter stemming. ' +
            'Dimensions vary based on vocabulary size (typically 1000-50000). ' +
            'Requires fitting on your document corpus.',
        },
      ];
    },
  },
};

export default plugin;

// Re-export useful types and classes for direct use
export { BuiltinEmbeddingProvider, BUILTIN_MODEL_NAME } from './embedding-provider';
export { TfIdfVectorizer } from './tfidf-vectorizer';
export { stem, tokenize, generateBigrams, STOP_WORDS } from './porter-stemmer';
