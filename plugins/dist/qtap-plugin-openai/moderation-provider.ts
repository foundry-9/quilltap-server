/**
 * OpenAI Moderation Provider for Quilltap
 *
 * Uses OpenAI's dedicated moderation endpoint (POST /v1/moderations)
 * to classify content for dangerous/sensitive material. This endpoint
 * is purpose-built for content moderation and is free to use with
 * any OpenAI API key.
 *
 * @see https://platform.openai.com/docs/api-reference/moderations
 */

import type {
  ModerationProviderPlugin,
  ModerationResult,
  ModerationCategoryResult,
} from '@quilltap/plugin-sdk';
import { createPluginLogger, getQuilltapUserAgent } from '@quilltap/plugin-sdk/runtime';

const logger = createPluginLogger('qtap-plugin-openai:moderation');

/**
 * How long a moderation call (or the key check that makes one) may take. The
 * host runs moderation inline before an image is made and sets no deadline of
 * its own, so an endpoint that takes the connection and never answers would
 * otherwise hang the request.
 */
export const OPENAI_MODERATION_TIMEOUT_MS = 15_000;

/**
 * POST one input to the moderation route — the one request both `moderate`
 * and `validateApiKey` make. A deadline that passes throws an Error that says
 * so; any other failure is thrown as it came.
 */
async function postModeration(input: string, apiKey: string, baseUrl?: string): Promise<Response> {
  const url = baseUrl
    ? `${baseUrl.replace(/\/$/, '')}/v1/moderations`
    : 'https://api.openai.com/v1/moderations';
  logger.debug('OpenAI moderation request', { context: 'postModeration', url, chars: input.length });
  // The call-budget table has no moderation kind, so moderation keeps its own
  // 15 s deadline, made before the call and covering the body too.
  const deadline = AbortSignal.timeout(OPENAI_MODERATION_TIMEOUT_MS);
  try {
    return await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
        'User-Agent': getQuilltapUserAgent(),
      },
      body: JSON.stringify({ input }),
      signal: deadline,
    });
  } catch (error) {
    throw describeTimeout(error);
  }
}

/** A passed deadline as an Error with a sentence; anything else unchanged. */
function describeTimeout(error: unknown): unknown {
  if ((error as { name?: unknown } | null)?.name !== 'TimeoutError') return error;
  logger.warn('OpenAI moderation timed out', { context: 'postModeration', timeoutMs: OPENAI_MODERATION_TIMEOUT_MS });
  return new Error(`OpenAI moderation did not answer within ${OPENAI_MODERATION_TIMEOUT_MS / 1000} seconds`, { cause: error });
}

/**
 * OpenAI moderation response shape
 */
interface OpenAIModerationResponse {
  id: string;
  model: string;
  results: Array<{
    flagged: boolean;
    categories: Record<string, boolean>;
    category_scores: Record<string, number>;
  }>;
}

/**
 * OpenAI Moderation Provider Plugin
 *
 * Provides content moderation via the OpenAI moderation endpoint.
 * This is free to use and returns structured category flags with scores.
 */
export const moderationPlugin: ModerationProviderPlugin = {
  metadata: {
    providerName: 'OPENAI',
    displayName: 'OpenAI Moderation',
    description: 'Free content moderation via the OpenAI moderation endpoint',
    abbreviation: 'OAI',
  },

  config: {
    requiresApiKey: true,
    apiKeyLabel: 'OpenAI API Key',
    requiresBaseUrl: false,
    isFree: true,
  },

  moderate: async (
    content: string,
    apiKey: string,
    baseUrl?: string
  ): Promise<ModerationResult> => {
    const response = await postModeration(content, apiKey, baseUrl);

    if (!response.ok) {
      const errorText = await response.text().catch(() => 'Unknown error');
      logger.error('OpenAI moderation API error', {
        status: response.status,
        error: errorText,
      });
      throw new Error(`OpenAI moderation API error (${response.status}): ${errorText}`);
    }

    let data: OpenAIModerationResponse;
    try {
      data = await response.json() as OpenAIModerationResponse;
    } catch (error) {
      // The deadline covers the body too.
      throw describeTimeout(error);
    }

    if (!data.results || data.results.length === 0) {
      logger.warn('OpenAI moderation returned empty results');
      return { flagged: false, categories: [] };
    }

    const result = data.results[0];
    const categories: ModerationCategoryResult[] = [];

    // Map all OpenAI categories to our generic format
    for (const [category, flagged] of Object.entries(result.categories)) {
      const score = result.category_scores[category] ?? 0;
      categories.push({
        category,
        flagged,
        score,
      });
    }

    return {
      flagged: result.flagged,
      categories,
    };
  },

  validateApiKey: async (apiKey: string, baseUrl?: string): Promise<boolean> => {
    try {
      const response = await postModeration('test', apiKey, baseUrl);
      return response.ok;
    } catch {
      return false;
    }
  },
};
