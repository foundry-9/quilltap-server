/**
 * NanoGPT Moderation Provider for Quilltap
 *
 * POST /api/v1/moderations answers in OpenAI's moderation shape. Unlike
 * OpenAI's own endpoint it is billed (the moderation model's input rate), so
 * it declares `isFree: false`, and the host tries a free moderation provider first and reaches this one only
 * when no free one has a key. No `model` is sent: NanoGPT then uses its
 * default moderation model.
 *
 * Category names depend on the model. They are passed through as returned;
 * the host maps the ones it knows (OpenAI's) and keeps the rest by name.
 *
 * @see https://docs.nano-gpt.com/api-reference/endpoint/moderations
 */

import type {
  ModerationProviderPlugin,
  ModerationResult,
  ModerationCategoryResult,
} from '@quilltap/plugin-sdk';
import { createPluginLogger, getQuilltapUserAgent } from '@quilltap/plugin-sdk/runtime';

import { validateNanoGPTApiKey } from './api-key';
import { NANOGPT_CHECK_TIMEOUT_MS, nanogptUrl } from './models';

const logger = createPluginLogger('qtap-plugin-nanogpt:moderation');

interface NanoGPTModerationResponse {
  model?: string;
  results?: Array<{
    flagged: boolean;
    categories?: Record<string, boolean>;
    /** Optional: some moderation models answer with flags alone. */
    category_scores?: Record<string, number>;
  }>;
}

export const moderationPlugin: ModerationProviderPlugin = {
  metadata: {
    providerName: 'NANOGPT',
    displayName: 'NanoGPT Moderation',
    description: 'Content moderation via the NanoGPT moderation endpoint (billed per use)',
    abbreviation: 'NGT',
  },

  config: {
    requiresApiKey: true,
    apiKeyLabel: 'NanoGPT API Key',
    requiresBaseUrl: false,
    isFree: false,
  },

  moderate: async (content: string, apiKey: string, baseUrl?: string): Promise<ModerationResult> => {
    const url = nanogptUrl('/moderations', baseUrl);
    logger.debug('NanoGPT moderation request', { context: 'moderationPlugin.moderate', url, chars: content.length });

    // One deadline for the whole exchange, body included; the host's
    // gatekeeper falls back when this throws. The call-budget table has no
    // kind for a moderation call, so the plugin's own 15 s applies.
    const deadline = AbortSignal.timeout(NANOGPT_CHECK_TIMEOUT_MS);
    let response: Response;
    let data: NanoGPTModerationResponse | undefined;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          'User-Agent': getQuilltapUserAgent(),
        },
        body: JSON.stringify({ input: content }),
        signal: deadline,
      });
      if (response.ok) data = (await response.json()) as NanoGPTModerationResponse;
    } catch (error) {
      if ((error as { name?: unknown } | null)?.name === 'TimeoutError') {
        logger.warn('NanoGPT moderation timed out', { context: 'moderationPlugin.moderate', timeoutMs: NANOGPT_CHECK_TIMEOUT_MS });
        throw new Error(`NanoGPT moderation did not answer within ${NANOGPT_CHECK_TIMEOUT_MS / 1000} seconds`, { cause: error });
      }
      throw error;
    }

    if (!response.ok || !data) {
      const errorText = await response.text().catch(() => 'Unknown error');
      logger.error('NanoGPT moderation API error', {
        context: 'moderationPlugin.moderate',
        status: response.status,
        error: errorText,
      });
      throw new Error(`NanoGPT moderation API error (${response.status}): ${errorText}`);
    }

    const result = data.results?.[0];
    if (!result) {
      logger.warn('NanoGPT moderation returned empty results', { context: 'moderationPlugin.moderate' });
      return { flagged: false, categories: [] };
    }

    const names = new Set([
      ...Object.keys(result.categories ?? {}),
      ...Object.keys(result.category_scores ?? {}),
    ]);
    const categories: ModerationCategoryResult[] = [];
    for (const category of names) {
      const flagged = result.categories?.[category] === true;
      // A model that sends no score still says whether the category tripped.
      const score = result.category_scores?.[category] ?? (flagged ? 1 : 0);
      categories.push({ category, flagged, score });
    }

    logger.debug('NanoGPT moderation complete', {
      context: 'moderationPlugin.moderate',
      model: data.model,
      flagged: result.flagged,
      categoryCount: categories.length,
    });

    return { flagged: result.flagged === true, categories };
  },

  // The usage route checks the key without paying for a moderation call.
  validateApiKey: (apiKey: string, baseUrl?: string): Promise<boolean> =>
    validateNanoGPTApiKey(apiKey, baseUrl),
};
