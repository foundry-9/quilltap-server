import type { ApiResponse } from '@/lib/api/responses';
import type { RequestContext } from '@/lib/api/middleware';
import { handleDeleteFile } from '../actions';

export async function handleDelete(
  request: Request,
  ctx: RequestContext,
  fileId: string
): Promise<ApiResponse> {
  return handleDeleteFile(request, ctx, fileId);
}