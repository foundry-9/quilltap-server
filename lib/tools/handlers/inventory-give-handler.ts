/**
 * Give Inventory Object Tool Handler
 *
 * Own, non-archived, non-kit objects only; the receiver a live, non-archived
 * participant of this chat other than the giver. The handler resolves the
 * model's words — the object by id, title or name, the receiver by name or
 * id — and says no in the model's terms; the give itself (the move, the
 * giver's carried sets, Pascal's line) is `giveInventoryItem`
 * (`lib/inventory/give.ts`), which the operator's hand-over shares.
 */

import { getRepositories } from '@/lib/repositories/factory';
import { loadEquipChat } from '@/lib/inventory/equip';
import { giveInventoryItem, resolveGiveReceiver } from '@/lib/inventory/give';
import { inventoryDisplayName, inventoryLabel } from '@/lib/inventory/resolve';
import type { InventoryGiveToolOutput } from '../inventory-give-tool';
import { validateInventoryGiveInput } from '../inventory-give-tool';
import {
  characterChangeContext,
  errorMessageOf,
  inventoryNotFoundMessage,
  loadToolInventory,
  logInventoryTool,
  resolveToolRef,
  sharedInventoryItemReadOnlyMessage,
  summarize,
  type InventoryToolContext,
} from './inventory-handler-shared';

export async function executeInventoryGiveTool(
  input: unknown,
  context: InventoryToolContext,
): Promise<InventoryGiveToolOutput> {
  const parsed = validateInventoryGiveInput(input);
  if (!parsed) {
    logInventoryTool('inventory_give', context, { outcome: 'invalid input' }, 'info');
    return { success: false, error: 'Invalid input: ref (the object) and to (the receiver) are required.' };
  }
  const repos = getRepositories();
  let resolved: string[] = [];
  const refuse = (error: string): InventoryGiveToolOutput => {
    logInventoryTool('inventory_give', context, { refs: [parsed.ref], resolved, to: parsed.to, outcome: 'refused', error }, 'info');
    return { success: false, error };
  };
  try {
    const [ctx, chat] = await Promise.all([loadToolInventory(repos, context), loadEquipChat(repos, context.chatId)]);
    if (!chat) return refuse('This chat could not be found.');
    const matches = resolveToolRef(ctx, parsed.ref);
    if (matches.length === 0) return refuse(inventoryNotFoundMessage(parsed.ref));
    resolved = [matches[0].item.id];
    const match = matches.find((m) => m.own);
    if (!match) return refuse(sharedInventoryItemReadOnlyMessage(matches[0].item, 'given'));
    const { item } = match;
    resolved = [item.id];
    if (item.kind === 'kit') return refuse(`"${inventoryLabel(item)}" is a kit; give its objects one by one.`);

    const receiver = await resolveGiveReceiver(repos, chat, context.characterId, parsed.to);
    const moved = await giveInventoryItem(repos, {
      chatId: context.chatId,
      giverId: context.characterId,
      itemId: item.id,
      receiver,
      userId: context.userId,
      change: characterChangeContext(context),
    });
    logInventoryTool('inventory_give', context, { refs: [parsed.ref], resolved, to: receiver.id, outcome: 'given' });
    return {
      success: true,
      // The receiver's now: carried by no one until they equip it.
      item: summarize(moved, true, false),
      recipient: receiver,
    };
  } catch (error) {
    return refuse(errorMessageOf(error, 'Failed to give the object'));
  }
}

export function formatInventoryGiveResults(output: InventoryGiveToolOutput): string {
  if (!output.success || !output.item || !output.recipient) return `Inventory Error: ${output.error || 'Unknown error'}`;
  const label = inventoryDisplayName({ name: output.item.name, title: output.item.title });
  return `Handed ${label} [${output.item.id}] to ${output.recipient.name}. It is in their vault now; they may equip it.`;
}
