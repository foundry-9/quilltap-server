/**
 * GET /api/v1/files?action=find-by-sha256&sha256=…
 *
 * Where content with this SHA-256 is already stored (#659): every live link
 * to those bytes, in any store, through the one content lookup
 * (`findStoredFilesBySha256`). A client hashes a file before uploading it and
 * learns whether, and where, it is already here. Reads only.
 */

import { requestUrl } from '@/lib/api/request-url';
import type { RequestContext } from '@/lib/api/middleware';
import { serverError, successResponse, validationError, type ApiResponse } from '@/lib/api/responses';
import { findBySha256Query } from '@/lib/api/contract/schemas/files';
import type { StoredContentMatch, StoredContentMatchesResponse } from '@/lib/api/contract/responses/files';
import { findStoredFilesBySha256 } from '@/lib/files/stored-file-records';
import { logger } from '@/lib/logger';
import { toError } from '@/lib/error-utils';
import { readOr } from '@/lib/database/repositories/read-or';

export async function handleFindBySha256(request: Request, ctx: RequestContext): Promise<ApiResponse> {
  const parsed = findBySha256Query.safeParse({ sha256: requestUrl(request).searchParams.get('sha256') ?? '' });
  if (!parsed.success) {
    return validationError(parsed.error);
  }
  const sha256 = parsed.data.sha256.toLowerCase();
  try {
    const records = await findStoredFilesBySha256(sha256, ctx.repos);
    const storeNames = new Map<string, string | null>();
    for (const mountPointId of new Set(records.map((record) => record.link.mountPointId))) {
      const store = await readOr(null, () => ctx.repos.docMountPoints.findById(mountPointId), 'the copy is listed without the name of its store');
      storeNames.set(mountPointId, store?.name ?? null);
    }
    const matches: StoredContentMatch[] = records.map(({ linkId, link, meta }) => ({
      linkId,
      mountPointId: link.mountPointId,
      storeName: storeNames.get(link.mountPointId) ?? null,
      relativePath: link.relativePath,
      fileName: link.fileName,
      sizeBytes: link.fileSizeBytes,
      filed: meta !== null,
      category: meta?.category ?? null,
      createdAt: link.createdAt,
    }));
    logger.debug('[Files API] Looked up stored content by hash', { sha256, matches: matches.length });
    return successResponse<StoredContentMatchesResponse>({ sha256, matches });
  } catch (error) {
    logger.error('[Files API] Content lookup by hash failed', { sha256 }, toError(error));
    return serverError('Failed to look up stored content');
  }
}
