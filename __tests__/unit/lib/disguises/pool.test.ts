/**
 * @jest-environment node
 *
 * The disguise pool (disguises spec, `pool.ts`): the wearer's own vault, their
 * groups' stores, the project's stores, then General; archived dropped; NOT
 * shadowed — same-named disguises on different shelves are all listed, each
 * with its shelf, store and file.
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
jest.mock('@/lib/mount-index/tiered-mount-pool', () => {
  const fake = require('@/__tests__/helpers/inventory-fake-store')
  return {
    ...fake.tieredPoolModule(),
    // The forward walk, as the fake store knows the tiers.
    resolveTieredMountPool: jest.fn(async (ctx: { characterId: string; projectId?: string | null }, opts: unknown) => {
      fake.state.lastPoolOptions = opts
      return {
        characterMountPointId: fake.state.characters.get(ctx.characterId)?.characterDocumentMountPointId ?? null,
        participantMountPointIds: [],
        groupMountPointIds: (fake.state.groupMounts.get(ctx.characterId) ?? []).flatMap((g: { mountPointIds: string[] }) => g.mountPointIds),
        projectMountPointIds: ctx.projectId ? fake.state.projectMounts.get(ctx.projectId) ?? [] : [],
        globalMountPointId: fake.GENERAL_MP,
      }
    }),
  }
})
jest.mock('@/lib/mount-index/ensure-owner-store', () => ({ ensureOwnerOfficialStore: jest.fn() }))
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }))

import { addCharacter, getFakeRepos, GENERAL_MP, PROJECT_MP, resetStore, state } from '@/__tests__/helpers/inventory-fake-store'
import { publishRealtime } from '@/lib/realtime/bus'
import { resolveDisguiseLocation, type DisguiseLocation } from '@/lib/disguises/location'
import { createDisguise, updateDisguise } from '@/lib/disguises/item-mutations'
import { loadDisguisePool } from '@/lib/disguises/pool'

const repos = () => getFakeRepos() as never
const at = async (scope: 'character' | 'group' | 'project' | 'general', id: string | null) =>
  (await resolveDisguiseLocation(scope, id, repos(), 'user-1', { ensure: false })) as DisguiseLocation
const make = (loc: DisguiseLocation, name: string, identity: string) =>
  createDisguise(loc, { name, aliases: [], outfit: [], metadata: {}, identity } as never)

beforeEach(() => {
  resetStore()
  addCharacter('c-a', 'Agatha')
  addCharacter('c-b', 'Bertie')
  state.groups = [{ id: 'g-1', name: 'Crew', officialMountPointId: 'mp-crew' }]
  state.groupMounts.set('c-a', [{ group: { id: 'g-1', name: 'Crew' }, mountPointIds: ['mp-crew'] }])
})

it('walks own vault, groups, project, General in that order, and asks the walk for an open roster and enabled stores', async () => {
  await make(await at('general', null), 'The Stranger', 'general')
  await make(await at('project', 'project-1'), 'Mrs Smith', 'project')
  await make(await at('group', 'g-1'), 'The Courier', 'group')
  await make(await at('character', 'c-a'), 'Count Orlov', 'own')

  const pool = await loadDisguisePool('c-a', { projectId: 'project-1', repos: repos() })
  expect(pool.disguises.map((d) => [d.identity, d.origin.scope])).toEqual([
    ['own', 'character'],
    ['group', 'group'],
    ['project', 'project'],
    ['general', 'general'],
  ])
  expect(pool.disguises[0]).toMatchObject({ mountPointId: 'mp-c-a', path: 'Disguises/Count Orlov.md', origin: { name: 'Agatha' } })
  expect(pool.disguises[1].origin).toMatchObject({ scope: 'group', id: 'g-1', name: 'Crew' })
  expect(pool.disguises[2]).toMatchObject({ mountPointId: PROJECT_MP, origin: { scope: 'project', name: 'The Quest' } })
  expect(pool.disguises[3].mountPointId).toBe(GENERAL_MP)
  expect((state as unknown as { lastPoolOptions: unknown }).lastPoolOptions).toEqual({ roster: 'open', enabled: 'require' })
})

it('does not shadow: the same name on three shelves is listed three times', async () => {
  await make(await at('general', null), 'Count Orlov', 'general')
  await make(await at('project', 'project-1'), 'count orlov', 'project')
  await make(await at('character', 'c-a'), 'COUNT ORLOV', 'own')
  const pool = await loadDisguisePool('c-a', { projectId: 'project-1', repos: repos() })
  expect(pool.disguises.map((d) => d.identity)).toEqual(['own', 'project', 'general'])
})

it('drops archived disguises', async () => {
  const own = await at('character', 'c-a')
  const d = await make(own, 'Count Orlov', 'own')
  await updateDisguise(own, d, { archived: true })
  await make(await at('general', null), 'The Stranger', 'general')
  const pool = await loadDisguisePool('c-a', { repos: repos() })
  expect(pool.disguises.map((x) => x.identity)).toEqual(['general'])
})

it('gives one character nothing of another character\'s vault, and no project without one', async () => {
  await make(await at('character', 'c-a'), 'Count Orlov', 'agatha')
  await make(await at('project', 'project-1'), 'Mrs Smith', 'project')
  const pool = await loadDisguisePool('c-b', { repos: repos() })
  expect(pool.disguises).toEqual([])
})

it('is a read: it publishes nothing', async () => {
  await make(await at('general', null), 'The Stranger', 'general')
  jest.clearAllMocks()
  await loadDisguisePool('c-a', { repos: repos() })
  expect(publishRealtime).not.toHaveBeenCalled()
})
