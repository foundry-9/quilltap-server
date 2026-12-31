/**
 * The item transfer kernel (`createItemTransfer`), through the Atlas's
 * binding over the in-memory store: the destination's name rule is decided
 * inside its write chain, so two concurrent transfers of one name to one tier
 * cannot both land, and the loser's carried pictures are dropped.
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
jest.mock('@/lib/mount-index/ensure-owner-store', () => ({
  ensureOwnerOfficialStore: jest.fn(async () => ({ mountPointId: 'mp-project' })),
}))
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }))
jest.mock('@/lib/atlas/item-images', () => {
  class ForeignAtlasImageError extends Error {}
  return {
    ForeignAtlasImageError,
    assertAtlasImageChoice: jest.fn(async () => undefined),
    cleanupAtlasEntryImages: jest.fn(async () => undefined),
    carryAtlasEntryImages: jest.fn(async () => ({ fileIdMap: new Map(), pendingMove: { repoints: [] } })),
    commitMovedAtlasEntryImages: jest.fn(async () => undefined),
    discardMovedAtlasEntryImages: jest.fn(async () => undefined),
  }
})

import { addCharacter, getFakeRepos, resetStore } from '@/__tests__/helpers/inventory-fake-store'
import { carryAtlasEntryImages, cleanupAtlasEntryImages } from '@/lib/atlas/item-images'
import { AtlasNameTakenError } from '@/lib/atlas/errors'
import { createAtlasEntry } from '@/lib/atlas/item-mutations'
import { resolveAtlasLocation, type AtlasLocation } from '@/lib/atlas/location'
import { transferAtlasEntry } from '@/lib/atlas/transfers'
import type { RepositoryContainer } from '@/lib/repositories/factory'

const carry = carryAtlasEntryImages as jest.MockedFunction<typeof carryAtlasEntryImages>
const cleanup = cleanupAtlasEntryImages as jest.MockedFunction<typeof cleanupAtlasEntryImages>

async function locate(scope: 'project' | 'character' | 'general', id: string | null): Promise<AtlasLocation> {
  const location = await resolveAtlasLocation(scope, id, getFakeRepos() as unknown as RepositoryContainer, { ensure: true })
  if (!location) throw new Error(`no ${scope} location`)
  return location
}

beforeEach(() => {
  resetStore()
  jest.clearAllMocks()
  addCharacter('c-a', 'Agatha')
})

it('two concurrent copies of one name to one tier: one lands, the other is NAME_TAKEN', async () => {
  const project = await locate('project', 'project-1')
  const vault = await locate('character', 'c-a')
  const general = await locate('general', null)
  const fromProject = await createAtlasEntry(project, { name: 'Convertible' } as never)
  const fromVault = await createAtlasEntry(vault, { name: 'convertible' } as never)

  // Neither carry returns until both transfers have reached it — that is,
  // until both have passed the early check against an empty destination.
  let arrived = 0
  let releaseAll: () => void = () => {}
  const bothArrived = new Promise<void>((resolve) => { releaseAll = resolve })
  carry.mockImplementation(async () => {
    arrived++
    if (arrived === 2) releaseAll()
    await bothArrived
    return { fileIdMap: new Map([['pic-old', 'pic-new']]), pendingMove: { repoints: [] } }
  })

  const repos = getFakeRepos() as unknown as RepositoryContainer
  const results = await Promise.allSettled([
    transferAtlasEntry(repos, { action: 'copy', source: project, destination: general, record: fromProject, userId: 'user-1' }),
    transferAtlasEntry(repos, { action: 'copy', source: vault, destination: general, record: fromVault, userId: 'user-1' }),
  ])

  expect(arrived).toBe(2)
  const landed = results.filter((r) => r.status === 'fulfilled')
  const refused = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
  expect(landed).toHaveLength(1)
  expect(refused).toHaveLength(1)
  expect(refused[0].reason).toBeInstanceOf(AtlasNameTakenError)
  expect((refused[0].reason as AtlasNameTakenError).code).toBe('NAME_TAKEN')

  expect(await general.readEntries(true)).toHaveLength(1)
  // The loser's carried pictures went with it.
  expect(cleanup).toHaveBeenCalledTimes(1)
})

it('a clash already at the destination refuses before any picture is carried', async () => {
  const project = await locate('project', 'project-1')
  const general = await locate('general', null)
  await createAtlasEntry(general, { name: 'Convertible' } as never)
  const record = await createAtlasEntry(project, { name: 'CONVERTIBLE' } as never)

  await expect(
    transferAtlasEntry(getFakeRepos() as unknown as RepositoryContainer, { action: 'move', source: project, destination: general, record, userId: 'user-1' }),
  ).rejects.toBeInstanceOf(AtlasNameTakenError)
  expect(carry).not.toHaveBeenCalled()
  expect(await project.findEntry(record.id)).not.toBeNull()
})
