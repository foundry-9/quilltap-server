/**
 * Saving a picture to an album, and describing one, on the real link, file,
 * folder and blob repositories over an in-memory mount index, with the real
 * path picker and the real WebP conversion.
 *
 * `linkBlobContent` converts a bitmap and files it under a `.webp` name, and
 * re-points whatever link already holds that name. So an album save must take
 * a name that is free after the conversion, or it replaces another picture.
 */
import path from 'path'
import sharp from 'sharp'

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn(), getRepositoriesSafe: jest.fn() }))
jest.mock('@/lib/file-storage/character-vault-bridge', () => ({ getCharacterVaultStore: jest.fn() }))
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({ enqueueEmbeddingJobsForMountPoint: async () => 0 }))
jest.mock('@/lib/photos/chunk-extracted-text', () => ({ chunkAndInsertExtractedText: jest.fn(async () => ({})) }))
jest.mock('@/lib/mount-index/db-store-events', () => ({ emitDocumentWritten: jest.fn() }))
jest.mock('@/lib/chat/file-attachment-fallback', () => ({ generateImageDescription: jest.fn() }))

jest.mock('@/lib/background-jobs/child/host-rpc-client', () => ({ callHost: jest.fn() }))

import { getRepositories } from '@/lib/repositories/factory'
import { getCharacterVaultStore } from '@/lib/file-storage/character-vault-bridge'
import { generateImageDescription } from '@/lib/chat/file-attachment-fallback'
import { chunkAndInsertExtractedText } from '@/lib/photos/chunk-extracted-text'
import { saveToCharacterGallery, saveLinkToCharacterGallery } from '@/lib/photos/character-gallery-service'
import { saveImageToAlbum } from '@/lib/photos/save-image-to-album'
import { saveImageToAlbumInParent } from '@/lib/background-jobs/album-save-bridge'
import { callHost } from '@/lib/background-jobs/child/host-rpc-client'
import { dispatchHostRpcUnsafe } from '@/lib/background-jobs/host/host-rpc-dispatcher'
import { saveToUserGallery } from '@/lib/photos/user-gallery-service'
import { requireUserUploadsStore } from '@/lib/file-storage/user-uploads-bridge'
import { emitDocumentWritten } from '@/lib/mount-index/db-store-events'
import { autoDescribeChatImageAttachment } from '@/lib/photos/auto-describe-attachment'
import { DocMountFileLinksRepository } from '@/lib/database/repositories/doc-mount-file-links.repository'
import { DocMountFilesRepository } from '@/lib/database/repositories/doc-mount-files.repository'
import { DocMountFoldersRepository } from '@/lib/database/repositories/doc-mount-folders.repository'
import { DocMountBlobsRepository } from '@/lib/database/repositories/doc-mount-blobs.repository'
import { sqliteError } from '../../../helpers/sqlite-fault'

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'))

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const VAULT = id(1)
const STORE_A = id(2)
const STORE_B = id(3)

let db: any
let repos: any

const png = (r: number): Promise<Buffer> =>
  sharp({ create: { width: 64, height: 48, channels: 3, background: { r, g: 20, b: 90 } } }).png().toBuffer()

beforeEach(async () => {
  jest.clearAllMocks()
  db = new Database(':memory:')
  ;(globalThis as any).__quilltapMountIndexDatabase = db
  ;(globalThis as any).__quilltapMountIndexDegraded = false
  repos = {
    characters: { findByIdRaw: async () => ({ id: 'c', name: 'Olive' }), findHoldersOfStores: async ([mountPointId]: readonly string[]) => [{ id: 'c', name: 'Olive', mountPointId }] },
    docMountFileLinks: new DocMountFileLinksRepository(),
    docMountFiles: new DocMountFilesRepository(),
    docMountFolders: new DocMountFoldersRepository(),
    docMountBlobs: new DocMountBlobsRepository(),
    docMountPoints: {
      refreshStats: async () => {},
      findById: async (mountPointId: string) => ({ id: mountPointId, name: mountPointId, storeType: 'character', enabled: true }),
    },
    docMountLinkMeta: { findByLinkIds: async () => new Map() },
  }
  jest.mocked(getRepositories).mockReturnValue(repos)
  jest.mocked(getCharacterVaultStore).mockResolvedValue({ mountPointId: VAULT } as never)
  // The tables are made on first use.
  await repos.docMountFiles.findBySha256('seed')
  await repos.docMountFolders.findByMountPointId('seed')
  await repos.docMountBlobs.findByFileId('seed')
})

afterEach(() => {
  db.close()
  delete (globalThis as any).__quilltapMountIndexDatabase
  delete (globalThis as any).__quilltapMountIndexDegraded
})

/** Put a PNG in a store. `asIs` keeps it a PNG, as a synced folder's copy is. */
function putPng(mountPointId: string, data: Buffer, opts: { description?: string; asIs?: boolean } = {}) {
  return repos.docMountFileLinks.linkBlobContent({
    mountPointId,
    relativePath: 'cover.png',
    fileName: 'cover.png',
    folderId: null,
    originalFileName: 'cover.png',
    originalMimeType: 'image/png',
    storedMimeType: 'image/png',
    sha256: 'recomputed',
    data,
    description: opts.description,
    ...(opts.asIs ? { normalizeImages: false } : {}),
  })
}

const albumRows = (): Array<{ id: string; relativePath: string; fileName: string; description: string; sha256: string; storedMimeType: string }> =>
  db
    .prepare(
      `SELECT l.id, l.relativePath, l.fileName, l.description, f.sha256, b.storedMimeType
         FROM doc_mount_file_links l
         JOIN doc_mount_files f ON f.id = l.fileId
         JOIN doc_mount_blobs b ON b.fileId = f.id
        WHERE l.mountPointId = ? ORDER BY l.relativePath`,
    )
    .all(VAULT)

describe('an album save never takes the name of a picture already there', () => {
  it.each([{ asIs: false }, { asIs: true }])('keeps both pictures saved by link (kept as PNG in their stores: $asIs)', async ({ asIs }) => {
    const one = await putPng(STORE_A, await png(200), { asIs })
    const two = await putPng(STORE_B, await png(10), { asIs })

    const first = await saveLinkToCharacterGallery({ characterId: 'c', sourceLinkId: one.link.id, caption: 'first', repos })
    const second = await saveLinkToCharacterGallery({ characterId: 'c', sourceLinkId: two.link.id, caption: 'second', repos })

    expect(first.linkId).not.toBe(second.linkId)
    expect(albumRows().map((r) => [r.id, r.relativePath, r.fileName, r.description, r.storedMimeType])).toEqual([
      [second.linkId, 'photos/cover (2).webp', 'cover (2).webp', 'second', 'image/webp'],
      [first.linkId, 'photos/cover.webp', 'cover.webp', 'first', 'image/webp'],
    ])
    // The answer and the search index name the file as it was stored.
    expect([first.relativePath, second.relativePath]).toEqual(['photos/cover.webp', 'photos/cover (2).webp'])
    expect(jest.mocked(chunkAndInsertExtractedText).mock.calls.map(([c]) => c.relativePath)).toEqual([
      'photos/cover.webp',
      'photos/cover (2).webp',
    ])
  })

  it('keeps the bytes of the first of two uploads with one name', async () => {
    const upload = async (r: number) =>
      saveToCharacterGallery({ characterId: 'c', data: await png(r), filename: 'IMG_0001.png', mimeType: 'image/png', repos })
    await upload(200)
    const [first] = albumRows()
    await upload(10)

    expect(albumRows()).toHaveLength(2)
    expect(db.prepare('SELECT COUNT(*) n FROM doc_mount_blobs WHERE sha256 = ?').get(first.sha256)).toEqual({ n: 1 })
  })

  it('still refuses the same stored picture twice', async () => {
    const one = await putPng(STORE_A, await png(200))
    await saveLinkToCharacterGallery({ characterId: 'c', sourceLinkId: one.link.id, repos })

    await expect(saveLinkToCharacterGallery({ characterId: 'c', sourceLinkId: one.link.id, repos })).rejects.toThrow(
      "Image already in Olive's photo album at photos/cover.webp",
    )
  })
})

describe('an album holds a picture once, whatever form it is handed in', () => {
  const albumSaves: Array<[string, (linkId: string) => Promise<{ relativePath: string; sha256: string; linkId: string }>]> = [
    ['a character album', (sourceLinkId) => saveLinkToCharacterGallery({ characterId: 'c', sourceLinkId, repos })],
    ['any store album', (fileId) =>
      saveImageToAlbum({ mountPointId: VAULT, fileId, attribution: { name: 'Olive', id: 'c', role: 'character' } })],
    ['the user gallery', (linkId) => saveToUserGallery({ linkId, userId: 'u', repos } as never)],
  ]

  beforeEach(() => {
    jest.mocked(requireUserUploadsStore).mockResolvedValue({ mountPointId: VAULT } as never)
  })

  it.each(albumSaves)('%s refuses an unconverted PNG it already holds, and names the file as stored', async (_name, save) => {
    const source = await putPng(STORE_A, await png(200), { asIs: true })

    const saved = await save(source.link.id)

    await expect(save(source.link.id)).rejects.toThrow(/already/)
    const rows = albumRows()
    expect(rows).toHaveLength(1)
    expect(rows[0].storedMimeType).toBe('image/webp')
    expect(rows[0].relativePath).toMatch(/\.webp$/)
    expect(saved).toMatchObject({ linkId: rows[0].id, relativePath: rows[0].relativePath, sha256: rows[0].sha256 })
    // Search and the "document written" event name that file too.
    expect(jest.mocked(chunkAndInsertExtractedText).mock.calls.map(([c]) => c.relativePath)).toEqual([rows[0].relativePath])
    expect(emitDocumentWritten).toHaveBeenCalledWith({ mountPointId: VAULT, relativePath: rows[0].relativePath })
  })

  it.each(albumSaves)('%s takes the next free name when a file arrives at the one it picked (S8.P3)', async (_name, save) => {
    const source = await putPng(STORE_A, await png(200))
    const links = repos.docMountFileLinks
    const link = links.linkBlobContent.bind(links)
    let taken = ''
    const spy = jest.spyOn(links, 'linkBlobContent').mockImplementationOnce(async (input: any) => {
      // Written by a writer that claims no name: an upload to that very path.
      taken = input.relativePath
      await link({ ...input, description: 'somebody else', data: await png(10), extractedText: null, createOnly: undefined })
      return link(input)
    })

    const saved = await save(source.link.id)
    spy.mockRestore()

    expect(saved.relativePath).not.toBe(taken)
    expect(albumRows().map((r) => [r.relativePath, r.description === 'somebody else']).sort()).toEqual(
      [[taken, true], [saved.relativePath, false]].sort(),
    )
  })

  it('refuses the same PNG uploaded twice', async () => {
    const upload = async () =>
      saveToCharacterGallery({ characterId: 'c', data: await png(200), filename: 'cover.png', mimeType: 'image/png', repos })
    await upload()

    await expect(upload()).rejects.toThrow("Image already in Olive's photo album at photos/cover.webp")
    expect(albumRows()).toHaveLength(1)
  })

  it('refuses a picture the album holds unconverted (a synced or restored copy)', async () => {
    const data = await png(200)
    await repos.docMountFileLinks.linkBlobContent({
      mountPointId: VAULT, relativePath: 'photos/old.png', fileName: 'old.png', folderId: null, originalFileName: 'old.png',
      originalMimeType: 'image/png', storedMimeType: 'image/png', sha256: 'recomputed', data, normalizeImages: false,
    })

    await expect(
      saveToCharacterGallery({ characterId: 'c', data, filename: 'cover.png', mimeType: 'image/png', repos }),
    ).rejects.toThrow("Image already in Olive's photo album at photos/old.png")
  })
})

it('L345: a picture is not saved a second time when what the album holds could not be read', async () => {
  const source = await putPng(STORE_A, await png(200))
  const save = () => saveImageToAlbum({ mountPointId: VAULT, fileId: source.link.id, attribution: { name: 'Olive', id: 'c', role: 'character' } })
  await save()
  // The list of the store's links, once, fails as the driver fails.
  const prepare = db.prepare.bind(db)
  let failures = 1
  db.prepare = (sql: string) => {
    if (failures > 0 && /WHERE l\."?mountPointId"? = \?\s*(ORDER BY[^=]*)?$/.test(sql.trim())) {
      failures -= 1
      throw sqliteError('SQLITE_IOERR_READ')
    }
    return prepare(sql)
  }

  await expect(save()).rejects.toMatchObject({ code: 'READ_FAILED', cause: { code: 'SQLITE_IOERR_READ' } })
  expect(failures).toBe(0)
  expect(albumRows()).toHaveLength(1)
  await expect(save()).rejects.toMatchObject({ code: 'ALREADY_SAVED' })
})

describe('two album saves at once (#963)', () => {
  const paths = () => albumRows().map((r) => r.relativePath)
  const blobCount = () => (db.prepare('SELECT COUNT(*) n FROM doc_mount_blobs').get() as { n: number }).n
  const upload = (data: Buffer) =>
    saveToCharacterGallery({ characterId: 'c', data, filename: 'cover.png', mimeType: 'image/png', repos })

  /**
   * Hold each link write a while. The conversion before it takes a varying
   * time, and both saves must have asked their questions before either writes.
   */
  const slowLinkWrites = () => {
    const link = repos.docMountFileLinks.linkBlobContent.bind(repos.docMountFileLinks)
    jest.spyOn(repos.docMountFileLinks, 'linkBlobContent').mockImplementation(async (input) => {
      await new Promise((resolve) => setTimeout(resolve, 150))
      return link(input)
    })
  }

  beforeEach(() => {
    jest.mocked(requireUserUploadsStore).mockResolvedValue({ mountPointId: VAULT } as never)
  })
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('keeps both of two uploads with one name', async () => {
    const [a, b] = [await png(200), await png(10)]
    slowLinkWrites()

    const saved = await Promise.all([upload(a), upload(b)])

    expect(paths()).toEqual(['photos/cover (2).webp', 'photos/cover.webp'])
    expect(new Set(saved.map((s) => s.linkId)).size).toBe(2)
    expect(new Set(albumRows().map((r) => r.sha256))).toEqual(new Set(saved.map((s) => s.sha256)))
    expect(blobCount()).toBe(2)
  })

  it.each<[string, (linkId: string) => Promise<{ linkId: string; relativePath: string }>]>([
    ['any store album', (fileId) =>
      saveImageToAlbum({ mountPointId: VAULT, fileId, caption: 'Harbour', attribution: { name: 'Olive', id: 'c', role: 'character' } })],
    ['the user gallery', (linkId) => saveToUserGallery({ linkId, caption: 'Harbour', userId: 'u', repos } as never)],
  ])('keeps both pictures saved to %s in one millisecond', async (_name, save) => {
    const one = await putPng(STORE_A, await png(200))
    const two = await putPng(STORE_B, await png(10))
    slowLinkWrites()
    // These saves are named from the time.
    jest.spyOn(Date.prototype, 'toISOString').mockReturnValue('2026-03-04T05:06:07.008Z')

    const saved = await Promise.all([save(one.link.id), save(two.link.id)])

    expect(albumRows()).toHaveLength(2)
    expect(new Set(saved.map((s) => s.linkId)).size).toBe(2)
    expect(paths()).toEqual(expect.arrayContaining(saved.map((s) => s.relativePath)))
    expect(paths().filter((p) => p.endsWith(' (2).webp'))).toHaveLength(1)
  })

  it('files one picture once, and refuses the other save', async () => {
    const data = await png(200)
    slowLinkWrites()

    const results = await Promise.allSettled([upload(data), upload(data)])

    expect(paths()).toEqual(['photos/cover.webp'])
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    const refused = results.find((r): r is PromiseRejectedResult => r.status === 'rejected')
    expect(refused?.reason.message).toBe("Image already in Olive's photo album at photos/cover.webp")
  })

  it('gives the name back when a save fails', async () => {
    const data = await png(200)
    jest.spyOn(repos.docMountFileLinks, 'linkBlobContent').mockRejectedValueOnce(new Error('disk full'))

    await expect(upload(data)).rejects.toThrow('disk full')
    await expect(upload(data)).resolves.toMatchObject({ relativePath: 'photos/cover.webp' })
  })
})

describe('a picture kept from an autonomous room (#1072)', () => {
  const keep = (fileId: string) =>
    saveImageToAlbumInParent({ mountPointId: VAULT, fileId, idFromText: true, attribution: { name: 'Olive', id: 'c', role: 'character' } })

  let source: { link: { id: string } }

  /** What the job child gets of a buffered link write, and the parent's real one behind the RPC. */
  beforeEach(async () => {
    source = await putPng(STORE_A, await png(200))
    const parentRepos = repos
    const childRepos = {
      ...repos,
      docMountFileLinks: Object.assign(Object.create(repos.docMountFileLinks), { linkBlobContent: async () => undefined }),
    }
    const beChild = () => {
      process.env.QUILLTAP_JOB_CHILD = '1'
      jest.mocked(getRepositories).mockReturnValue(childRepos)
    }
    const beParent = () => {
      delete process.env.QUILLTAP_JOB_CHILD
      jest.mocked(getRepositories).mockReturnValue(parentRepos)
    }
    jest.mocked(callHost).mockImplementation(async (method, ...args) => {
      beParent()
      try {
        const res = await dispatchHostRpcUnsafe({ type: 'host-rpc', requestId: 'r', method, args: structuredClone(args) })
        if (!res.ok) throw new Error(res.error?.message)
        return structuredClone(res.result) as never
      } finally {
        beChild()
      }
    })
    beChild()
  })
  afterEach(() => {
    delete process.env.QUILLTAP_JOB_CHILD
  })

  it('reports the real link, indexes its text, and refuses a second save in the same turn', async () => {
    const saved = await keep(source.link.id)

    const rows = albumRows()
    expect(rows).toHaveLength(1)
    expect(saved).toMatchObject({ linkId: rows[0].id, relativePath: rows[0].relativePath, sha256: rows[0].sha256 })
    expect(jest.mocked(chunkAndInsertExtractedText).mock.calls.map(([c]) => c.linkId)).toEqual([rows[0].id])

    await expect(keep(source.link.id)).rejects.toMatchObject({
      code: 'ALREADY_SAVED',
      existingRelativePath: rows[0].relativePath,
      existingCreatedAt: expect.any(String),
    })
    expect(albumRows()).toHaveLength(1)
  })
})

describe('describing an upload', () => {
  const describeUpload = (linkId: string) => {
    jest.mocked(generateImageDescription).mockResolvedValue({
      type: 'image_description',
      imageDescription: 'A flat reddish rectangle.',
    } as never)
    return autoDescribeChatImageAttachment({ linkId, userId: 'u', repos, chatId: 'chat' })
  }
  const descriptionOf = (linkId: string) =>
    (db.prepare('SELECT description FROM doc_mount_file_links WHERE id = ?').get(linkId) as { description: string }).description

  it('leaves the caption on another copy of the picture, and describes the copies without one', async () => {
    const bytes = await png(77)
    const captioned = await putPng(STORE_A, bytes, { description: 'Map of the old town' })
    const upload = await putPng(STORE_B, bytes)
    expect(captioned.file.id).toBe(upload.file.id)

    const result = await describeUpload(upload.link.id)

    expect(descriptionOf(captioned.link.id)).toBe('Map of the old town')
    expect(descriptionOf(upload.link.id)).toBe('A flat reddish rectangle.')
    expect(result.linksUpdated).toBe(1)
  })

  it('leaves a caption typed on the upload itself while it was being described', async () => {
    const upload = await putPng(STORE_B, await png(77))
    jest.mocked(generateImageDescription).mockImplementation(async () => {
      await repos.docMountFileLinks.update(upload.link.id, { description: 'Typed meanwhile' })
      return { type: 'image_description', imageDescription: 'A flat reddish rectangle.' } as never
    })

    const result = await autoDescribeChatImageAttachment({ linkId: upload.link.id, userId: 'u', repos, chatId: 'chat' })

    expect(descriptionOf(upload.link.id)).toBe('Typed meanwhile')
    expect(result.linksUpdated).toBe(0)
  })
})
