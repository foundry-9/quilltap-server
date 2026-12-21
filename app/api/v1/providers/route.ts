/**
 * Providers API v1
 *
 * GET /api/v1/providers - The provider catalogue: every registered LLM and
 * search provider's facts (`lib/plugins/provider-catalogue.ts`), optionally
 * only those serving one `?capability=` (chat, image, embedding, search).
 */

import { createContextHandler } from '@/lib/api/middleware';
import { logger } from '@/lib/logger';
import { badRequest, serverError, successResponse } from '@/lib/api/responses';
import { listProvidersQuery } from '@/lib/api/contract/schemas/providers';
import { listProviderFacts } from '@/lib/plugins/provider-catalogue';
import { toError } from '@/lib/error-utils';
import { requestUrl } from '@/lib/api/request-url';

// ============================================================================
// GET Handler
// ============================================================================

export const GET = createContextHandler(async (req) => {
  const parsed = listProvidersQuery.safeParse({
    capability: requestUrl(req).searchParams.get('capability') ?? undefined,
  });
  if (!parsed.success) {
    logger.debug('[Providers v1] Refused an unknown capability', {
      capability: requestUrl(req).searchParams.get('capability'),
    });
    return badRequest('capability must be one of chat, image, embedding or search', parsed.error.issues);
  }

  try {
    const providers = listProviderFacts({ capability: parsed.data.capability });
    logger.info('[Providers v1] Listed providers', {
      capability: parsed.data.capability ?? null,
      llmCount: providers.filter((p) => p.type === 'llm').length,
      searchCount: providers.filter((p) => p.type === 'search').length,
      totalCount: providers.length,
    });
    return successResponse({
      providers,
      count: providers.length,
    });
  } catch (error) {
    logger.error(
      '[Providers v1] Error listing providers',
      {},
      toError(error)
    );
    return serverError('Failed to fetch providers');
  }
});
