/**
 * *Reset to defaults* on a database that stops answering at the write of the
 * set (refactor 5.1, S1.P23). A real instance: outside the strict scope
 * `setEquippedInventory` answers false for such a write and does not throw.
 */

import '../../../helpers/real-instance-mocks';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { resetInventoryToDefaults } from '@/lib/inventory/apply-defaults';
import { equipItems, loadEquipChat, type EquipChat } from '@/lib/inventory/equip';
import { createInventoryItem } from '@/lib/inventory/item-mutations';
import { resolveInventoryLocation, type InventoryLocation } from '@/lib/inventory/location';
import type { InventoryCreateBody } from '@/lib/schemas/inventory.types';
import { getRepositories } from '@/lib/repositories/factory';

jest.setTimeout(60_000);

const AT = '2026-01-05T10:00:00.000Z';
const body = (name: string, equippedByDefault: boolean) => ({
  kind: 'item', name, equippedByDefault, showInAvatar: false, maxEquipped: 1, canCopy: false, isArchetype: false, parentId: null, itemIds: [], metadata: {},
}) as InventoryCreateBody;
let instance: RealInstance;
const repos = () => getRepositories();

beforeAll(async () => { instance = await startRealInstance('inventory-reset', { template: true }); }, 240_000);
afterEach(() => jest.restoreAllMocks());
afterAll(async () => { await instance?.stop(); });

it('fails, and what was carried stays, when the defaults cannot be written; a second try gives them', async () => {
  const viv = await repos().characters.create({ name: 'Vivienne', controlledBy: 'llm' } as never);
  const vault = (await resolveInventoryLocation('character', viv.id, repos(), { ensure: true })) as InventoryLocation;
  const ring = await createInventoryItem(repos(), vault, body('signet ring', true));
  const lantern = await createInventoryItem(repos(), vault, body('lantern', false));
  const { id } = await repos().chats.create({
    title: 'Kettle', contextSummary: null, tags: [],
    participants: [{
      id: crypto.randomUUID(), type: 'CHARACTER', characterId: viv.id, controlledBy: 'llm', displayOrder: 0,
      isActive: true, status: 'active', createdAt: AT, updatedAt: AT,
    }],
  } as never);
  const chat = (await loadEquipChat(repos(), id)) as EquipChat;
  await equipItems(repos(), chat, viv.id, [lantern.id], { userId: 'operator', provenance: 'operator', announce: false });
  const carried = async () => (await repos().chats.getEquippedInventory(id))[viv.id];
  expect(await carried()).toEqual([lantern.id]);

  // The table is gone from under the write of the defaults, and is back for whatever follows it.
  const { chats } = repos();
  const write = chats.setEquippedInventory.bind(chats);
  jest.spyOn(chats, 'setEquippedInventory').mockImplementation(async (chatId, characterId, ids) => {
    if (!ids?.includes(ring.id)) return write(chatId, characterId, ids);
    const mend = instance.breakTable('chats');
    try {
      return await write(chatId, characterId, ids);
    } finally {
      mend();
    }
  });
  await expect(resetInventoryToDefaults(repos(), chat, viv.id, 'operator')).rejects.toThrow();
  expect(await carried()).toEqual([lantern.id]);

  jest.restoreAllMocks();
  expect(await resetInventoryToDefaults(repos(), chat, viv.id, 'operator')).toEqual([ring.id]);
  expect(await carried()).toEqual([ring.id]);
});
