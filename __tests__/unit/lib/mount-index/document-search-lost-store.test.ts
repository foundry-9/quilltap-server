/**
 * Semantic search when the chunks of one store cannot be read (refactor 5.1,
 * S1.P8, L003): the others are searched, "nothing found" is never said of a
 * store that was not read, and the next search reads it again.
 */

import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures'
import { searchDocumentChunks } from '@/lib/mount-index/document-search'
import { invalidateAll } from '@/lib/mount-index/mount-chunk-cache'
import { useFakeRepositories, type FakeRepositories } from '../../../helpers/fake-repositories'

const chunkOf = (mountPointId: string) => ({
  id: `chunk-of-${mountPointId}`, mountPointId, linkId: `link-of-${mountPointId}`, chunkIndex: 0, headingContext: null, content: 'The mill stands.',
  tokenCount: 4, embedding: new Float32Array([1, 0, 0]), createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
})
const linkOf = (mountPointId: string) => ({
  id: `link-of-${mountPointId}`, fileId: 'file-1', mountPointId, fileName: 'mill.md', relativePath: 'mill.md', allowCharacterRead: true,
})
const search = async (...mountPointIds: string[]) =>
  (await searchDocumentChunks(new Float32Array([1, 0, 0]), { mountPointIds })).map((hit) => hit.mountPointId)

let repos: FakeRepositories
const readChunks = async (ids: string[]) => ids.map(chunkOf) as never

beforeEach(() => {
  invalidateAll()
  repos = useFakeRepositories({
    docMountChunks: { findAllWithEmbeddingsByMountPointIds: readChunks },
    docMountFileLinks: {
      findByMountPointId: async (id) => [linkOf(id)] as never,
      findEmbeddingFlagsWithUnread: async (id) => ({ links: [{ id: `link-of-${id}`, relativePath: 'mill.md', allowEmbed: true }], unread: [] }),
      findByIdWithContent: async (id) => linkOf(id.replace('link-of-', '')) as never,
    },
    docMountPoints: { findAll: async () => ['lost', 'sound'].map((id) => ({ id, name: id, mountType: 'database', enabled: true })) as never },
  })
  repos.failReads('docMountChunks', 'findAllWithEmbeddingsByMountPointIds')
  const chunks = repos.mocks.docMountChunks.findAllWithEmbeddingsByMountPointIds
  const failed = chunks.getMockImplementation()!
  chunks.mockImplementation((ids) => (ids.includes('lost') ? failed(ids) : readChunks(ids)))
})

const mend = () => repos.mocks.docMountChunks.findAllWithEmbeddingsByMountPointIds.mockImplementation(readChunks)

it('searches the other stores, and the lost one as soon as it can be read', async () => {
  expect(await search('lost', 'sound')).toEqual(['sound'])
  mend()
  expect((await search('lost', 'sound')).sort()).toEqual(['lost', 'sound'])
})

it('is not told as "nothing found" when there was no other to search', async () => {
  await expect(search('lost')).rejects.toMatchObject({ code: 'READ_FAILED' })
  mend()
  expect(await search('lost')).toEqual(['lost'])
})

it('a store whose files cannot be asked whether they are open is left out, and is not read as open', async () => {
  mend()
  const flags = repos.mocks.docMountFileLinks.findEmbeddingFlagsWithUnread
  const sound = flags.getMockImplementation()!
  repos.failReads('docMountFileLinks', 'findEmbeddingFlagsWithUnread')
  const failed = flags.getMockImplementation()!
  flags.mockImplementation((id, options) => (id === 'lost' ? failed(id, options) : sound(id, options)))
  expect(await search('lost', 'sound')).toEqual(['sound'])
  await expect(search('lost')).rejects.toMatchObject({ code: 'READ_FAILED' })
})

it('ends a search that has to be whole', async () => {
  await expect(withStrictRepositoryFailures(() => search('lost', 'sound'))).rejects.toMatchObject({ code: 'READ_FAILED' })
})
