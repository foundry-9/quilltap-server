/**
 * Chats API v1 - Outfit Actions
 *
 * GET /api/v1/chats/[id]?action=outfit         — Get equipped outfit state
 * GET /api/v1/chats/[id]?action=outfit-summary — Per-character resolved title summary
 * POST /api/v1/chats/[id]?action=equip         — Mutate equipped state
 * GET /api/v1/chats/[id]?action=wardrobe-history&characterId=… — One character's outfit timeline
 * POST /api/v1/chats/[id]?action=wardrobe-rollback — Return a character to a recorded outfit
 *
 * The POST body's put-on modes go through `lib/wardrobe/wear-ops.ts` — the
 * same resolution and refusals as the `wardrobe_wear` tool (an archived item
 * is never put on, bug 191) — and every mode commits through
 * `applyDisplacement`. `remove_from_slot` takes one item out of ONE slot; the
 * `wardrobe_take_off` tool's `remove` loops it over every slot the item covers.
 * The operator is dressing the character, so the project roster doesn't apply.
 */

import { requestUrl } from '@/lib/api/request-url';
import { z } from 'zod';
import { logger } from '@/lib/logger';
import { serverError, notFound, badRequest, type ApiResponse } from '@/lib/api/responses';
import type { RequestContext } from '@/lib/api/middleware';
import { applyDisplacement } from '@/lib/wardrobe/outfit-displacement';
import { isComposite, WARDROBE_SLOT_TYPES } from '@/lib/schemas/wardrobe.types';
import { equipBodySchema, rollbackBodySchema } from '@/lib/api/contract/schemas/chats';
import type { EquippedSlots, WardrobeItemType } from '@/lib/schemas/wardrobe.types';
import { loadWearablePool, type WearablePool } from '@/lib/wardrobe/pool';
import { buildOutfitSummary } from '@/lib/wardrobe/outfit-summary';
import { notifyWardrobeChanged } from '@/lib/wardrobe/outfit-change-effects';
import { commitFitting } from '@/lib/wardrobe/fitting';
import { resolveWearable, wearItem, type PutOnMode } from '@/lib/wardrobe/wear-ops';
import { rollbackWardrobe } from '@/lib/wardrobe/history/rollback';
import { changedByLabel, resolveHistorySlots, summarizeHistorySlots } from '@/lib/wardrobe/history/describe-entry';
import { operatorWardrobeProvenance } from '@/lib/wardrobe/history/operator-provenance';
import { toError } from '@/lib/error-utils';
import { readOr } from '@/lib/database/repositories/read-or';

/**
 * GET ?action=outfit — Return the full equipped outfit state for this chat
 */
export async function handleGetOutfit(
  chatId: string,
  { repos }: RequestContext
): Promise<ApiResponse> {
  try {

    const equippedOutfit = await repos.chats.getEquippedOutfit(chatId);

    return Response.json({ equippedOutfit: equippedOutfit ?? {} });
  } catch (error) {
    logger.error('[Chats v1] Error fetching equipped outfit', { chatId }, toError(error));
    return serverError('Failed to fetch equipped outfit');
  }
}

/**
 * GET ?action=outfit-summary — Return per-character equipped outfit with
 * resolved item titles. Each character's slots resolve against their own
 * wearable pool (the project and General tiers read once for the cast) by the
 * canonical rule: composites expanded, each leaf routed into every slot its
 * own `types` cover. Shape:
 *
 *   { summary: { [characterId]: { [slot]: [{ itemId, title }, ...] } } }
 */
export async function handleGetOutfitSummary(
  chatId: string,
  { repos }: RequestContext
): Promise<ApiResponse> {
  try {
    const summary = await buildOutfitSummary(repos, chatId);
    if (!summary) {
      return notFound('Chat');
    }
    return Response.json({ summary });
  } catch (error) {
    logger.error('[Chats v1] Error fetching equipped outfit summary', { chatId }, toError(error));
    return serverError('Failed to fetch equipped outfit summary');
  }
}

/** Commit a whole fitting at once (the dialog's Done / "Wear this fitting"), through `commitFitting`. */
async function setAll(
  { repos }: RequestContext,
  chatId: string,
  pool: WearablePool,
  slots: EquippedSlots,
  wornBundleIds: string[],
): Promise<ApiResponse | EquippedSlots> {
  const outcome = await commitFitting(repos, { chatId, pool, slots, wornBundleIds, source: 'ui' });
  if (!outcome.ok) return badRequest(outcome.message);
  return outcome.slots;
}

/**
 * POST ?action=equip — Mutate equipped state for a character in this chat.
 *
 * Body: `{ characterId, mode, slot?, itemId? }` — `wear` (alias `equip`),
 * `replace` and `add_to_slot` put an item on; `remove_from_slot` and
 * `clear_slot` take off; `set_all` commits a whole fitting.
 */
export async function handleEquipSlot(
  req: Request,
  chatId: string,
  ctx: RequestContext
): Promise<ApiResponse> {
  const { repos } = ctx;
  try {
    const body = await req.json();
    const { characterId, mode, slot, itemId, slots: bodySlots, wornBundleIds } = equipBodySchema.parse(body);

    // Who changed the clothes, for the notice; read before they are changed.
    const chat = await repos.chats.findById(chatId);

    let updatedSlots: EquippedSlots;

    if (mode === 'remove_from_slot' || mode === 'clear_slot') {
      updatedSlots = await applyDisplacement(repos, chatId, characterId, {
        mode,
        slot: slot as WardrobeItemType,
        itemId: mode === 'remove_from_slot' ? itemId ?? undefined : undefined,
      });
      logger.info('[Chats v1] Wardrobe slot changed', {
        chatId, characterId, mode, slot, itemId: itemId ?? null, context: 'wardrobe',
      });
    } else {
      const pool = await loadWearablePool(repos, characterId, undefined, { chatId, operator: true });
      if (mode === 'set_all') {
        const outcome = await setAll(ctx, chatId, pool, bodySlots!, wornBundleIds ?? []);
        if (outcome instanceof Response) return outcome;
        updatedSlots = outcome;
      } else {
        const putOn: PutOnMode = mode === 'equip' ? 'wear' : mode;
        const resolved = resolveWearable(pool, { itemId }, putOn, slot);
        if (!resolved.ok) {
          logger.info('[Chats v1] Refused to put on a wardrobe item', {
            chatId, characterId, mode, itemId, reason: resolved.reason, context: 'wardrobe',
          });
          return resolved.reason === 'not_found' ? notFound('Wardrobe item') : badRequest(resolved.message);
        }
        const outcome = await wearItem(repos, chatId, pool, resolved.item, putOn, slot, 'ui');
        updatedSlots = outcome.slots;
        logger.info('[Chats v1] Wardrobe item put on', {
          chatId, characterId, mode: putOn, itemId: resolved.item.id,
          slotsAffected: outcome.slotsAffected, effect: outcome.effect, context: 'wardrobe',
        });
      }
    }

    await notifyWardrobeChanged(
      repos,
      {
        userId: ctx.user.id,
        chatId,
        characterId,
        provenance: chat ? operatorWardrobeProvenance(chat) : { source: 'operator' },
      },
      '[Chats v1] outfit-equip',
    );

    return Response.json({ equippedSlots: updatedSlots });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return badRequest(error.issues.map((e: { message: string }) => e.message).join(', '));
    }
    logger.error('[Chats v1] Error equipping wardrobe slot', { chatId }, toError(error));
    return serverError('Failed to equip wardrobe slot');
  }
}

/**
 * GET ?action=wardrobe-history&characterId=… — One character's outfit timeline
 * in this chat, ascending by index. Each entry's slots resolve against the
 * character's pool (operator view, archived included); an id the pool no
 * longer holds renders `{ title: null, missing: true }`.
 */
export async function handleGetWardrobeHistory(
  req: Request,
  chatId: string,
  { repos }: RequestContext,
): Promise<ApiResponse> {
  const characterId = requestUrl(req).searchParams.get('characterId');
  if (!characterId) return badRequest('characterId is required');
  try {
    const chat = await repos.chats.findById(chatId);
    if (!chat) return notFound('Chat');

    const rows = await repos.wardrobeHistory.findEntries(chatId, characterId);
    if (rows.length === 0) {
      return Response.json({ currentIndex: null, entries: [] });
    }

    const pool = await loadWearablePool(repos, characterId, undefined, { chatId, operator: true });
    const names = new Map<string, string | null>();
    const nameOf = async (id: string): Promise<string | null> => {
      if (!names.has(id)) {
        const row = await readOr(null, () => repos.characters.findByIdRaw(id), 'the outfit history goes without the name of who changed it');
        names.set(id, row?.name ?? null);
      }
      return names.get(id) ?? null;
    };
    const selfName = (await nameOf(characterId)) ?? 'the character';

    const entries = [];
    for (const row of rows) {
      const actorName = row.actorCharacterId ? await nameOf(row.actorCharacterId) : null;
      const slots = resolveHistorySlots(pool, row.slots);
      entries.push({
        index: row.entryIndex,
        at: row.createdAt,
        source: row.source,
        actorCharacterId: row.actorCharacterId,
        actorName,
        actorToolName: row.actorToolName,
        changedBy: changedByLabel(row, actorName, selfName),
        isCurrent: row.isCurrent,
        summary: summarizeHistorySlots(slots),
        slots,
      });
    }

    logger.debug('[Chats v1] Read wardrobe history', { chatId, characterId, entries: entries.length, context: 'wardrobe' });
    return Response.json({
      currentIndex: rows.find((row) => row.isCurrent)?.entryIndex ?? null,
      entries,
    });
  } catch (error) {
    logger.error('[Chats v1] Error reading wardrobe history', { chatId, characterId }, toError(error));
    return serverError('Failed to read wardrobe history');
  }
}

/**
 * POST ?action=wardrobe-rollback — Return a character to a recorded outfit, as
 * an operator change. Body `{ characterId, index }`. A refusal (`no_history`,
 * `out_of_range`, `already_current`) answers 400 with its message.
 */
export async function handleWardrobeRollback(
  req: Request,
  chatId: string,
  ctx: RequestContext,
): Promise<ApiResponse> {
  const { repos } = ctx;
  try {
    const { characterId, index } = rollbackBodySchema.parse(await req.json());
    const chat = await repos.chats.findById(chatId);
    if (!chat) return notFound('Chat');

    const pool = await loadWearablePool(repos, characterId, undefined, { chatId, operator: true });
    const outcome = await rollbackWardrobe(
      repos,
      {
        chatId,
        pool,
        index,
        context: { userId: ctx.user.id, chatId, characterId, provenance: operatorWardrobeProvenance(chat) },
        source: 'ui',
      },
      '[Chats v1] wardrobe-rollback',
    );
    if (!outcome.ok) {
      logger.info('[Chats v1] Wardrobe rollback refused', { chatId, characterId, index, reason: outcome.reason, context: 'wardrobe' });
      return badRequest(outcome.message);
    }

    logger.info('[Chats v1] Wardrobe rolled back', {
      chatId, characterId, previousIndex: outcome.previousIndex, restoredIndex: outcome.restoredIndex,
      skipped: outcome.skipped.length, unverified: outcome.unverified.length, context: 'wardrobe',
    });
    return Response.json({
      equippedSlots: outcome.slots,
      previousIndex: outcome.previousIndex,
      restoredIndex: outcome.restoredIndex,
      skipped: outcome.skipped,
      unverified: outcome.unverified,
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return badRequest(error.issues.map((e: { message: string }) => e.message).join(', '));
    }
    logger.error('[Chats v1] Error rolling back wardrobe', { chatId }, toError(error));
    return serverError('Failed to roll back the outfit');
  }
}
