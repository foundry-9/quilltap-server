/**
 * An object dropped from carried sets inside a background job (an autonomous
 * room's `inventory_give` or `inventory_archive`). There the write is only
 * buffered and answers `undefined`, so what is counted and announced must come
 * from the read before it (L303).
 */

jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }))

import { dropCarriedByEveryone, dropCarriedEverywhere } from '@/lib/inventory/equip'
import { publishRealtime } from '@/lib/realtime/bus'
import { fakeRepositories } from '../../../helpers/fake-repositories'

const announced = () => jest.mocked(publishRealtime).mock.calls.map(([topic, id]) => `${topic} ${id}`)

beforeEach(() => jest.clearAllMocks())

it('dropCarriedEverywhere counts the chats that carried the object, and buffers the drop for the named chat too', async () => {
  const repos = fakeRepositories({ chats: { findChatIdsCarryingInventoryId: async () => ['chat-1', 'chat-2'] } })

  const { result, writes } = await repos.inJobChild(() => dropCarriedEverywhere(repos.container, 'vivienne', 'ring', ['chat-2', 'chat-3']))

  expect(result).toBe(2)
  expect(announced()).toEqual(['chats chat-1', 'chats chat-2'])
  expect(writes).toEqual(['chat-1', 'chat-2', 'chat-3'].map((chatId) => ({
    method: 'chats.removeEquippedInventoryId', args: [chatId, 'vivienne', 'ring'],
  })))
})

it('dropCarriedByEveryone counts every entry that held the object, and announces each chat once', async () => {
  const repos = fakeRepositories({
    chats: {
      findInventoryCarriers: async () => [
        { chatId: 'chat-1', characterId: 'vivienne' },
        { chatId: 'chat-1', characterId: 'marcus' },
        { chatId: 'chat-2', characterId: 'vivienne' },
      ],
    },
  })

  const { result, writes } = await repos.inJobChild(() => dropCarriedByEveryone(repos.container, 'ring'))

  expect(result).toBe(3)
  expect(announced()).toEqual(['chats chat-1', 'chats chat-2'])
  expect(writes).toHaveLength(3)
})

it('nothing carried: nothing counted, announced or written', async () => {
  const repos = fakeRepositories({
    chats: { findChatIdsCarryingInventoryId: async () => [], findInventoryCarriers: async () => [] },
  })
  const { result, writes } = await repos.inJobChild(async () => [
    await dropCarriedEverywhere(repos.container, 'vivienne', 'ring'),
    await dropCarriedByEveryone(repos.container, 'ring'),
  ])
  expect(result).toEqual([0, 0])
  expect(announced()).toEqual([])
  expect(writes).toEqual([])
})
