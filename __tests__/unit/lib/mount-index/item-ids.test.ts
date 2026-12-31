/**
 * Which stores are asked whether an item has a file (`itemsThatExist`, S9.P33): the
 * folder of each store that a left-out write of it was for, and no other, whatever the
 * family. Every other store is searched only for a file that says the id.
 */

import { itemsThatExist, type NamedItemFamily } from '@/lib/mount-index/item-ids'
import type { DocMountDocumentWithLink } from '@/lib/database/repositories/doc-mount-documents.repository'
import { useFakeRepositories, type FakeRepositories } from '../../../helpers/fake-repositories'

const [HAT, CAPE, SCARF] = ['a1111111-1111-4111-8111-111111111111', 'b2222222-2222-4222-8222-222222222222', 'c3333333-3333-4333-8333-333333333333']
const FAMILIES = {
  garment: { folder: 'Wardrobe', ext: '.md', text: (id: string) => `---\nid: ${id}\ntitle: Thing\ntypes: [top]\n---\n` },
  object: { folder: 'Inventory', ext: '.json', text: (id: string) => JSON.stringify({ id, title: 'Thing' }) },
}

let repos: FakeRepositories
/** What each store has, by the ids of its items. */
let stores: Record<string, string[]>

function filesOf(family: NamedItemFamily, asked: string[]): DocMountDocumentWithLink[] {
  const { folder, ext, text } = FAMILIES[family]
  const at = '2026-01-01T00:00:00.000Z'
  return asked.flatMap((mountPointId) => stores[mountPointId].map((id) => ({
    id, fileId: id, linkId: id, mountPointId, relativePath: `${folder}/${id}${ext}`, fileName: `${id}${ext}`, folderId: null,
    fileType: family === 'garment' ? 'markdown' : 'json', content: text(id), contentSha256: '0'.repeat(64), plainTextLength: 1,
    lastModified: at, createdAt: at, updatedAt: at,
  }) as DocMountDocumentWithLink))
}

const madeFor = (entries: Record<string, string[]>) => new Map(Object.entries(entries).map(([id, asked]) => [id, new Set(asked)]))

describe.each(['garment', 'object'] as const)('itemsThatExist, for a %s', (family) => {
  const { folder, ext } = FAMILIES[family]
  let asked: jest.Mock
  let searched: jest.Mock

  beforeEach(() => {
    stores = { vault: [HAT], shelf: [SCARF], elsewhere: [CAPE] }
    repos = useFakeRepositories({ docMountDocuments: {
      findManyByMountPointsInFolder: async (ids: string[]) => filesOf(family, ids),
      findManyInFolderContaining: async (_folder: string, _ext: string, ids: readonly string[]) =>
        filesOf(family, Object.keys(stores)).filter(({ content }) => ids.some((id) => content.includes(id))),
    } })
    asked = repos.mocks.docMountDocuments.findManyByMountPointsInFolder as unknown as jest.Mock
    searched = repos.mocks.docMountDocuments.findManyInFolderContaining as unknown as jest.Mock
  })

  it('lists only the stores that the writes were for, each once', async () => {
    const { there, unknown } = await itemsThatExist(family, madeFor({ [HAT]: ['vault'], [SCARF]: ['shelf', 'vault'] }))
    expect([[...there].sort(), [...unknown]]).toEqual([[HAT, SCARF], []])
    expect(asked.mock.calls).toEqual([[['vault'], folder, ext, { recursive: true }], [['shelf'], folder, ext, { recursive: true }]])
  })

  it('searches every store only for the ids that the lists had not', async () => {
    const { there } = await itemsThatExist(family, madeFor({ [HAT]: ['vault'], [CAPE]: ['vault'] }))
    expect([...there].sort()).toEqual([HAT, CAPE])
    expect(asked.mock.calls.map(([ids]) => ids)).toEqual([['vault']])
    expect(searched.mock.calls).toEqual([[folder, ext, [CAPE]]])
  })

  it('leaves open what only a store that could not be read may have, and settles the rest', async () => {
    asked.mockImplementation(async ([id]: string[]) => {
      if (id === 'shelf') repos.failReads('docMountDocuments', 'findManyByMountPointsInFolder')
      return id === 'shelf' ? repos.container.docMountDocuments.findManyByMountPointsInFolder([id], folder, ext) : filesOf(family, [id])
    })
    stores.elsewhere = []
    const { there, unknown } = await itemsThatExist(family, madeFor({ [CAPE]: ['vault'], [HAT]: ['vault'], [SCARF]: ['shelf'], gone: ['shelf'] }))
    expect([[...there].sort(), [...unknown]]).toEqual([[HAT, SCARF], ['gone']])
  })
})
