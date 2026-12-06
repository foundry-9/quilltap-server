/**
 * NanoGPT API key validation.
 *
 * The model listings answer 200 whatever key they are sent — the key only adds
 * account-specific detail — so listing models proves nothing about a key.
 * GET /api/v1/usage is free, reads nothing but the key's own totals, and
 * answers 401 for a key NanoGPT does not recognise.
 */

import { createPluginLogger, getQuilltapUserAgent } from '@quilltap/plugin-utils';
import { NANOGPT_CHECK_TIMEOUT_MS, nanogptUrl } from './models';

const logger = createPluginLogger('qtap-plugin-nanogpt');

/**
 * True unless NanoGPT rejects the key. Only an authentication answer (401 or
 * 403) counts as a rejection: a rate limit or an outage says nothing about
 * the key, and failing a good key on a bad day would be worse than passing it.
 * A request that never reaches NanoGPT is a failure — nothing was checked.
 */
export async function validateNanoGPTApiKey(apiKey: string, baseUrl?: string): Promise<boolean> {
  if (!apiKey) return false;
  try {
    const response = await fetch(nanogptUrl('/usage', baseUrl), {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'User-Agent': getQuilltapUserAgent(),
      },
      signal: AbortSignal.timeout(NANOGPT_CHECK_TIMEOUT_MS),
    });
    const rejected = response.status === 401 || response.status === 403;
    logger.debug('Checked NanoGPT API key', {
      context: 'validateNanoGPTApiKey',
      status: response.status,
      rejected,
    });
    return !rejected;
  } catch (error) {
    logger.error(
      'NanoGPT API key check could not reach NanoGPT',
      { context: 'validateNanoGPTApiKey' },
      error instanceof Error ? error : undefined
    );
    return false;
  }
}
