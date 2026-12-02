/**
 * Disguise transfer — the handler behind
 * `POST /api/v1/disguises?action=move-to-tier` / `?action=copy-to-tier`
 * `{ disguiseId, from: { scope, id }, to: { scope, id } }`. Portraits are
 * carried; a move keeps the id. A live disguise of the same name at the
 * destination refuses it (`NAME_TAKEN`, 409).
 *
 * The rules live in `transferDisguise` (`lib/disguises/transfers.ts`).
 *
 * @module lib/disguises/routes/transfer
 */

import type { NextRequest } from 'next/server';
import type { RequestContext } from '@/lib/api/middleware';
import { badRequest, notFound, successResponse } from '@/lib/api/responses';
import { logger } from '@/lib/logger';
import { disguiseTransferSchema } from '@/lib/schemas/disguise.types';
import { resolveDisguiseLocation } from '@/lib/disguises/location';
import { transferDisguise } from '@/lib/disguises/transfers';
import { withDisguiseErrors } from '@/lib/disguises/routes/responses';

/** `mode` comes from the action (`move-to-tier` / `copy-to-tier`). */
export function handleDisguiseTransfer(mode: 'move' | 'copy') {
  return withDisguiseErrors(async (req: NextRequest, { user, repos }: RequestContext) => {
    const raw = (await req.json()) as Record<string, unknown>;
    const body = disguiseTransferSchema.parse({ ...raw, action: mode });
    const source = await resolveDisguiseLocation(body.from.scope, body.from.id, repos, user.id);
    const record = source ? await source.findDisguise(body.disguiseId) : null;
    if (!source || !record) return notFound('Disguise');

    const destination = await resolveDisguiseLocation(body.to.scope, body.to.id, repos, user.id, { ensure: true });
    if (!destination) return badRequest('Invalid destination');

    const { disguise } = await transferDisguise(repos, { action: body.action, source, destination, record, userId: user.id });
    logger.debug('[Disguise transfer] Done', { action: body.action, disguiseId: body.disguiseId, to: body.to.scope, context: 'disguises' });
    return successResponse({ disguise });
  });
}
