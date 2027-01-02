/**
 * Import ordering: document stores must land before group↔store links.
 *
 * `executeImport` created the group's linked-store rows at step 7c but
 * imported document stores last, at step 9. In a mixed archive the link step
 * therefore looked up `idMaps.mountPoints` before `importDocumentStores` had
 * populated it, found nothing, and dropped every link — silently, at debug
 * level. The stores themselves arrived; only the associations vanished.
 *
 * This test drives the real orchestrator over an archive holding both, and
 * asserts the link is made with the *remapped* mount-point id.
 *
 * The second part is about a group that is here already (refactor 5.1,
 * S14.P6): its members and linked stores are written only when the import
 * wrote the group itself.
 */

import { createMockExportManifest, generateId } from '../fixtures/test-factories'

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}))

jest.mock('@/lib/logger', () => ({
  logger: {
    child: jest.fn().mockReturnValue({
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }),
  },
}))

// The document-store importer is the unit whose *timing* is under test, not
// its internals — stub it to record the id map it populates.
jest.mock('@/lib/import/quilltap-import/import-document-stores', () => ({
  importDocumentStores: jest.fn(),
}))

import { executeImport } from '@/lib/import/quilltap-import-service'
import { getRepositories } from '@/lib/repositories/factory'
import { useFakeRepositories, type FakeRepositories } from '../../../helpers/fake-repositories'
import { plainRepositoryMocks } from '../../../helpers/plain-repository-mocks'
import { importDocumentStores } from '@/lib/import/quilltap-import/import-document-stores'

/**
 * A repository stand-in whose every method is an auto-created jest.fn. The
 * orchestrator touches a long tail of repositories irrelevant here.
 */
function repoStub(overrides: Record<string, unknown> = {}) {
  const cache = new Map<string, unknown>()
  return new Proxy(overrides, {
    get(target, prop: string) {
      if (prop in target) return (target as Record<string, unknown>)[prop]
      if (!cache.has(prop)) cache.set(prop, jest.fn().mockResolvedValue(null))
      return cache.get(prop)
    },
  })
}

describe('executeImport — document stores precede group↔store links', () => {
  const testUserId = generateId()

  const OLD_MOUNT_POINT_ID = 'mp-from-the-other-instance'
  const NEW_MOUNT_POINT_ID = 'mp-freshly-minted-here'

  let groupLink: jest.Mock

  beforeEach(() => {
    jest.clearAllMocks()

    groupLink = jest.fn().mockResolvedValue(undefined)
    const groupsRepo = repoStub({
      findById: jest.fn().mockResolvedValue(null),
      create: jest
        .fn()
        .mockImplementation(async (data: Record<string, unknown>) => ({ ...data, id: 'group-new' })),
    })
    const userRepos = new Proxy({} as Record<string, unknown>, {
      get(_t, prop: string) {
        if (prop === 'groups') return groupsRepo
        if (prop === 'groupDocMountLinks') return repoStub({ link: groupLink })
        return repoStub()
      },
    })

    ;(getRepositories as jest.Mock).mockReturnValue(
      plainRepositoryMocks(new Proxy({} as Record<string, unknown>, { get: () => repoStub() }), userRepos)
    )

    // Stand in for the real importer: populate the mount-point id map the way
    // it does, so the link step has something to resolve against.
    ;(importDocumentStores as jest.Mock).mockImplementation(
      async (
        _mountPoints: unknown,
        _folders: unknown,
        _documents: unknown,
        _blobs: unknown,
        _projectLinks: unknown,
        _options: unknown,
        _repos: unknown,
        idMaps: { mountPoints: Map<string, string> }
      ) => {
        idMaps.mountPoints.set(OLD_MOUNT_POINT_ID, NEW_MOUNT_POINT_ID)
        return { mountPoints: 1, folders: 0, documents: 0, blobs: 0, projectLinks: 0 }
      }
    )
  })

  function mixedArchive() {
    return {
      manifest: createMockExportManifest({ exportType: 'groups' }),
      data: {
        groups: [
          {
            id: 'group-old',
            name: 'The Society',
            description: 'A fellowship',
            state: {},
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
            _linkedStoreMountPointIds: [OLD_MOUNT_POINT_ID],
          },
        ],
        mountPoints: [
          {
            id: OLD_MOUNT_POINT_ID,
            name: 'Shared Shelf',
            basePath: '',
            mountType: 'database',
            includePatterns: [],
            excludePatterns: [],
            enabled: true,
          },
        ],
      },
    }
  }

  it('links the group to the remapped mount point', async () => {
    const result = await executeImport(testUserId, mixedArchive() as never, {
      conflictStrategy: 'duplicate',
      includeMemories: false,
      includeRelatedEntities: true,
    })

    expect(result.success).toBe(true)
    expect(importDocumentStores).toHaveBeenCalledTimes(1)

    // The link is made, and against the *new* id — not the exporting
    // instance's, which names nothing here.
    expect(groupLink).toHaveBeenCalledTimes(1)
    const [, linkedMountPointId] = groupLink.mock.calls[0]
    expect(linkedMountPointId).toBe(NEW_MOUNT_POINT_ID)
  })

  it('imports the stores before it links them', async () => {
    await executeImport(testUserId, mixedArchive() as never, {
      conflictStrategy: 'duplicate',
      includeMemories: false,
      includeRelatedEntities: true,
    })

    const storesOrder = (importDocumentStores as jest.Mock).mock.invocationCallOrder[0]
    const linkOrder = groupLink.mock.invocationCallOrder[0]
    expect(storesOrder).toBeLessThan(linkOrder)
  })
})

describe('executeImport — the members and stores of a group that is here already', () => {
  const GUILD = 'aaaaaaaa-0000-4000-8000-000000000001'
  const CHOIR = 'aaaaaaaa-0000-4000-8000-000000000002'
  const MADE = 'aaaaaaaa-0000-4000-8000-00000000000f'
  const ODETTE = 'bbbbbbbb-0000-4000-8000-000000000001'
  const SILAS = 'bbbbbbbb-0000-4000-8000-000000000002'
  const SHELF = 'cccccccc-0000-4000-8000-000000000001'
  const LEDGERS = 'cccccccc-0000-4000-8000-000000000002'
  const GONE = 'dddddddd-0000-4000-8000-000000000001'

  let repos: FakeRepositories
  /** The groups that are here. Every character and store but `GONE` is here. */
  let here: string[]

  const added = () => repos.mocks.groupCharacterMembers.addMember.mock.calls
  const linked = () => repos.mocks.groupDocMountLinks.link.mock.calls
  const everyPair = (groupId: string, others: string[]) => others.map((id) => [groupId, id])

  const group = (id: string, name: string, members: string[] = [ODETTE, SILAS], stores: string[] = [SHELF, LEDGERS]) => ({
    id, name, description: null, instructions: null, state: {}, officialMountPointId: null,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    ...(members.length > 0 && { _memberCharacterIds: members }),
    ...(stores.length > 0 && { _linkedStoreMountPointIds: stores }),
  })
  const bringIn = (conflictStrategy: 'skip' | 'overwrite' | 'duplicate', ...groups: object[]) =>
    executeImport(
      generateId(),
      { manifest: createMockExportManifest({ exportType: 'groups' }), data: { groups } } as never,
      { conflictStrategy, includeMemories: false, includeRelatedEntities: true },
    )
  const aboutGroups = (warnings: string[]) => warnings.filter((warning) => /group/i.test(warning))

  beforeEach(() => {
    jest.clearAllMocks()
    here = [GUILD]
    const isHere = async (id: string) => (id === GONE ? null : { id })
    repos = useFakeRepositories({
      groups: {
        findByIdRaw: (async (id: string) => (here.includes(id) ? { id, name: 'The one here' } : null)) as never,
        create: (async (data: object) => ({ ...data, id: MADE })) as never,
        update: (async (id: string, data: object) => ({ ...data, id })) as never,
      },
      characters: { findByIdRaw: isHere as never },
      docMountPoints: { findById: isHere as never },
      groupCharacterMembers: { addMember: (async () => ({})) as never },
      groupDocMountLinks: { link: (async () => ({})) as never },
    })
  })

  it('Skip: a member and a store that were taken out here stay out', async () => {
    const result = await bringIn('skip', group(GUILD, 'The Ferry Guild'))

    expect(result).toMatchObject({ success: true, imported: { groups: 0 }, skipped: { groups: 1 } })
    expect(added()).toEqual([])
    expect(linked()).toEqual([])
  })

  it('Skip: says nothing of a member or store of that group that is not here', async () => {
    const result = await bringIn('skip', group(GUILD, 'The Ferry Guild', [GONE], [GONE]))

    expect(result.skipped.groups).toBe(1)
    expect(aboutGroups(result.warnings)).toEqual([])
  })

  it('Skip: of two groups in one file, only the new one gets its members and stores', async () => {
    const result = await bringIn('skip', group(GUILD, 'The Ferry Guild'), group(CHOIR, 'The Night Choir'))

    expect(result).toMatchObject({ imported: { groups: 1 }, skipped: { groups: 1 } })
    expect(added()).toEqual(everyPair(MADE, [ODETTE, SILAS]))
    expect(linked()).toEqual(everyPair(MADE, [SHELF, LEDGERS]))
  })

  it('a group that could not be read here gets nothing, and one warning', async () => {
    repos.failReads('groups', 'findByIdRaw')
    const result = await bringIn('skip', group(GUILD, 'The Ferry Guild', [ODETTE, GONE], [SHELF, GONE]))

    expect(result).toMatchObject({ imported: { groups: 0 }, skipped: { groups: 0 } })
    expect(added()).toEqual([])
    expect(linked()).toEqual([])
    expect(aboutGroups(result.warnings)).toEqual([expect.stringMatching(/^Failed to import group "The Ferry Guild": /)])
  })

  it('a group whose overwrite failed keeps its members and stores as they are', async () => {
    repos.failWrite('groups', 'update')
    const result = await bringIn('overwrite', group(GUILD, 'The Ferry Guild'))

    expect(result).toMatchObject({ imported: { groups: 0 }, skipped: { groups: 0 } })
    expect(added()).toEqual([])
    expect(linked()).toEqual([])
    expect(aboutGroups(result.warnings)).toEqual([expect.stringMatching(/^Failed to import group "The Ferry Guild": /)])
  })

  it.each([
    ['skip', 'a new group', MADE, []],
    ['overwrite', 'the group here', GUILD, [GUILD]],
    ['duplicate', 'the copy', MADE, [GUILD]],
  ] as const)('guard, %s: %s gets the members and stores of the file, and the missing ones are named', async (strategy, _what, target, groupsHere) => {
    here = [...groupsHere]
    const result = await bringIn(strategy, group(GUILD, 'The Ferry Guild', [ODETTE, SILAS, GONE], [SHELF, GONE]))

    expect(result).toMatchObject({ success: true, imported: { groups: 1 }, skipped: { groups: 0 } })
    expect(added()).toEqual(everyPair(target, [ODETTE, SILAS]))
    expect(linked()).toEqual(everyPair(target, [SHELF]))
    expect(aboutGroups(result.warnings)).toEqual([
      'Group "The Ferry Guild": 1 member could not be found and was left out.',
      'Group "The Ferry Guild": 1 linked store could not be found and was left out.',
    ])
  })

  it.each(['skip', 'overwrite'] as const)('guard, %s: a group without members or stores in the file adds none', async (strategy) => {
    const result = await bringIn(strategy, group(GUILD, 'The Ferry Guild', [], []))

    expect(result.success).toBe(true)
    expect(added()).toEqual([])
    expect(linked()).toEqual([])
    expect(aboutGroups(result.warnings)).toEqual([])
  })
})
