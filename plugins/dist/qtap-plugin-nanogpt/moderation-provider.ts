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
import { callBudgetMs, callSignal, createPluginLogger, getQuilltapUserAgent } from '@quilltap/plugin-sdk/runtime';

import { validateNanoGPTApiKey } from './api-key';
import { nanogptUrl } from './models';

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

/** A yes or no, also when a model writes it as text. Undefined when it is neither. */
function readFlag(value: unknown): boolean | undefined {
  const word = String(value).toLowerCase();
  return word === 'true' ? true : word === 'false' ? false : undefined;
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

    // One deadline for the whole exchange, body included: the call-budget
    // table's moderation budget. The host's gatekeeper falls back when this
    // throws.
    const deadline = callSignal('moderation');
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
        const timeoutMs = callBudgetMs('moderation');
        logger.warn('NanoGPT moderation timed out', { context: 'moderationPlugin.moderate', timeoutMs });
        throw new Error(`NanoGPT moderation did not answer within ${timeoutMs / 1000} seconds`, { cause: error });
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
    const names = new Set([
      ...Object.keys(result?.categories ?? {}),
      ...Object.keys(result?.category_scores ?? {}),
    ]);
    const answered = readFlag(result?.flagged);
    if (!result || (answered === undefined && names.size === 0)) {
      // Nothing was judged, so this is a failed check and not a clean one.
      logger.warn('NanoGPT moderation returned no result', { context: 'moderationPlugin.moderate' });
      throw new Error('NanoGPT moderation returned no result');
    }

    const categories: ModerationCategoryResult[] = [];
    for (const category of names) {
      const flagged = readFlag(result.categories?.[category]) === true;
      // A model that sends no score still says whether the category tripped.
      const score = result.category_scores?.[category] ?? (flagged ? 1 : 0);
      categories.push({ category, flagged, score });
    }

    // Without a word of its own, a result is flagged when one of its categories is.
    const flagged = answered ?? categories.some((entry) => entry.flagged);

    logger.debug('NanoGPT moderation complete', {
      context: 'moderationPlugin.moderate',
      model: data.model,
      flagged,
      categoryCount: categories.length,
    });

    return { flagged, categories };
  },

  // The usage route checks the key without paying for a moderation call.
  validateApiKey: (apiKey: string, baseUrl?: string): Promise<boolean> =>
    validateNanoGPTApiKey(apiKey, baseUrl),
};
