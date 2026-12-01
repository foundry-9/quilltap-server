/**
 * Chats API v1 - Inventory Actions
 *
 * GET  /api/v1/chats/[id]?action=inventory                — what every cast member carries, resolved, with each reachable kit's state (and the chat's projectId)
 * POST /api/v1/chats/[id]?action=inventory-equip          — `{ characterId, ids }`: take up objects or kits
 * POST /api/v1/chats/[id]?action=inventory-unequip        — `{ characterId, ids }`: set them down
 * POST /api/v1/chats/[id]?action=inventory-reset-defaults — `{ characterId }`: back to the equipped-by-default set
 * POST /api/v1/chats/[id]?action=inventory-give           — `{ characterId, itemId, toCharacterId }`: hand one of a character's own objects to another seated character
 *
 * The operator is changing what a character carries: every gesture goes
 * through `equipItems` / `unequipItems` (`lib/inventory/equip.ts`), which
 * plan before they write, refuse a cap breach whole and post Pascal's one
 * line. A hand-over is `giveInventoryItem` (`lib/inventory/give.ts`), the
 * same give the `inventory_give` tool makes. Refusals answer through
 * `inventoryErrorResponse`.
 */

import { NextRequest, NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import { notFound, successResponse } from '@/lib/api/responses';
import type { RequestContext } from '@/lib/api/middleware';
import {
  chatInventoryEquipSchema,
  chatInventoryGiveSchema,
  chatInventoryResetSchema,
  type KitState,
  type ResolvedInventoryItem,
} from '@/lib/schemas/inventory.types';
import { equipItems, loadEquipChat, seatedCharacterIds, unequipItems } from '@/lib/inventory/equip';
import { inventoryChangeContext } from '@/lib/inventory/equip-effects';
import { InventoryNotAParticipantError } from '@/lib/inventory/errors';
import { giveInventoryItem, resolveGiveReceiver } from '@/lib/inventory/give';
import { resetInventoryToDefaults } from '@/lib/inventory/apply-defaults';
import { readEquippedSet } from '@/lib/inventory/equipped-set';
import { loadCastInventoryPools } from '@/lib/inventory/pool';
import { kitState } from '@/lib/inventory/resolve';
import { inventoryErrorResponse, withInventoryErrors } from '@/lib/inventory/routes/responses';

const OPERATOR = (userId: string) => inventoryChangeContext(userId, 'operator');

/** GET ?action=inventory */
export async function handleGetInventory(chatId: string, { repos }: RequestContext): Promise<NextResponse> {
  const chat = await loadEquipChat(repos, chatId);
  if (!chat) return notFound('Chat');
  const cast = seatedCharacterIds(chat);
  const pools = await loadCastInventoryPools(repos, chat, cast);
  const inventory: Record<string, { equipped: ResolvedInventoryItem[]; kits: Record<string, KitState> }> = {};
  for (const characterId of cast) {
    const pool = pools.get(characterId);
    if (!pool) continue;
    const equipped = readEquippedSet(chat, characterId, pool);
    const kits: Record<string, KitState> = {};
    for (const item of pool.resolved()) {
      if (item.kind === 'kit') kits[item.id] = kitState(item, equipped, (id) => pool.resolveId(id));
    }
    inventory[characterId] = { equipped, kits };
  }
  logger.debug('[Chats v1] Read the cast inventory', {
    chatId,
    characters: cast.length,
    carried: Object.values(inventory).reduce((n, entry) => n + entry.equipped.length, 0),
    context: 'inventory',
  });
  return successResponse({ inventory, projectId: chat.projectId ?? null });
}

/** POST ?action=inventory-equip / inventory-unequip */
export const handleInventoryEquip = withInventoryErrors(async (
  req: NextRequest,
  chatId: string,
  { repos, user }: RequestContext,
  mode: 'equip' | 'unequip',
): Promise<NextResponse> => {
  const body = chatInventoryEquipSchema.parse(await req.json());
  const chat = await loadEquipChat(repos, chatId);
  if (!chat) return notFound('Chat');
  const result = mode === 'equip'
    ? await equipItems(repos, chat, body.characterId, body.ids, OPERATOR(user.id))
    : await unequipItems(repos, chat, body.characterId, body.ids, OPERATOR(user.id));
  logger.info(`[Chats v1] Inventory ${mode}`, { chatId, characterId: body.characterId, ids: body.ids, context: 'inventory' });
  return successResponse(result);
});

/** POST ?action=inventory-reset-defaults */
export async function handleInventoryResetDefaults(
  req: NextRequest,
  chatId: string,
  { repos, user }: RequestContext,
): Promise<NextResponse> {
  const body = chatInventoryResetSchema.parse(await req.json());
  const chat = await loadEquipChat(repos, chatId);
  if (!chat) return notFound('Chat');
  if (!seatedCharacterIds(chat).includes(body.characterId)) {
    return inventoryErrorResponse(new InventoryNotAParticipantError(body.characterId));
  }
  const equipped = await resetInventoryToDefaults(repos, chat, body.characterId, user.id);
  logger.info('[Chats v1] Inventory reset to defaults', { chatId, characterId: body.characterId, count: equipped.length, context: 'inventory' });
  return successResponse({ equipped });
}

/** POST ?action=inventory-give */
export const handleInventoryGive = withInventoryErrors(async (
  req: NextRequest,
  chatId: string,
  { repos, user }: RequestContext,
): Promise<NextResponse> => {
  const body = chatInventoryGiveSchema.parse(await req.json());
  const chat = await loadEquipChat(repos, chatId);
  if (!chat) return notFound('Chat');
  if (!seatedCharacterIds(chat).includes(body.characterId)) {
    return inventoryErrorResponse(new InventoryNotAParticipantError(body.characterId));
  }
  const receiver = await resolveGiveReceiver(repos, chat, body.characterId, body.toCharacterId);
  const item = await giveInventoryItem(repos, {
    chatId,
    giverId: body.characterId,
    itemId: body.itemId,
    receiver,
    userId: user.id,
    change: OPERATOR(user.id),
  });
  logger.info('[Chats v1] Inventory give', {
    chatId,
    characterId: body.characterId,
    itemId: body.itemId,
    to: receiver.id,
    context: 'inventory',
  });
  return successResponse({ item, recipient: receiver });
});
