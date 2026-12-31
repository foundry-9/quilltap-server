import { beforeEach, describe, expect, it } from '@jest/globals'

jest.mock('@/lib/logger', () => ({
  logger: {
    child: jest.fn().mockReturnValue({
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
    }),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}))

jest.mock('@/lib/file-storage/character-vault-bridge', () => ({
  getCharacterVaultStore: jest.fn(),
}))

jest.mock('@/lib/mount-index/folder-paths', () => ({
  ensureFolderPath: jest.fn(),
  assertRoomInStore: jest.fn(),
}))

jest.mock('@/lib/mount-index/db-store-events', () => ({
  emitDocumentWritten: jest.fn(),
}))

jest.mock('@/lib/mount-index/mount-chunk-cache', () => ({
  invalidateMountPoint: jest.fn(),
}))

jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  enqueueEmbeddingJobsForMountPoint: jest.fn().mockResolvedValue(undefined),
}))

jest.mock('@/lib/file-storage/bridge-path-helpers', () => ({
  resolveUniqueRelativePath: jest.fn(),
}))

// Asked of a real store in album-saves-real-store.integration.test.ts.
jest.mock('@/lib/mount-index/store-write-guard', () => ({ guardStoreWriteById: jest.fn() }))

// The store kept in the database: a free path is all there is to settle.
jest.mock('@/lib/mount-index/store-file', () => ({
  reserveNewUploadPath: jest.requireActual('@/lib/mount-index/unique-path-reservation').reserveUniquePath,
}))

jest.mock('@/lib/photos/chunk-extracted-text', () => ({
  chunkAndInsertExtractedText: jest.fn().mockResolvedValue({ chunksCreated: 1, plainTextLength: 10 }),
}))

jest.mock('@/lib/photos/photo-link-summary', () => ({
  getPhotoLinkSummaryBySha256: jest.fn().mockResolvedValue({ sha256: 'x', linkers: [] }),
  readPhotoLinkSummaryBySha256: jest.fn().mockResolvedValue({ sha256: 'x', linkers: [] }),
}))

jest.mock('@/lib/mount-index/read-file', () => ({
  readMountFileBytes: jest.fn(),
}))

import { getCharacterVaultStore } from '@/lib/file-storage/character-vault-bridge'
import { readMountFileBytes } from '@/lib/mount-index/read-file'
import { ensureFolderPath } from '@/lib/mount-index/folder-paths'
import { resolveUniqueRelativePath } from '@/lib/file-storage/bridge-path-helpers'
import { saveFileToCharacterGallery, saveLinkToCharacterGallery } from '@/lib/photos/character-gallery-service'
import { chunkAndInsertExtractedText } from '@/lib/photos/chunk-extracted-text'

const mockGetCharacterVaultStore = getCharacterVaultStore as jest.Mock
const mockEnsureFolderPath = ensureFolderPath as jest.Mock
const mockResolveUniqueRelativePath = resolveUniqueRelativePath as jest.Mock

function makeRepos() {
  return {
    characters: {
      findByIdRaw: jest.fn().mockResolvedValue({ id: 'char-1', name: 'Friday' }),
    },
    docMountFileLinks: {
      findByIdWithContent: jest.fn(),
      linkBlobContent: jest.fn(),
    },
    docMountBlobs: {
      readDataByFileId: jest.fn(),
    },
    docMountPoints: {
      refreshStats: jest.fn().mockResolvedValue(undefined),
    },
  }
}

describe('saveLinkToCharacterGallery', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockGetCharacterVaultStore.mockResolvedValue({ mountPointId: 'mp-char-1' })
    mockEnsureFolderPath.mockResolvedValue('folder-photos')
    mockResolveUniqueRelativePath.mockImplementation(async (_mountPointId: string, rel: string) => rel)
  })

  it('copies bytes from source link and writes a new photos/ link in target character vault', async () => {
    const repos = makeRepos()
    repos.docMountFileLinks.findByIdWithContent.mockResolvedValue({
      id: 'source-link-1',
      fileId: 'file-1',
      mountPointId: 'mp-source',
      relativePath: 'photos/old.webp',
      fileName: 'old.webp',
      originalFileName: 'source.webp',
      originalMimeType: 'image/webp',
    })
    // The one reader of a stored file's bytes, whether the store keeps it as a
    // blob or (an SVG) as a document.
    jest.mocked(readMountFileBytes).mockResolvedValue({ bytes: Buffer.from('image-bytes') } as never)
    repos.docMountFileLinks.linkBlobContent.mockResolvedValue({
      link: {
        id: 'new-link-1',
        relativePath: 'photos/source.webp',
        sha256: 'c'.repeat(64),
      },
    })

    const out = await saveLinkToCharacterGallery({
      characterId: 'char-1',
      sourceLinkId: 'source-link-1',
      caption: 'kept from vault',
      tags: ['memory'],
      repos: repos as any,
    })

    expect(repos.docMountFileLinks.findByIdWithContent).toHaveBeenCalledWith('source-link-1')
    expect(readMountFileBytes).toHaveBeenCalledWith('mp-source', 'photos/old.webp')
    expect(repos.docMountFileLinks.linkBlobContent).toHaveBeenCalledWith(
      expect.objectContaining({
        mountPointId: 'mp-char-1',
        originalFileName: 'source.webp',
        originalMimeType: 'image/webp',
      }),
    )

    const linkBlobArg = repos.docMountFileLinks.linkBlobContent.mock.calls[0][0]
    expect(linkBlobArg.relativePath).toMatch(/^photos\//)
    expect(out.linkId).toBe('new-link-1')
    expect(out.mountPointId).toBe('mp-char-1')
    expect(out.relativePath).toMatch(/^photos\//)
    // The new link's text is chunked under the indexing lock of its own path.
    expect(chunkAndInsertExtractedText).toHaveBeenCalledWith(expect.objectContaining({
      linkId: 'new-link-1',
      mountPointId: 'mp-char-1',
      relativePath: linkBlobArg.relativePath,
    }))
  })

  it('rejects missing source link', async () => {
    const repos = makeRepos()
    repos.docMountFileLinks.findByIdWithContent.mockResolvedValue(null)

    await expect(
      saveLinkToCharacterGallery({
        characterId: 'char-1',
        sourceLinkId: 'missing-link',
        repos: repos as any,
      }),
    ).rejects.toThrow('Image link not found: missing-link')
  })
})

describe('saveFileToCharacterGallery (refactor 4.17 Phase 8 part 2: by link, no files row)', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockGetCharacterVaultStore.mockResolvedValue({ mountPointId: 'mp-char-1' })
    mockEnsureFolderPath.mockResolvedValue('folder-photos')
    mockResolveUniqueRelativePath.mockImplementation(async (_mountPointId: string, rel: string) => rel)
  })

  function reposWith(link: Record<string, unknown> | null, meta: Record<string, unknown> | null) {
    const repos = makeRepos() as ReturnType<typeof makeRepos> & Record<string, unknown>
    Object.assign(repos.docMountFileLinks, {
      findByIdsWithContent: jest.fn(async () => (link ? [link] : [])),
    })
    repos.docMountLinkMeta = { findByLinkIds: jest.fn(async () => (meta ? new Map([['preview-link', meta]]) : new Map())) }
    repos.docMountFileLinks.linkBlobContent.mockResolvedValue({ link: { id: 'album-link', relativePath: 'photos/preview.webp', sha256: 'c'.repeat(64) } })
    return repos
  }

  const PREVIEW_LINK = {
    id: 'preview-link',
    fileId: 'content-1',
    mountPointId: 'mp-char-1',
    relativePath: 'images/history/preview.webp',
    fileName: 'preview.webp',
    originalFileName: 'preview.png',
    originalMimeType: 'image/png',
    sha256: 'b'.repeat(64),
  }

  it('reads the picture from its link and files it in photos/', async () => {
    jest.mocked(readMountFileBytes).mockResolvedValue({ bytes: Buffer.from('preview-bytes') } as never)
    const repos = reposWith(PREVIEW_LINK, { linkId: 'preview-link', category: 'IMAGE', source: 'GENERATED', tags: [] })

    const out = await saveFileToCharacterGallery({ characterId: 'char-1', linkId: 'preview-link', repos: repos as any })

    expect(out.linkId).toBe('album-link')
    expect(readMountFileBytes).toHaveBeenCalledWith('mp-char-1', 'images/history/preview.webp')
    expect(repos.docMountFileLinks.linkBlobContent).toHaveBeenCalledWith(
      expect.objectContaining({ mountPointId: 'mp-char-1', originalFileName: 'preview.png', originalMimeType: 'image/webp' }),
    )
  })

  it('refuses an id that names no link, and a file that is not an image', async () => {
    await expect(
      saveFileToCharacterGallery({ characterId: 'char-1', linkId: 'nothing', repos: reposWith(null, null) as any }),
    ).rejects.toThrow('Image not found: nothing')

    const doc = { ...PREVIEW_LINK, fileName: 'notes.pdf', relativePath: 'notes.pdf', originalMimeType: 'application/pdf' }
    await expect(
      saveFileToCharacterGallery({
        characterId: 'char-1',
        linkId: 'preview-link',
        repos: reposWith(doc, { linkId: 'preview-link', category: 'DOCUMENT', source: 'UPLOADED', tags: [] }) as any,
      }),
    ).rejects.toThrow('is not an image')
  })
})
