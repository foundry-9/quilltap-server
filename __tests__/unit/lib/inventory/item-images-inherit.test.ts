/**
 * Deleting an instance's last own picture (#936): the Inventory's binding of
 * `createItemImages` drops the stored `imageFileId` key, so the instance shows
 * its archetype's picture again. The stored file is the real write path's, over
 * the in-memory store; only the picture links are stubbed.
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
jest.mock('@/lib/wardrobe/item-images', () => ({
  ...jest.requireActual('@/lib/wardrobe/item-images'),
  listWardrobeItemImages: jest.fn(async () => [{ linkId: '22222222-2222-4222-8222-222222222222', link: {}, meta: {} }]),
  removeImageFile: jest.fn(async () => undefined),
}))

import { addCharacter, getFakeRepos, objectsIn, resetStore } from '@/__tests__/helpers/inventory-fake-store'
import { deleteInventoryItemImage, inventoryItemImages } from '@/lib/inventory/item-images'
import { createInventoryItem, instantiate, updateInventoryItem } from '@/lib/inventory/item-mutations'
import { resolveInventoryLocation, type InventoryLocation } from '@/lib/inventory/location'
import { loadInventoryPool } from '@/lib/inventory/pool'
import type { InventoryCreateBody } from '@/lib/schemas/inventory.types'

const ARCHETYPE_PICTURE = '11111111-1111-4111-8111-111111111111'
const OWN_PICTURE = '22222222-2222-4222-8222-222222222222'

it("an instance whose last own picture is deleted shows its archetype's again", async () => {
  resetStore()
  addCharacter('c-vivienne', 'Vivienne')
  const repos = getFakeRepos() as never
  const project = (await resolveInventoryLocation('project', 'project-1', repos)) as InventoryLocation
  const viv = (await resolveInventoryLocation('character', 'c-vivienne', repos)) as InventoryLocation
  const pool = () => loadInventoryPool(repos, { characterId: 'c-vivienne', projectId: 'project-1' })

  const archetype = await createInventoryItem(repos, project, {
    kind: 'item', name: 'brass lantern', isArchetype: true, equippedByDefault: false, maxEquipped: 1,
    canCopy: false, parentId: null, itemIds: [], metadata: {},
  } as unknown as InventoryCreateBody)
  await updateInventoryItem(repos, project, archetype, { imageFileId: ARCHETYPE_PICTURE })
  const { record } = await instantiate(repos, viv, archetype.id, { pool: await pool() })
  await updateInventoryItem(repos, viv, record, { imageFileId: OWN_PICTURE })
  expect((await pool()).resolveId(record.id)?.imageFileId).toBe(OWN_PICTURE)

  const home = await inventoryItemImages.resolveHome(repos, 'character', 'c-vivienne', record.id)
  expect(await deleteInventoryItemImage(repos, home!, OWN_PICTURE)).toBeNull()

  expect(objectsIn('mp-c-vivienne')[0]).not.toHaveProperty('imageFileId')
  expect((await pool()).resolveId(record.id)?.imageFileId).toBe(ARCHETYPE_PICTURE)
})
