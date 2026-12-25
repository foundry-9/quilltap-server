/**
 * The Library's reads and writes: the addresses and bodies of every store
 * write, what each one settles, and how listings, the photo roll-up and the
 * avatar rolls become browser entries.
 */

import {
  buildStoreOps,
  fetchDocumentListing,
  fetchDocumentStore,
  folderTreeOf,
  photoListParams,
  rollEntry,
  rollupEntries,
  storeListing,
  storeSourceOf,
  type LibraryEntry,
  type PhotoRollupPage,
} from '@/lib/library/source'

const T = '2026-11-02T00:00:00.000Z'
const realFetch = global.fetch
let fetchMock: jest.Mock

beforeEach(() => {
  fetchMock = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }))
  global.fetch = fetchMock as unknown as typeof fetch
})

afterAll(() => {
  global.fetch = realFetch
})

const sent = () => {
  const [url, init] = fetchMock.mock.calls[0]
  return { url, method: init?.method, body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body }
}

describe('the store reads', () => {
  it('reads one store record, unwrapped', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ mountPoint: { id: 'a b', name: 'Cog Shelf' } }) })
    const signal = new AbortController().signal
    await expect(fetchDocumentStore('a b', signal)).resolves.toEqual({ id: 'a b', name: 'Cog Shelf' })
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/mount-points/a%20b', { signal })
  })

  it('reads one store listing', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ files: [], folders: ['x'] }) })
    await expect(fetchDocumentListing('a b')).resolves.toEqual({ files: [], folders: ['x'] })
    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/mount-points/a%20b/files')
  })
})

describe('buildStoreOps', () => {
  const settle = jest.fn(async () => {})
  const ops = () => buildStoreOps('s 1', settle)
  const base = '/api/v1/mount-points/s%201'
  const dest = { mountPointId: 's-2', path: 'In/thing' }

  beforeEach(() => settle.mockClear())

  it('creates a folder and answers its name', async () => {
    await expect(ops().createFolder('Drafts/Springs')).resolves.toEqual({ name: 'Springs', path: 'Drafts/Springs' })
    expect(sent()).toEqual({ url: `${base}/folders`, method: 'POST', body: { path: 'Drafts/Springs' } })
    expect(settle).toHaveBeenCalledWith(undefined)
  })

  it('renames a folder in place', async () => {
    await expect(ops().renameFolder('Drafts/Springs', 'Coils')).resolves.toEqual({ name: 'Coils', path: 'Drafts/Coils' })
    expect(sent()).toEqual({
      url: `${base}?action=move-folder`,
      method: 'POST',
      body: { fromPath: 'Drafts/Springs', toPath: 'Drafts/Coils' },
    })
  })

  it.each([
    ['deleteFolder', 'delete-folder', { path: 'A', recursive: true }],
    ['unlinkFile', 'unlink-file', { path: 'A' }],
  ] as const)('%s posts its action', async (name, action, expected) => {
    await ops()[name]('A')
    expect(sent()).toEqual({ url: `${base}?action=${action}`, method: 'POST', body: expected })
    expect(settle).toHaveBeenCalledTimes(1)
  })

  it('says dissociate on a folder delete only when told to', async () => {
    await ops().deleteFolder('A', { dissociate: true })
    expect(sent().body).toEqual({ path: 'A', recursive: true, dissociate: true })
    fetchMock.mockClear()
    await ops().deleteFolder('A', { dissociate: false })
    expect(sent().body).toEqual({ path: 'A', recursive: true })
  })

  it.each([
    ['moveFolder', 'move-folder', { fromPath: 'A', toPath: 'In/thing', destMountPointId: 's-2' }],
    ['copyFolder', 'copy-folder', { fromPath: 'A', toPath: 'In/thing', destMountPointId: 's-2' }],
    ['moveFile', 'move-file', { sourcePath: 'A', destMountPointId: 's-2', destPath: 'In/thing' }],
    ['copyFile', 'copy-file', { sourcePath: 'A', destMountPointId: 's-2', destPath: 'In/thing' }],
    ['linkFile', 'link-file', { sourcePath: 'A', destMountPointId: 's-2', destPath: 'In/thing' }],
  ] as const)('%s posts its action and settles the destination store too', async (name, action, expected) => {
    await ops()[name]('A', dest)
    expect(sent()).toEqual({ url: `${base}?action=${action}`, method: 'POST', body: expected })
    expect(settle).toHaveBeenCalledWith('s-2')
  })

  it('renames and describes a file on its item route', async () => {
    await ops().renameFile('In/a b.md', 'In/c.md')
    expect(sent()).toEqual({ url: `${base}/files/In/a%20b.md`, method: 'PATCH', body: { rename: 'In/c.md' } })
    expect(settle).toHaveBeenCalledTimes(1)
    fetchMock.mockClear()
    await ops().describeFile('In/a b.md', 'A note')
    expect(sent()).toEqual({ url: `${base}/files/In/a%20b.md`, method: 'PATCH', body: { description: 'A note' } })
  })

  it('uploads over an existing file', async () => {
    const file = new File(['x'], 'a.txt')
    await ops().uploadFile('In/a.txt', file)
    const { url, method, body } = sent()
    expect({ url, method }).toEqual({ url: `${base}/files/In/a.txt`, method: 'PUT' })
    expect((body.get('file') as File).name).toBe('a.txt')
    expect(body.get('force')).toBe('true')
    expect(settle).toHaveBeenCalledTimes(1)
  })

  it('settles after a refused write, and still throws', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 409, statusText: 'Conflict', json: async () => ({ error: 'no' }) })
    await expect(ops().moveFile('A', dest)).rejects.toMatchObject({ status: 409 })
    expect(settle).toHaveBeenCalledWith('s-2')
  })
})

describe('storeSourceOf', () => {
  it('names the store and root a source browses', () => {
    expect(storeSourceOf({ kind: 'store', store: { id: 's' } })).toEqual({ ref: { id: 's' }, root: '' })
    expect(storeSourceOf({ kind: 'store', store: { uploads: true }, folder: 'In' })).toEqual({
      ref: { uploads: true },
      root: 'In',
    })
    expect(storeSourceOf({ kind: 'photo-albums', album: 'a' })).toEqual({ ref: { id: 'a' }, root: 'photos' })
  })

  it('is null for the roll-up', () => {
    expect(storeSourceOf({ kind: 'photo-albums' })).toBeNull()
    expect(storeSourceOf({ kind: 'photo-albums', album: null })).toBeNull()
  })
})

describe('photoListParams', () => {
  it('asks for a page of sixty, searching only when there is a query', () => {
    expect(photoListParams('', 0)).toBe('limit=60&offset=0')
    expect(photoListParams('brass & steam', 120)).toBe('q=brass+%26+steam&limit=60&offset=120')
  })
})

describe('storeListing', () => {
  const file = (relativePath: string, meta?: unknown) => ({ relativePath, meta }) as never
  const data = {
    files: [file('top.md'), file('photos/a.png', { generationModeration: 'uncensored' }), file('photos/old/b.png'), file('photosets/c.png')],
    folders: ['photos', 'photos/old', 'photosets'],
  }

  it('lists everything at the store root, filed by parent folder', () => {
    const { entries, folders } = storeListing(data, '')
    expect(entries.map((e) => e.folder)).toEqual(['', 'photos', 'photos/old', 'photosets'])
    expect(folders).toEqual(['photos', 'photos/old', 'photosets'])
    expect(entries[0]).toMatchObject({ meta: null, moderation: null })
    expect(entries[1]).toMatchObject({ moderation: 'uncensored', meta: { generationModeration: 'uncensored' } })
  })

  it('keeps only what is under a root, relative to it', () => {
    const { entries, folders } = storeListing(data, 'photos')
    expect(entries.map((e) => [e.relativePath, e.folder])).toEqual([
      ['photos/a.png', ''],
      ['photos/old/b.png', 'old'],
    ])
    expect(folders).toEqual(['old'])
  })

  it('is empty before the listing arrives', () => {
    expect(storeListing(undefined, '')).toEqual({ entries: [], folders: [] })
  })
})

describe('folderTreeOf', () => {
  it('counts direct files per folder, whatever the case', () => {
    const entries = ['Drafts', 'drafts', 'Drafts/old'].map((folder) => ({ folder }) as LibraryEntry)
    expect(folderTreeOf(['drafts', 'Drafts/old', 'empty'], entries)).toEqual([
      { path: 'drafts', itemCount: 2 },
      { path: 'Drafts/old', itemCount: 1 },
      { path: 'empty', itemCount: 0 },
    ])
  })
})

const photo = (linkId: string, extra: Record<string, unknown> = {}) => ({
  linkId,
  mountPointId: 'm',
  relativePath: `photos/${linkId}.png`,
  fileName: `${linkId}.png`,
  mimeType: 'image/png',
  sha256: 'abc',
  fileSizeBytes: 9,
  keptAt: T,
  caption: null,
  ...extra,
})

const page = (entries: ReturnType<typeof photo>[]): PhotoRollupPage => ({ entries, total: 3, hasMore: false })

describe('rollupEntries', () => {
  it('appends the pages in order, each link once', () => {
    const got = rollupEntries([page([photo('a'), photo('b')]), page([photo('b'), photo('c')])])
    expect(got.map((e) => e.id)).toEqual(['a', 'b', 'c'])
    expect(rollupEntries(undefined)).toEqual([])
  })

  it('carries what the roll-up says of a picture', () => {
    const linkers = [{ linkId: 'z' }]
    const [full] = rollupEntries([
      page([
        photo('a', {
          caption: 'A kite',
          tags: ['sky'],
          generationPromptExcerpt: 'a red kite',
          linkSummary: { count: 4, linkers },
          generationModeration: 'uncensored',
        }),
      ]),
    ])
    expect(full).toMatchObject({
      id: 'a',
      mountPointId: 'm',
      relativePath: 'photos/a.png',
      fileName: 'a.png',
      originalMimeType: 'image/png',
      fileSizeBytes: 9,
      createdAt: T,
      lastModified: T,
      description: 'A kite',
      linkCount: 4,
      folder: '',
      moderation: 'uncensored',
      photo: {
        keptAt: T,
        caption: 'A kite',
        tags: ['sky'],
        generationPromptExcerpt: 'a red kite',
        linkSummary: { count: 4, linkers },
      },
    })
  })

  it('fills in what the roll-up leaves out', () => {
    const [bare] = rollupEntries([page([photo('a')])])
    expect(bare).toMatchObject({
      description: '',
      linkCount: 1,
      moderation: null,
      photo: { tags: [], generationPromptExcerpt: '', linkSummary: { count: 1, linkers: [] } },
    })
    expect(bare).not.toHaveProperty('roll')
  })
})

describe('rollEntry', () => {
  const roll = {
    linkId: 'r',
    albumLinkId: 'al',
    mountPointId: 'm',
    relativePath: 'rolls/r.webp',
    fileName: 'r.webp',
    mimeType: null,
    fileSizeBytes: 5,
    createdAt: T,
    sha256: 'def',
    isPortrait: true,
    usedInChatCount: 2,
  }

  it("carries the roll's state", () => {
    expect(rollEntry(roll)).toMatchObject({
      id: 'r',
      createdAt: T,
      description: '',
      linkCount: 1,
      moderation: null,
      roll: { inAlbum: true, isPortrait: true, usedInChatCount: 2 },
    })
    expect(rollEntry(roll)).not.toHaveProperty('photo')
    expect(rollEntry({ ...roll, albumLinkId: null, generationModeration: 'uncensored' as never })).toMatchObject({
      moderation: 'uncensored',
      roll: { inAlbum: false },
    })
  })
})
