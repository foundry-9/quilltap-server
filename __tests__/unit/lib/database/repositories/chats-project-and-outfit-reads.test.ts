/**
 * @jest-environment node
 *
 * Two `ChatsRepository` reads that used to walk every chat in the instance:
 *
 * - `findByProjectId` — a project's chats come from the indexed `projectId`
 *   filter, not `findAll()` then a JS filter at each caller.
 * - `removeEquippedItemFromAllChats` — prefilters on the stored outfit JSON
 *   mentioning the item (`$like`), as its Inventory twin
 *   `findChatIdsCarryingInventoryId` does, and rewrites only the chats whose
 *   slots really hold it.
 */

jest.mock('@/lib/logger', () => {
  const l = { child: jest.fn(), debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  l.child.mockReturnValue(l);
  return { logger: l };
});

import { ChatsRepository } from '@/lib/database/repositories/chats.repository';

const ITEM = '00000000-0000-4000-8000-0000000000aa';
const OTHER_ITEM = '00000000-0000-4000-8000-0000000000bb';

function slots(top: string[]) {
  return { top, bottom: [], footwear: [], accessories: [], outerwear: [] };
}

describe('ChatsRepository.findByProjectId', () => {
  it('filters on projectId in the query', async () => {
    const repo = new ChatsRepository();
    const findAll = jest.spyOn(repo as any, '_findAll');
    const findByFilter = jest.spyOn(repo as any, 'findByFilter').mockResolvedValue([{ id: 'chat-1' }]);

    const chats = await repo.findByProjectId('project-1');

    expect(findByFilter).toHaveBeenCalledWith({ projectId: 'project-1' });
    expect(findAll).not.toHaveBeenCalled();
    expect(chats).toEqual([{ id: 'chat-1' }]);
  });
});

describe('ChatsRepository.removeEquippedItemFromAllChats', () => {
  it('reads only chats whose outfit mentions the item, and rewrites those that hold it', async () => {
    const repo = new ChatsRepository();
    const findAll = jest.spyOn(repo as any, '_findAll');
    const findByFilter = jest.spyOn(repo as any, 'findByFilter').mockResolvedValue([
      { id: 'chat-holds', equippedOutfit: { 'char-1': slots([ITEM, OTHER_ITEM]) } },
      // A `$like` hit is a candidate, not a match: the slot walk decides.
      { id: 'chat-mentions', equippedOutfit: { 'char-1': slots([`${ITEM}-suffix`]) } },
    ]);
    const update = jest.spyOn(repo, 'update').mockResolvedValue(null);

    const modified = await repo.removeEquippedItemFromAllChats(ITEM);

    expect(findByFilter).toHaveBeenCalledWith({ equippedOutfit: { $like: `%${ITEM}%` } });
    expect(findAll).not.toHaveBeenCalled();
    expect(modified).toBe(1);
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith('chat-holds', {
      equippedOutfit: { 'char-1': slots([OTHER_ITEM]) },
    });
  });
});
