/**
 * Giving an object — one of a character's OWN objects handed to another
 * character seated in the same chat. The one place a give happens: the
 * `inventory_give` tool (a character's own gesture) and the chat's
 * `?action=inventory-give` (the operator's, from the Inventory dialog) are
 * both callers of {@link giveInventoryItem}. In order:
 *
 *   1. the file moves through `transferInventoryItem` (id and folder kept) —
 *      a refusal here (a kit stranded, a collision) leaves everything as it
 *      was, the giver still carrying it;
 *   2. `dropCarriedEverywhere` drops the id from the giver's entry in every
 *      chat, each under its chat's carried-set lock (a later give-back must
 *      not reappear as carried). By id, so the move cannot hide it;
 *   3. Pascal posts one line of its own through `notifyInventoryChanged`.
 *
 * The receiver's carried sets are untouched; they equip it themselves.
 *
 * All of it is one change (`asOneChange`): the writes of a give made in a background
 * job wait for the job's end, and with either vault switched off by then the
 * object stays with the giver, and no line says otherwise.
 *
 * Server-only.
 *
 * @module lib/inventory/give
 */

import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { asOneChange } from '@/lib/process/one-change';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { ResolvedInventoryItem } from '@/lib/schemas/inventory.types';
import { InventoryRefusal } from '@/lib/inventory/errors';
import { dropCarriedEverywhere, type EquipChat, type InventoryChangeContext } from '@/lib/inventory/equip';
import { findReceivingSeat, severalGoByMessage } from '@/lib/characters/outward';
import type { ChatParticipantBase } from '@/lib/schemas/chat.types';
import { notifyInventoryChanged } from '@/lib/inventory/equip-effects';
import { resolveInventoryLocation } from '@/lib/inventory/location';
import { inventoryLabel } from '@/lib/inventory/resolve';
import { transferInventoryItem } from '@/lib/inventory/transfers';

/** A give that cannot happen: the wrong receiver, a kit, an object that is not the giver's own. */
export class InventoryGiveRefusal extends InventoryRefusal {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super('NOT_GIVABLE', message, 409, details);
    this.name = 'InventoryGiveRefusal';
  }
}

/** Who receives a give. */
export interface GiveReceiver {
  id: string;
  name: string;
}

/**
 * The receiver among the chat's seated characters, by id or by the name the
 * giver knows them by ({@link findReceivingSeat}): one, other than the giver,
 * and not archived. Throws an {@link InventoryGiveRefusal} saying why not.
 */
export async function resolveGiveReceiver(
  repos: Pick<RepositoryContainer, 'characters'>,
  chat: Pick<EquipChat, 'id' | 'participants'>,
  giverId: string,
  to: string,
): Promise<GiveReceiver> {
  // `loadEquipChat` holds the whole chat row; the equip view types only what it reads.
  const participants = (chat.participants ?? []) as ChatParticipantBase[];
  const receiver = await findReceivingSeat(repos, { id: chat.id, participants }, giverId, to);
  logger.debug('[InventoryGive] Resolved the receiver', { chatId: chat.id, giverId, outcome: receiver.kind, context: 'inventory' });
  if (receiver.kind === 'several') throw new InventoryGiveRefusal(severalGoByMessage(to), { to });
  if (receiver.kind === 'none') throw new InventoryGiveRefusal(`No one named "${to}" is in this chat to receive it.`, { to });
  const { characterId: id, name, archived } = receiver;
  if (id === giverId) throw new InventoryGiveRefusal('You cannot give an object to yourself.', { to: id });
  if (archived) throw new InventoryGiveRefusal(`${name} is archived and cannot receive anything.`, { to: id });
  return { id, name };
}

export interface GiveInventoryItemParams {
  chatId: string;
  /** The character whose own vault the object leaves. */
  giverId: string;
  /** The object, by id — one of the giver's own. */
  itemId: string;
  receiver: GiveReceiver;
  userId: string;
  /** Who is making the gesture (the character's tool call, or the operator). */
  change: InventoryChangeContext;
}

/**
 * Hand one of the giver's own objects to the receiver. Returns the object as
 * it landed in the receiver's vault. Throws an `InventoryRefusal` (the
 * object is not the giver's own, it is a kit, the receiver has no vault, the
 * move would strand a kit); nothing has changed when it does.
 */
export function giveInventoryItem(
  repos: RepositoryContainer,
  params: GiveInventoryItemParams,
): Promise<ResolvedInventoryItem> {
  return asOneChange(() => handOver(repos, params));
}

async function handOver(repos: RepositoryContainer, params: GiveInventoryItemParams): Promise<ResolvedInventoryItem> {
  const { chatId, giverId, itemId, receiver, userId, change } = params;
  const vault = await resolveInventoryLocation('character', giverId, repos);
  const record = vault ? await vault.findItem(itemId) : null;
  if (!vault || !record) {
    throw new InventoryGiveRefusal('Only an object in the giver\'s own vault can be given.', { itemId });
  }
  if (record.kind === 'kit') {
    const label = inventoryLabel({ name: record.name ?? 'This object', title: record.title });
    throw new InventoryGiveRefusal(`"${label}" is a kit; give its objects one by one.`, { itemId });
  }
  const destination = await resolveInventoryLocation('character', receiver.id, repos, { ensure: true });
  if (!destination) {
    throw new InventoryGiveRefusal(`${receiver.name} has no vault to receive it.`, { itemId, to: receiver.id });
  }

  const { item: moved } = await transferInventoryItem(repos, {
    action: 'move',
    source: vault,
    destination,
    record,
    userId,
  });
  // The object has changed hands, so the gesture is finished and told of whatever
  // becomes of this. An id left in the giver's set names nothing in their reach.
  await dropCarriedEverywhere(repos, giverId, itemId, [chatId]).catch((error: unknown) => {
    logger.error('[InventoryGive] The object was given, but could not be dropped from every carried set of its giver', {
      chatId, giverId, itemId, to: receiver.id, error: getErrorMessage(error), context: 'inventory',
    });
  });
  await notifyInventoryChanged(
    repos,
    { id: chatId },
    giverId,
    { equipped: [], unequipped: [], given: { item: moved, toName: receiver.name, toCharacterId: receiver.id } },
    change,
  );
  logger.debug('[InventoryGive] Object handed over', {
    chatId,
    giverId,
    itemId,
    to: receiver.id,
    provenance: change.provenance,
    context: 'inventory',
  });
  return moved;
}
