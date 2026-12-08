/**
 * Pepper Vault API v1 — DEPRECATED
 *
 * This endpoint has been replaced by /api/v1/system/unlock.
 * Returns 410 Gone for all requests to signal clients to update.
 *
 * @deprecated Use /api/v1/system/unlock instead
 */

import { NextResponse } from 'next/server';
import { createContextFreeHandler } from '@/lib/api/middleware';

export const dynamic = 'force-dynamic';

const GONE_BODY = {
  error: 'Gone',
  message: 'The pepper-vault endpoint has been replaced by /api/v1/system/unlock',
  replacement: '/api/v1/system/unlock',
};

export const GET = createContextFreeHandler(async () => {
  return NextResponse.json(GONE_BODY, { status: 410 });
});

export const POST = createContextFreeHandler(async () => {
  return NextResponse.json(GONE_BODY, { status: 410 });
});
