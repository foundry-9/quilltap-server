/**
 * Custom-tool run presets — the tier walk.
 *
 * Presets are found where definitions are found: character → group → project
 * → General, nearest first, a nearer preset of a name shadowing a farther one.
 * Every enabled store on the walk is also a save destination, in that order.
 */

import { resolveToolPresetPool } from '@/lib/pascal/tool-preset-pool'

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}))

jest.mock('@/lib/mount-index/tiered-mount-pool', () => ({
  resolveTieredMountPool: jest.fn(),
}))

jest.mock('@/lib/mount-index/database-store', () => ({
  listDatabaseFiles: jest.fn(),
  DatabaseStoreError: class DatabaseStoreError extends Error {},
}))

jest.mock('@/lib/mount-index/read-file', () => ({
  readMountFileBytes: jest.fn(),
}))

import { getRepositories } from '@/lib/repositories/factory'
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures'
import { failedRead } from '../../../helpers/failed-read'
import { resolveTieredMountPool } from '@/lib/mount-index/tiered-mount-pool'
import { listDatabaseFiles } from '@/lib/mount-index/database-store'

const mockGetRepositories = getRepositories as jest.Mock
const mockResolvePool = resolveTieredMountPool as jest.Mock
const mockListDatabaseFiles = listDatabaseFiles as jest.Mock

/** Paths per mount id. A mount id in `frozen` is frozen. */
function primeMounts(files: Record<string, string[]>, frozen: string[] = []) {
  mockGetRepositories.mockReturnValue({
    docMountPoints: {
      findById: jest.fn(async (id: string) =>
        files[id]
          ? { id, name: `store-${id}`, enabled: !frozen.includes(id), mountType: 'database', basePath: '' }
          : null,
      ),
    },
  })
  mockListDatabaseFiles.mockImplementation(async (mountId: string) => {
    if (mountId === 'broken') throw new Error('index unavailable')
    return (files[mountId] ?? []).map((relativePath) => ({ kind: 'file', relativePath }))
  })
}

function primePool(pool: Partial<{
  characterMountPointId: string | null
  groupMountPointIds: string[]
  projectMountPointIds: string[]
  globalMountPointId: string | null
  unread: Array<{ tier: string; ownerId: string | null; error: string }>
}>) {
  mockResolvePool.mockResolvedValue({
    characterMountPointId: null,
    participantMountPointIds: [],
    groupMountPointIds: [],
    projectMountPointIds: [],
    globalMountPointId: null,
    unread: [],
    ...pool,
  })
}

const ctx = { userId: 'u1', characterId: 'c1', characterMountPointId: 'vault', projectId: 'p1', toolName: 'unlock' }

beforeEach(() => {
  jest.clearAllMocks()
})

describe('resolveToolPresetPool', () => {
  it('finds presets in every tier, nearest store winning a shared name', async () => {
    primeMounts({
      vault: ['Tools/unlock.aggressive.settings.json'],
      group: ['Tools/unlock.aggressive.settings.json', 'Tools/unlock.careful.settings.json'],
      project: ['Tools/unlock.quiet.settings.json'],
      general: ['Tools/unlock.careful.settings.json', 'Tools/unlock.house.settings.json'],
    })
    primePool({
      characterMountPointId: 'vault',
      groupMountPointIds: ['group'],
      projectMountPointIds: ['project'],
      globalMountPointId: 'general',
    })

    const pool = await resolveToolPresetPool(ctx)

    expect(pool.presets.map((p) => [p.name, p.mountPointId, p.tier])).toEqual([
      ['aggressive', 'vault', 'character'],
      ['careful', 'group', 'group'],
      ['house', 'general', 'global'],
      ['quiet', 'project', 'project'],
    ])
    expect(pool.presets.find((p) => p.name === 'aggressive')!.shadows.map((s) => s.mountPointId)).toEqual(['group'])
    expect(pool.presets.find((p) => p.name === 'careful')!.shadows.map((s) => s.mountPointId)).toEqual(['general'])
    expect(pool.presets.find((p) => p.name === 'aggressive')!.path).toBe('Tools/unlock.aggressive.settings.json')
  })

  it('names every store on the walk but a frozen one as a save destination, nearest first', async () => {
    primeMounts({ vault: [], group: [], cold: ['Tools/unlock.careful.settings.json'], general: [] }, ['cold'])
    primePool({
      characterMountPointId: 'vault',
      groupMountPointIds: ['group'],
      projectMountPointIds: ['cold'],
      globalMountPointId: 'general',
    })

    const pool = await resolveToolPresetPool(ctx)

    expect(mockResolvePool).toHaveBeenCalledWith(expect.any(Object), { roster: 'open', outOfSight: 'drop' })

    // Its presets are dealt all the same.
    expect(pool.presets.map((p) => p.name)).toEqual(['careful'])
    expect(pool.stores.map((s) => [s.mountPointId, s.tier])).toEqual([
      ['vault', 'character'],
      ['group', 'group'],
      ['general', 'global'],
    ])
  })

  it("ignores other tools' presets, definitions, nested files and malformed names", async () => {
    primeMounts({
      vault: [
        'Tools/unlock.tool.json',
        'Tools/lockpick.aggressive.settings.json',
        'Tools/old/unlock.archived.settings.json',
        'Tools/unlock.Bad Name.settings.json',
        'Tools/unlock.fine.settings.json',
      ],
    })
    primePool({ characterMountPointId: 'vault' })

    const pool = await resolveToolPresetPool(ctx)

    expect(pool.presets.map((p) => p.name)).toEqual(['fine'])
  })

  it('still reads the shared tiers when the character has no vault', async () => {
    primeMounts({ general: ['Tools/unlock.house.settings.json'] })
    primePool({ globalMountPointId: 'general' })

    const pool = await resolveToolPresetPool({ ...ctx, characterMountPointId: null })

    expect(pool.presets.map((p) => [p.name, p.tier])).toEqual([['house', 'global']])
    expect(pool.stores.map((s) => s.mountPointId)).toEqual(['general'])
  })

  it('reports a tier whose stores could not be listed, by a name a person can read (5.1, S1.P17)', async () => {
    primeMounts({ general: ['Tools/unlock.house.settings.json'] })
    primePool({ globalMountPointId: 'general', unread: [{ tier: 'project', ownerId: 'p1', error: 'locked' }] })

    const pool = await resolveToolPresetPool(ctx)

    expect(pool.unread).toEqual([{ tier: 'project', mountPointId: null, mountName: "the project's stores", reason: 'locked' }])
    expect(pool.presets.map((p) => p.name)).toEqual(['house'])
    expect(pool.stores.map((s) => s.mountPointId)).toEqual(['general'])
  })

  it('reports a store that will not list without losing the rest', async () => {
    primeMounts({ broken: [], general: ['Tools/unlock.house.settings.json'] })
    primePool({ groupMountPointIds: ['broken'], globalMountPointId: 'general' })

    const pool = await resolveToolPresetPool(ctx)

    expect(pool.unread.map((s) => s.mountPointId)).toEqual(['broken'])
    expect(pool.presets.map((p) => p.name)).toEqual(['house'])
    // Still a place a preset may be filed — listing failed, not the store.
    expect(pool.stores.map((s) => s.mountPointId)).toEqual(['broken', 'general'])
  })
})

it('a store whose row cannot be read is reported as unread, and the others are walked', async () => {
  primeMounts({ vault: ['Tools/unlock.careful.settings.json'], shelf: [] })
  const { docMountPoints } = mockGetRepositories()
  const whole = docMountPoints.findById.getMockImplementation()
  docMountPoints.findById.mockImplementation((id: string) => (id === 'shelf' ? failedRead(null) : whole(id)))
  primePool({ characterMountPointId: 'vault', globalMountPointId: 'shelf' })

  // As the finder behaves once it throws (S1.P24).
  const pool = await withStrictRepositoryFailures(() => resolveToolPresetPool(ctx))
  expect(pool.presets.map((preset) => preset.name)).toEqual(['careful'])
  expect(pool.unread).toEqual([expect.objectContaining({ mountPointId: 'shelf', tier: 'global' })])
})
