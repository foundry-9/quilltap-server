/**
 * OpenRouter Embedding Provider Implementation
 *
 * Provides text embedding functionality using OpenRouter's embeddings API.
 * Supports multiple embedding models from various providers via unified API.
 * Every request is one bounded fetch (openrouter-api.ts).
 */

import { createPluginLogger } from '@quilltap/plugin-utils';
import {
  createOpenRouterEmbeddings,
  listOpenRouterEmbeddingModels,
  type OpenRouterEmbeddingsResponse,
} from './openrouter-api';

const logger = createPluginLogger('qtap-plugin-openrouter');

/**
 * Result of an embedding operation
 */
export interface EmbeddingResult {
  /** The embedding vector */
  embedding: number[];
  /** The model used */
  model: string;
  /** Number of dimensions */
  dimensions: number;
  /** Token usage information */
  usage?: {
    promptTokens: number;
    totalTokens: number;
    cost?: number;
  };
}

/**
 * OpenRouter Embedding Provider
 *
 * Wraps OpenRouter's embeddings API for generating text embeddings.
 * Supports multiple embedding models including OpenAI, Cohere, Voyage, etc.
 */
/** A vector as OpenRouter sends it: a float array, or base64 of float32s. */
function decodeEmbedding(embeddingData: number[] | string): number[] {
  if (typeof embeddingData !== 'string') return embeddingData;
  const buffer = Buffer.from(embeddingData, 'base64');
  return Array.from(new Float32Array(buffer.buffer, buffer.byteOffset, buffer.length / 4));
}

function usageOf(response: OpenRouterEmbeddingsResponse): EmbeddingResult['usage'] {
  return response.usage
    ? {
        promptTokens: response.usage.prompt_tokens,
        totalTokens: response.usage.total_tokens,
        cost: response.usage.cost,
      }
    : undefined;
}

/**
 * OpenRouter Embedding Provider
 *
 * Wraps OpenRouter's embeddings API for generating text embeddings.
 * Supports multiple embedding models including OpenAI, Cohere, Voyage, etc.
 */
export class OpenRouterEmbeddingProvider {
  /**
   * Generate an embedding for the given text
   *
   * @param text The text to embed
   * @param model The model to use (e.g., 'openai/text-embedding-3-small')
   * @param apiKey The OpenRouter API key
   * @param options Optional configuration (dimensions, encoding format)
   * @returns The embedding result
   */
  async generateEmbedding(
    text: string,
    model: string,
    apiKey: string,
    options?: {
      dimensions?: number;
    }
  ): Promise<EmbeddingResult> {
    const response = await createOpenRouterEmbeddings(apiKey, {
      input: text,
      model,
      dimensions: options?.dimensions,
    });

    const embeddingData = response.data[0]?.embedding;
    if (!embeddingData) {
      throw new Error('No embedding returned from OpenRouter');
    }

    const embedding = decodeEmbedding(embeddingData);
    return {
      embedding,
      model: response.model,
      dimensions: embedding.length,
      usage: usageOf(response),
    };
  }

  /**
   * Generate embeddings for multiple texts in a batch
   *
   * @param texts Array of texts to embed
   * @param model The model to use
   * @param apiKey The OpenRouter API key
   * @param options Optional configuration
   * @returns Array of embedding results
   */
  async generateBatchEmbeddings(
    texts: string[],
    model: string,
    apiKey: string,
    options?: {
      dimensions?: number;
    }
  ): Promise<EmbeddingResult[]> {
    const response = await createOpenRouterEmbeddings(apiKey, {
      input: texts,
      model,
      dimensions: options?.dimensions,
    });

    const usage = usageOf(response);
    const results: EmbeddingResult[] = [];
    for (const data of response.data) {
      if (!data.embedding) {
        continue;
      }
      const embedding = decodeEmbedding(data.embedding);
      results.push({
        embedding,
        model: response.model,
        dimensions: embedding.length,
        usage,
      });
    }
    return results;
  }

  /**
   * Get available embedding models from OpenRouter
   *
   * @param apiKey The OpenRouter API key
   * @returns Array of model IDs, empty when the list cannot be read
   */
  async getAvailableModels(apiKey: string): Promise<string[]> {
    try {
      const models = await listOpenRouterEmbeddingModels(apiKey);
      return models.map((m) => m.id);
    } catch (error) {
      logger.error(
        'Failed to fetch OpenRouter embedding models',
        { context: 'OpenRouterEmbeddingProvider.getAvailableModels' },
        error instanceof Error ? error : undefined
      );
      return [];
    }
  }
}
