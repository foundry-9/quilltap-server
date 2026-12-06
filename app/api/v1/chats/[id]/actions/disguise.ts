/**
 * Chats API v1 - Disguise Actions
 *
 * POST ?action=disguise — put a disguise on a seat, take it off, change it,
 * refresh it from its file, or let more seats in on it (`lib/disguises/wear.ts`).
 * GET ?action=disguise-ledger — the chat's ledger rows (operator view), with
 * the portraits resolved, for the Salon's names and faces.
 *
 * Design of record: docs/developer/features/disguises.md ("API").
 */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logger } from '@/lib/logger';
import { badRequest, notFound, serverError } from '@/lib/api/responses';
import type { RequestContext } from '@/lib/api/middleware';
import { DisguiseRefSchema } from '@/lib/schemas/disguise.types';
import {
  changeDisguise,
  putOnDisguise,
  refreshDisguise,
  setDisguiseAudience,
  takeOffDisguise,
  WearRefusal,
} from '@/lib/disguises/wear';
import { resolveCharacterAvatar } from '@/lib/photos/resolve-character-avatar';

const AnnounceSchema = z.enum(['swap', 'reveal', 'none']);
const KnownToSchema = z.union([z.literal('everyone'), z.array(z.string().min(1)).max(100)]);

export const disguiseActionSchema = z
  .object({
    participantId: z.string().min(1),
    op: z.enum(['put-on', 'take-off', 'change', 'refresh', 'set-audience']),
    disguise: DisguiseRefSchema.optional(),
    announce: AnnounceSchema.optional(),
    knownTo: KnownToSchema.optional(),
    dress: z.boolean().optional(),
    changeBack: z.boolean().optional(),
  })
  .strict();

/** POST ?action=disguise */
export async function handleDisguise(
  req: NextRequest,
  chatId: string,
  { user }: RequestContext,
): Promise<NextResponse> {
  const parsed = disguiseActionSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return badRequest(parsed.error.issues.map((i) => i.message).join('; '));
  const body = parsed.data;
  const base = { userId: user.id, chatId, participantId: body.participantId };
  logger.debug('[Chats v1] Disguise action', { chatId, participantId: body.participantId, op: body.op, context: 'disguises' });
  try {
    let result;
    switch (body.op) {
      case 'put-on':
      case 'change': {
        if (!body.disguise) return badRequest('A disguise is required');
        const input = { ...base, disguise: body.disguise, announce: body.announce, knownTo: body.knownTo, dress: body.dress };
        result = body.op === 'put-on' ? await putOnDisguise(input) : await changeDisguise(input);
        break;
      }
      case 'take-off':
        result = await takeOffDisguise({ ...base, announce: body.announce, changeBack: body.changeBack });
        break;
      case 'refresh':
        result = await refreshDisguise({ ...base, announce: body.announce });
        break;
      case 'set-audience':
        if (!body.knownTo) return badRequest('Who is to be let in is required');
        result = await setDisguiseAudience({ ...base, knownTo: body.knownTo });
        break;
    }
    return NextResponse.json({ data: result });
  } catch (error) {
    if (error instanceof WearRefusal) {
      logger.info('[Chats v1] Disguise refused', { chatId, op: body.op, code: error.code, context: 'disguises' });
      return NextResponse.json({ error: error.message, code: error.code, details: error.details }, { status: error.status });
    }
    logger.error('[Chats v1] Disguise action failed', { chatId, op: body.op }, error instanceof Error ? error : undefined);
    return serverError('The change of face could not be made');
  }
}

/** GET ?action=disguise-ledger */
export async function handleGetDisguiseLedger(
  chatId: string,
  { repos }: RequestContext,
): Promise<NextResponse> {
  try {
    const chat = await repos.chats.findById(chatId);
    if (!chat) return notFound('Chat');
    const rows = await repos.disguiseTimeline.findByChatId(chatId);
    const portraitUrls: Record<string, string | null> = {};
    for (const row of rows) {
      const id = row.snapshot?.portraitImageId;
      if (!id || id in portraitUrls) continue;
      try {
        portraitUrls[id] = (await resolveCharacterAvatar(id, repos))?.url ?? null;
      } catch (error) {
        logger.debug('[Chats v1] A disguise portrait could not be resolved; it shows the mask', {
          chatId,
          imageId: id,
          error: error instanceof Error ? error.message : String(error),
          context: 'disguises',
        });
        portraitUrls[id] = null;
      }
    }
    logger.debug('[Chats v1] Disguise ledger read', { chatId, rows: rows.length, context: 'disguises' });
    return NextResponse.json({ data: { rows, portraitUrls } });
  } catch (error) {
    logger.error('[Chats v1] Error loading the disguise ledger', { chatId }, error instanceof Error ? error : undefined);
    return serverError('Failed to load the disguise ledger');
  }
}
