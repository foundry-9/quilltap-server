/**
 * `giveInventoryItem` — the one hand-over, as the operator makes it from the
 * Inventory dialog (`?action=inventory-give`): by ids, announced by Pascal in
 * the chat, and refused in words when the object is not the giver's own, is
 * a kit, or the receiver will not do. (The `inventory_give` tool's use of the
 * same core is covered with the other `inventory_*` handlers.)
 */

jest.mock('@/lib/mount-index/store-write-guard', () => jest.requireActual('@/__tests__/helpers/stores-switched-on').storesSwitchedOn())
jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() }
  mock.child.mockReturnValue(mock)
  return { logger: mock }
})
jest.mock('@/lib/repositories/factory', () => require('@/__tests__/helpers/inventory-fake-store').factoryModule())
jest.mock('@/lib/mount-index/database-store', () => require('@/__tests__/helpers/inventory-fake-store').databaseStoreModule())
jest.mock('@/lib/mount-index/folder-paths', () => require('@/__tests__/helpers/inventory-fake-store').folderPathsModule())
jest.mock('@/lib/instance-settings', () => require('@/__tests__/helpers/inventory-fake-store').instanceSettingsModule())
jest.mock('@/lib/mount-index/tiered-mount-pool', () => require('@/__tests__/helpers/inventory-fake-store').tieredPoolModule())
jest.mock('@/lib/pascal/tool-gate-keys', () => require('@/__tests__/helpers/inventory-fake-store').toolGateKeysModule())
jest.mock('@/lib/mount-index/ensure-owner-store', () => ({ ensureOwnerOfficialStore: jest.fn() }))
jest.mock('@/lib/inventory/item-images', () => ({
  cleanupInventoryItemImages: jest.fn(async () => undefined),
  carryInventoryItemImages: jest.fn(async () => ({ fileIdMap: new Map(), pendingMove: [] })),
  commitMovedInventoryImages: jest.fn(async () => undefined),
  discardMovedInventoryImages: jest.fn(async () => undefined),
}))
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }))
jest.mock('@/lib/services/pascal/writer', () => ({ postPascalInventoryChange: jest.fn(async () => ({ id: 'm' })) }))
jest.mock('@/lib/wardrobe/outfit-change-effects', () => ({ refreshAvatarForAppearance: jest.fn(async () => undefined) }))

import { postPascalInventoryChange } from '@/lib/services/pascal/writer'
import { addCharacter, getFakeRepos, objectsIn, resetStore, state } from '@/__tests__/helpers/inventory-fake-store'
import { equipItems } from '@/lib/inventory/equip'
import { inventoryChangeContext } from '@/lib/inventory/equip-effects'
import { giveInventoryItem, InventoryGiveRefusal, resolveGiveReceiver } from '@/lib/inventory/give'
import { resolveInventoryLocation, type InventoryLocation } from '@/lib/inventory/location'
import { createInventoryItem } from '@/lib/inventory/item-mutations'
import type { InventoryCreateBody } from '@/lib/schemas/inventory.types'

const repos = () => getFakeRepos() as never
const body = (fields: Partial<InventoryCreateBody>): InventoryCreateBody =>
  ({ kind: 'item', equippedByDefault: false, maxEquipped: 1, canCopy: false, isArchetype: false, parentId: null, itemIds: [], metadata: {}, ...fields }) as InventoryCreateBody
const OPERATOR = inventoryChangeContext('user-1', 'operator')
const posted = () => (postPascalInventoryChange as jest.Mock).mock.calls.map(([arg]) => arg.content)
const chat = () => state.chats.get('chat-1') as never
const carried = (characterId: string) =>
  ((state.chats.get('chat-1')?.equippedInventory ?? {}) as Record<string, string[]>)[characterId] ?? []

async function loc(scope: 'project' | 'character', id: string): Promise<InventoryLocation> {
  return (await resolveInventoryLocation(scope, id, repos())) as InventoryLocation
}

const give = (itemId: string, receiver: { id: string; name: string }) =>
  giveInventoryItem(repos(), { chatId: 'chat-1', giverId: 'c-viv', itemId, receiver, userId: 'user-1', change: OPERATOR })

beforeEach(() => {
  resetStore()
  jest.clearAllMocks()
  addCharacter('c-viv', 'Vivienne')
  addCharacter('c-marcus', 'Marcus')
  addCharacter('c-old', 'Oldwyn', { archived: true })
  state.chats.set('chat-1', {
    id: 'chat-1',
    projectId: 'project-1',
    participants: ['c-viv', 'c-marcus', 'c-old'].map((characterId) => ({ id: `p-${characterId}`, characterId, type: 'CHARACTER', status: 'active' })),
  })
})

describe('the operator\'s hand-over', () => {
  it('moves the object with its id, stops the giver carrying it, and Pascal says so at once', async () => {
    const lantern = await createInventoryItem(repos(), await loc('character', 'c-viv'), body({ name: 'lantern' }))
    await equipItems(repos(), chat(), 'c-viv', [lantern.id], inventoryChangeContext('user-1', 'operator', { announce: false }))
    expect(carried('c-viv')).toEqual([lantern.id])

    const receiver = await resolveGiveReceiver(repos(), chat(), 'c-viv', 'c-marcus')
    const moved = await give(lantern.id, receiver)

    expect(moved.id).toBe(lantern.id)
    expect(objectsIn('mp-c-viv')).toHaveLength(0)
    expect(objectsIn('mp-c-marcus').map((o) => o.id)).toEqual([lantern.id])
    expect(carried('c-viv')).toEqual([])
    // The receiver decides for themselves whether to take it up.
    expect(carried('c-marcus')).toEqual([])
    expect(posted()).toEqual(['*Vivienne hands the lantern to Marcus.*'])
  })

  it('refuses an object that is not the giver\'s own, leaving everything as it was', async () => {
    const brazier = await createInventoryItem(repos(), await loc('project', 'project-1'), body({ name: 'brazier' }))
    await expect(give(brazier.id, { id: 'c-marcus', name: 'Marcus' })).rejects.toBeInstanceOf(InventoryGiveRefusal)
    expect(objectsIn('mp-c-marcus')).toHaveLength(0)
    expect(posted()).toEqual([])
  })

  it('refuses a kit', async () => {
    const viv = await loc('character', 'c-viv')
    const compass = await createInventoryItem(repos(), viv, body({ name: 'compass' }))
    const kit = await createInventoryItem(repos(), viv, body({ kind: 'kit', name: 'field kit', itemIds: [compass.id] }))
    await expect(give(kit.id, { id: 'c-marcus', name: 'Marcus' })).rejects.toThrow(/is a kit/)
    expect(objectsIn('mp-c-viv')).toHaveLength(2)
  })
})

describe('resolveGiveReceiver', () => {
  it('finds a seated character by id or by name', async () => {
    expect(await resolveGiveReceiver(repos(), chat(), 'c-viv', 'C-MARCUS')).toEqual({ id: 'c-marcus', name: 'Marcus' })
    expect(await resolveGiveReceiver(repos(), chat(), 'c-viv', 'marcus')).toEqual({ id: 'c-marcus', name: 'Marcus' })
  })

  it('refuses the giver, an archived character and a stranger, each with its code', async () => {
    await expect(resolveGiveReceiver(repos(), chat(), 'c-viv', 'c-viv')).rejects.toThrow(/yourself/)
    await expect(resolveGiveReceiver(repos(), chat(), 'c-viv', 'Oldwyn')).rejects.toThrow(/archived/)
    const stranger = await resolveGiveReceiver(repos(), chat(), 'c-viv', 'Nobody').catch((e) => e)
    expect(stranger).toBeInstanceOf(InventoryGiveRefusal)
    expect(stranger).toMatchObject({ code: 'NOT_GIVABLE', status: 409 })
  })

  /** Seat these characters, in this order, in the chat the giver (Vivienne) is in. */
  const seat = (...characterIds: string[]) => {
    state.chats.get('chat-1')!.participants = characterIds.map((characterId, displayOrder) => (
      { id: `p-${characterId}`, characterId, type: 'CHARACTER', status: 'active', displayOrder }))
  }

  it('refuses a name that two others share, and gives to neither', async () => {
    addCharacter('c-marcus-2', 'marcus ')
    seat('c-viv', 'c-marcus', 'c-marcus-2')
    const refused = await resolveGiveReceiver(repos(), chat(), 'c-viv', 'Marcus').catch((e) => e)
    expect(refused).toBeInstanceOf(InventoryGiveRefusal)
    expect(refused).toMatchObject({ code: 'NOT_GIVABLE', status: 409, message: expect.stringMatching(/More than one character/) })
    // Who they are is not for the giver to learn from a refusal.
    expect(JSON.stringify({ message: refused.message, details: refused.details })).not.toMatch(/c-marcus/)
    // An id still says which.
    expect(await resolveGiveReceiver(repos(), chat(), 'c-viv', 'c-marcus-2')).toEqual({ id: 'c-marcus-2', name: 'marcus ' })
  })

  it('takes a giver who shares the name to mean the other one, wherever they sit', async () => {
    addCharacter('c-viv-2', 'Vivienne')
    for (const order of [['c-viv', 'c-viv-2'], ['c-viv-2', 'c-viv']]) {
      seat(...order)
      expect(await resolveGiveReceiver(repos(), chat(), 'c-viv', 'vivienne')).toEqual({ id: 'c-viv-2', name: 'Vivienne' })
    }
  })

  it('takes the one who can receive when the other of the name is archived', async () => {
    addCharacter('c-old-2', 'Oldwyn')
    seat('c-viv', 'c-old', 'c-old-2')
    expect(await resolveGiveReceiver(repos(), chat(), 'c-viv', 'Oldwyn')).toEqual({ id: 'c-old-2', name: 'Oldwyn' })
  })
})
