import { NextRequest, NextResponse } from 'next/server';
import { dispatchAction } from '@/lib/api/middleware/actions';
import type { RequestContext } from '@/lib/api/middleware';
import { handleRelinkFromBackup, handleUploadFile } from '../actions';
import { API } from '@/lib/api/contract';

export async function handlePost(
  request: NextRequest,
  ctx: RequestContext
): Promise<NextResponse> {
  return dispatchAction(request, API['/api/v1/files'].POST, {
    upload: () => handleUploadFile(request, ctx),
    'relink-from-backup': () => handleRelinkFromBackup(request),
  });
}