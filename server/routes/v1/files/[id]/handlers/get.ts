import type { ApiResponse } from '@/lib/api/responses';
import type { RequestContext } from '@/lib/api/middleware';
import { dispatchAction } from '@/lib/api/middleware/actions';
import { handleDownloadFile, handleGetThumbnail } from '../actions';
import { API } from '@/lib/api/contract';

export async function handleGet(
  request: Request,
  ctx: RequestContext,
  fileId: string
): Promise<ApiResponse> {
  return dispatchAction(
    request,
    API['/api/v1/files/[id]'].GET,
    { thumbnail: () => handleGetThumbnail(request, ctx, fileId) },
    () => handleDownloadFile(ctx, fileId, request)
  );
}