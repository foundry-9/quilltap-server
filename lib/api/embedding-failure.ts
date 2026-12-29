/**
 * The one HTTP answer for a search that needs an embedding and did not get one.
 *
 * An `EmbeddingError` says why the text could not be embedded (no profile, no
 * key, a provider that refused or did not answer), and the person can act on
 * it: it is a 400 with the reason and the code `EMBEDDING_FAILED`. Anything
 * else is not this file's: null, and the caller goes on as before.
 */

import { logger } from '@/lib/logger';
import { errorResponse, type ApiResponse } from '@/lib/api/responses';
import { EmbeddingError } from '@/lib/embedding/embedding-service';

/**
 * @param error whatever the search threw
 * @param label the search, as the log names it ("semantic search")
 */
export function embeddingFailureResponse(error: unknown, label: string): ApiResponse | null {
  if (!(error instanceof EmbeddingError)) return null;
  logger.warn(`[Embedding] Embedding failed for ${label}`, { provider: error.provider, message: error.message });
  return errorResponse(error.message, 400, { code: 'EMBEDDING_FAILED' });
}
