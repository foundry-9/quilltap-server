import { NextRequest, NextResponse } from 'next/server';
import { dispatchAction } from '@/lib/api/middleware/actions';
import type { RequestContext } from '@/lib/api/middleware';
import { handleUploadFile } from '../actions';

export async function handlePost(
  request: NextRequest,
  ctx: RequestContext
): Promise<NextResponse> {
  return dispatchAction(request, {
    upload: () => handleUploadFile(request, ctx),
  });
}