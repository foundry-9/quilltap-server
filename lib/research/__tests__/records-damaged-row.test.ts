/**
 * One row that cannot be read costs its own line of a lookup, which says so:
 * not the rest of the answer, and never "no longer exists". The lookups run
 * as the kit runs them, inside the strict scope, where such a row throws.
 */

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: () => ({ warn: jest.fn(), debug: jest.fn(), info: jest.fn(), error: jest.fn() }),
}))
jest.mock('@/lib/mount-index/reach', () => ({
  ...jest.requireActual('@/lib/mount-index/reach'),
  resolveProjectMountPointIds: jest.fn(async () => ({ mountPointIds: ['store-1', 'store-damaged'], unread: [] })),
}))
jest.mock('@/lib/atlas/location', () => ({ resolveAtlasLocation: jest.fn() }))
jest.mock('../outline', () => ({
  storeAddress: (store: { name: string }) => `qtap://${store.name}/`,
  storeOutline: jest.fn(async () => ({ fileCount: 1, lines: ['notes.md'] })),
}))

import { resolveAtlasLocation } from '@/lib/atlas/location'
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures'
import { failedRead } from '../../../__tests__/helpers/failed-read'
import { useFakeRepositories, type FakeRepositories } from '../../../__tests__/helpers/fake-repositories'
import { storeOutline } from '../outline'
import { lookupAtlas, lookupGroup, lookupProject } from '../records'

const character = async (id: string) =>
  id === 'c-damaged' ? failedRead(null) : id === 'c-gone' ? null : { id, name: `Name of ${id}`, archivedAt: null }
const store = async (id: string) => (id === 'store-damaged' ? failedRead(null) : { id, name: 'Lantern Papers' })

const projectRow = { id: 'p-1', name: 'The Harbour', officialMountPointId: 'store-1', characterRoster: ['c-1', 'c-damaged'] }
const groupRow = { id: 'g-1', name: 'The Keepers', officialMountPointId: 'store-damaged' }

let repos: FakeRepositories

beforeEach(() => {
  repos = useFakeRepositories({
    characters: {
      findByIdRaw: character as never,
      findById: character as never,
      findAllRaw: async () => [{ id: 'c-1', name: 'Wilhelmina' }, { id: 'c-damaged', name: 'Aldous' }] as never,
    },
    groups: { findAllRaw: async () => [groupRow] as never, findById: async () => groupRow as never },
    groupCharacterMembers: { findByGroupId: async () => ['c-1', 'c-damaged', 'c-gone', 'c-2'].map((characterId) => ({ characterId })) as never },
    projects: { findAllRaw: async () => [projectRow] as never, findById: async () => projectRow as never },
    docMountPoints: { findById: store as never },
    chats: { findByProjectId: async () => [] },
  })
})

const textOf = async (run: () => Promise<{ ok: boolean; text?: string; error?: string }>) => {
  const answer = await withStrictRepositoryFailures(run)
  if (!answer.ok) throw new Error(answer.error)
  return answer.text ?? ''
}

it('a group names every member and the store it could not read', async () => {
  const text = await textOf(() => lookupGroup('The Keepers'))
  expect(text).toContain('- Name of c-1')
  expect(text).toContain('- (character c-damaged could not be read)')
  expect(text).toContain('- (character c-gone no longer exists)')
  expect(text).toContain('- Name of c-2')
  expect(text).toContain('Store: (store store-damaged could not be read)')
})

it('a project names the member and the linked store it could not read', async () => {
  const text = await textOf(() => lookupProject('The Harbour'))
  expect(text).toContain('Official store: "Lantern Papers"')
  expect(text).toContain('Linked store: (store store-damaged could not be read)')
  expect(text).toContain('- (character c-damaged could not be read)')
})

it('a store whose files cannot be read is not a store that is missing', async () => {
  jest.mocked(storeOutline).mockImplementationOnce(() => failedRead({ fileCount: 0, lines: [] }))
  expect(await textOf(() => lookupProject('The Harbour'))).toContain('Official store: (store store-1 could not be read)')
})

it('the Atlas answers from the tiers it could reach, and names the other', async () => {
  jest.mocked(resolveAtlasLocation).mockImplementation(async (scope, id) =>
    id === 'c-damaged'
      ? failedRead(null)
      : scope === 'character'
        ? ({ scope, mountPointId: `v-${id}`, origin: { name: 'Wilhelmina' }, readEntries: async () => [{ name: 'The Grey Lamp' }] } as never)
        : null)
  const text = await textOf(() => lookupAtlas({}, { userId: 'u' }))
  expect(text).toContain('The Grey Lamp')
  expect(text).toContain('Could not be read: character: Aldous.')
})

it.each([
  ['group', 'groups', () => lookupGroup('The Keepers')],
  ['project', 'projects', () => lookupProject('The Harbour')],
] as const)('a %s whose own files cannot be read is not one with no instructions', async (_kind, repo, lookup) => {
  repos.failReads(repo, 'findById')
  const text = await textOf(lookup)
  expect(text).toContain('Instructions: (could not be read)')
  expect(text).toContain('Description: (could not be read)')
  expect(text).not.toContain('Roster (0)')
})
