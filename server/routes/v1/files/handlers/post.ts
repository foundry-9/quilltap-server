import type { ApiResponse } from '@/lib/api/responses';
import { dispatchAction } from '@/lib/api/middleware/actions';
import type { RequestContext } from '@/lib/api/middleware';
import { handleRelinkFromBackup, handleUploadFile } from '../actions';
import { API } from '@/lib/api/contract';

export async function handlePost(
  request: Request,
  ctx: RequestContext
): Promise<ApiResponse> {
  return dispatchAction(request, API['/api/v1/files'].POST, {
    upload: () => handleUploadFile(request, ctx),
    'relink-from-backup': () => handleRelinkFromBackup(request),
  });
}