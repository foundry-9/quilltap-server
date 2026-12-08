/**
 * Quilltap General Disguises — collection endpoint.
 *
 * GET  /api/v1/disguises                  — every disguise in Quilltap General's `Disguises/` (`?includeArchived`)
 * GET  /api/v1/disguises?action=folders   — its folders
 * POST /api/v1/disguises                  — create a disguise there
 * POST …?action=duplicate | copy-from-character | create-folder | rename-folder | delete-folder | move-items | copy-items
 * POST …?action=move-to-tier | copy-to-tier — between shelves
 *
 * Handler bodies: `lib/disguises/routes/disguise-route-factory.ts`.
 */

import type { NextRequest } from 'next/server';
import { createDisguiseCollectionHandlers } from '@/lib/disguises/routes/disguise-route-factory';
import { handleDisguiseTransfer } from '@/lib/disguises/routes/transfer';
import { API } from '@/lib/api/contract';

const handlers = createDisguiseCollectionHandlers({
  contract: API['/api/v1/disguises'],
  scope: 'general',
  paramsToId: () => null,
  logTag: '[Disguises General v1]',
  logIdKey: 'generalId',
  // Cross-shelf moves live on the General collection alone.
  extraPostActions: {
    'move-to-tier': handleDisguiseTransfer('move'),
    'copy-to-tier': handleDisguiseTransfer('copy'),
  },
});

const noParams = { params: Promise.resolve({} as Record<string, never>) };

export const GET = (req: NextRequest) => handlers.GET(req, noParams);
export const POST = (req: NextRequest) => handlers.POST(req, noParams);
