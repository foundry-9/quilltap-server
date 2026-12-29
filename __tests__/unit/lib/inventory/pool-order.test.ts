/**
 * The Inventory pool's within-tier order (Refactor 4.12, tier walk §5.1):
 * inside a tier the earlier mount wins — membership order for groups, the
 * official store first for the project. Before 4.12 the last mount won.
 */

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
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }))

import { addCharacter, getFakeRepos, objectsIn, putDoc, resetStore, state } from '@/__tests__/helpers/inventory-fake-store'
import { resolveInventoryLocation, type InventoryLocation } from '@/lib/inventory/location'
import { createInventoryItem } from '@/lib/inventory/item-mutations'
import { heldForUnreadTiers } from '@/lib/inventory/equipped-set'
import { loadInventoryPool, loadPoolForLocation } from '@/lib/inventory/pool'
import { rawQuery } from '@/lib/database/manager'
import { getGeneralMountPointId } from '@/lib/instance-settings'
import type { InventoryCreateBody } from '@/lib/schemas/inventory.types'
import { sqliteError } from '@/__tests__/helpers/sqlite-fault'

const repos = () => getFakeRepos() as never
const body = (fields: Partial<InventoryCreateBody>): InventoryCreateBody =>
  ({ kind: 'item', equippedByDefault: false, maxEquipped: 1, canCopy: false, isArchetype: false, parentId: null, itemIds: [], metadata: {}, ...fields }) as InventoryCreateBody

/** Write one object into `fromMp`, then the same object (same id) under another name into `toMp`. */
async function twin(from: InventoryLocation, toMp: string, names: [string, string]): Promise<string> {
  const record = await createInventoryItem(repos(), from, body({ name: names[0] }))
  const [doc] = objectsIn(from.mountPointId).filter((o) => o.id === record.id)
  const { __path, ...content } = doc
  putDoc(toMp, __path.replace(names[0], names[1]), { ...content, name: names[1] })
  return record.id
}

beforeEach(() => {
  resetStore()
  jest.clearAllMocks()
  addCharacter('c-viv', 'Vivienne')
})

it('the first group in membership order wins a same-id collision (was: the last)', async () => {
  state.groups = [
    { id: 'g-first', name: 'First', officialMountPointId: 'mp-first' },
    { id: 'g-second', name: 'Second', officialMountPointId: 'mp-second' },
  ]
  state.groupMounts.set('c-viv', [
    { group: { id: 'g-first', name: 'First' }, mountPointIds: ['mp-first'] },
    { group: { id: 'g-second', name: 'Second' }, mountPointIds: ['mp-second'] },
  ])
  const first = (await resolveInventoryLocation('group', 'g-first', repos())) as InventoryLocation
  const id = await twin(first, 'mp-second', ['compass', 'sextant'])

  const pool = await loadInventoryPool(repos(), { characterId: 'c-viv' })

  expect(pool.get(id)?.name).toBe('compass')
  expect(pool.get(id)?.origin).toEqual({ scope: 'group', id: 'g-first', name: 'First' })
})

it("the project's official store wins over a linked store (was: the last linked)", async () => {
  state.projectMounts.set('project-1', ['mp-project', 'mp-linked'])
  const project = (await resolveInventoryLocation('project', 'project-1', repos())) as InventoryLocation
  const id = await twin(project, 'mp-linked', ['lantern', 'candle'])

  const pool = await loadInventoryPool(repos(), { characterId: 'c-viv', projectId: 'project-1' })

  expect(pool.get(id)?.name).toBe('lantern')
})

it('lists consulted stores in tier order, not read-settlement order (#155)', async () => {
  state.groups = [
    { id: 'g-dangling', name: 'Dangling', officialMountPointId: 'mp-dangling' },
    { id: 'g-covenant', name: 'Covenant', officialMountPointId: 'mp-covenant' },
  ]
  state.groupMounts.set('c-viv', [
    { group: { id: 'g-covenant', name: 'Covenant' }, mountPointIds: ['mp-covenant'] },
    { group: { id: 'g-dangling', name: 'Dangling' }, mountPointIds: ['mp-dangling'] },
  ])

  const pool = await loadInventoryPool(repos(), { characterId: 'c-viv', projectId: 'project-1' })

  // Own, then the group tier (strongest first, as the kernel reads every tier), then project, then General.
  expect(pool.consultedMounts).toEqual(['mp-c-viv', 'mp-covenant', 'mp-dangling', 'mp-project', 'mp-general'])
})

// Where General is, is a setting. One that could not be read used to be "no
// General store", so what a character carried from there was pruned (5.1, S1.P14).
describe('when the setting that names Quilltap General cannot be read', () => {
  /** The real reader, over a query that meets a lock. */
  const realReadFails = () => {
    jest.mocked(rawQuery).mockRejectedValueOnce(sqliteError('SQLITE_BUSY') as never)
    jest.mocked(getGeneralMountPointId).mockImplementationOnce(jest.requireActual('@/lib/instance-settings').getGeneralMountPointId)
  }

  it('counts General as unread, and keeps what the character carries from it', async () => {
    const general = (await resolveInventoryLocation('general', null, repos())) as InventoryLocation
    const lamp = await createInventoryItem(repos(), general, body({ name: 'storm lamp' }))
    const vault = (await resolveInventoryLocation('character', 'c-viv', repos())) as InventoryLocation
    const own = await createInventoryItem(repos(), vault, body({ name: 'compass' }))
    realReadFails()

    const pool = await loadInventoryPool(repos(), { characterId: 'c-viv' })

    expect(pool.get(own.id)?.name).toBe('compass')
    expect(pool.unreadMounts).toEqual([expect.objectContaining({ mountPointId: 'Quilltap General' })])
    expect(heldForUnreadTiers({ id: 'chat-1', equippedInventory: { 'c-viv': [lamp.id, own.id] } }, 'c-viv', pool)).toEqual([lamp.id])
  })

  it('counts General as unread for a shared shelf too', async () => {
    const project = (await resolveInventoryLocation('project', 'project-1', repos())) as InventoryLocation
    realReadFails()
    const pool = await loadPoolForLocation(repos(), project)
    expect(pool.unreadMounts).toHaveLength(1)
  })

  it('lets a mistake in our own code through', async () => {
    jest.mocked(getGeneralMountPointId).mockRejectedValueOnce(new TypeError('not a function'))
    await expect(loadInventoryPool(repos(), { characterId: 'c-viv' })).rejects.toThrow('not a function')
  })
})
