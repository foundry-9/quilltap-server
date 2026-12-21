/**
 * Files API v1 - Collection Endpoint
 *
 * GET /api/v1/files - List files (filter by projectId, folderPath, category, or filter=general)
 * GET /api/v1/files?action=find-by-sha256&sha256=… - Where content with this hash is already stored (#659)
 * POST /api/v1/files?action=upload - Upload a file (multipart/form-data)
 * POST /api/v1/files?action=relink-from-backup - Relink references to deleted file rows through an older backup's content hashes ({ backup, dryRun? })
 */

import { createContextHandler } from '@/lib/api/middleware';
import { dispatchAction } from '@/lib/api/middleware/actions';
import { API } from '@/lib/api/contract';
import { handleGet, handlePost } from './handlers';
import { handleFindBySha256 } from './actions';

export const GET = createContextHandler(async (request, ctx) =>
  dispatchAction(
    request,
    API['/api/v1/files'].GET,
    { 'find-by-sha256': () => handleFindBySha256(request, ctx) },
    () => handleGet(request, ctx),
  ),
);
export const POST = createContextHandler(handlePost);
