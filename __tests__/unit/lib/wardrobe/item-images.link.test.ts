/**
 * Wardrobe item pictures — adding one through the shared generated-file row,
 * and linking a picture another item already has (Import from image uploads
 * its photograph once and links it to every other piece).
 */

jest.mock('@/lib/wardrobe/location', () => ({
  resolveWardrobeLocation: jest.fn(),
}))

const mockWriteImage = jest.fn()
jest.mock('@/lib/file-storage/wardrobe-image-bridge', () => ({
  writeWardrobeItemImage: (...args: unknown[]) => mockWriteImage(...args),
  deleteWardrobeItemImageLink: jest.fn(),
}))

const mockReadBytes = jest.fn()
jest.mock('@/lib/mount-index/read-file', () => ({
  readMountFileBytes: (...args: unknown[]) => mockReadBytes(...args),
}))

import {
  UnlinkableWardrobeImageError,
  addWardrobeItemImage,
  linkWardrobeItemImage,
  type WardrobeItemHome,
} from '@/lib/wardrobe/item-images'
import { makeItemPictureRepos, type FakePicture } from '../../../helpers/item-picture-repos'

const SHA = 'b'.repeat(64)

function makeHome(itemId: string): WardrobeItemHome {
  return {
    scope: 'character',
    characterId: 'char-1',
    item: { id: itemId, title: 'Opera coat', imageFileId: null },
    containerItems: [],
    resolveMount: jest.fn(async () => 'vault-1'),
    update: jest.fn(async (patch: object) => ({ id: itemId, title: 'Opera coat', ...patch })),
  } as unknown as WardrobeItemHome
}

/** The repositories over the source picture's link and meta (none when null). */
function makeRepos(source: FakePicture | null = null) {
  return makeItemPictureRepos(source ? [source] : []).repos
}

beforeEach(() => {
  jest.clearAllMocks()
  mockWriteImage.mockImplementation(async (input: { mountPointId: string }) => ({
    storageKey: `mount-blob:${input.mountPointId}:blob-1`,
    linkId: 'link-1',
    blobId: 'blob-1',
    relativePath: 'Wardrobe/images/item-2/20261009-120000-imported.webp',
    leafName: '20261009-120000-imported.webp',
    storedMimeType: 'image/webp',
    sha256: SHA,
    sizeBytes: 42,
  }))
})

describe('addWardrobeItemImage', () => {
  it('writes a files row with the stored type and no label (bug 132)', async () => {
    const repos = makeRepos()
    const home = makeHome('item-1')
    const { file } = await addWardrobeItemImage(repos as never, home, {
      userId: 'user-1',
      kind: 'generated',
      content: Buffer.from('x'),
      contentType: 'image/webp',
      width: 800,
      height: 1200,
      generationPrompt: 'the prompt',
    })

    expect(repos.files.create).toHaveBeenCalledWith(
      expect.objectContaining({
        originalFilename: '20261009-120000-imported.webp',
        mimeType: 'image/webp',
        size: 42,
        width: 800,
        height: 1200,
        linkedTo: ['item-1'],
        tags: ['item-1'],
        source: 'GENERATED',
        category: 'IMAGE',
        generationPrompt: 'the prompt',
        description: null,
        storageKey: 'mount-blob:vault-1:blob-1',
      }),
      expect.objectContaining({ id: expect.any(String) }),
    )
    // The item binds the bridge's link id, not the row's (refactor 4.17).
    expect(home.update).toHaveBeenCalledWith({ imageFileId: 'link-1' })
    expect(home.update).not.toHaveBeenCalledWith({ imageFileId: file.id })
  })
})

describe('linkWardrobeItemImage', () => {
  it('re-links the source picture\'s bytes server-side and makes the new picture current', async () => {
    // The source picture is a link with its meta; it is read by its link id.
    const source: FakePicture = {
      linkId: 'link-src',
      subjects: ['item-1'],
      createdAt: '2026-10-01T00:00:00.000Z',
      mountPointId: 'vault-1',
      fileName: 'photo.webp',
      meta: { source: 'IMPORTED', width: 640, height: 480 },
      row: { id: 'file-src', via: 'recorded' },
    }
    const repos = makeRepos(source)
    mockReadBytes.mockResolvedValue({ bytes: Buffer.from('photo-bytes'), mimeType: 'image/webp', sha256: SHA, sizeBytes: 11, fileType: 'blob' })
    const home = makeHome('item-2')

    const { file } = await linkWardrobeItemImage(repos as never, home, { userId: 'user-1', sourceFileId: 'link-src' })

    expect(mockReadBytes).toHaveBeenCalledWith('vault-1', 'Wardrobe/images/item-1/photo.webp')
    // Its provenance comes from the link meta, not a `files` row.
    expect(repos.files.findByIdOrMountLinkId).not.toHaveBeenCalled()
    expect(mockWriteImage).toHaveBeenCalledWith(expect.objectContaining({
      mountPointId: 'vault-1',
      itemId: 'item-2',
      kind: 'imported',
      content: Buffer.from('photo-bytes'),
      contentType: 'image/webp',
    }))
    expect(repos.files.create).toHaveBeenCalledWith(
      expect.objectContaining({ linkedTo: ['item-2'], source: 'IMPORTED', width: 640, height: 480 }),
      expect.anything(),
    )
    expect(file.id).not.toBe('file-src')
    // The new picture is current by its own link (refactor 4.17).
    expect(home.update).toHaveBeenCalledWith({ imageFileId: 'link-1' })
  })

  it('refuses a source that is not a stored picture', async () => {
    const home = makeHome('item-2')
    await expect(
      linkWardrobeItemImage(makeRepos(null) as never, home, { userId: 'user-1', sourceFileId: 'gone' }),
    ).rejects.toBeInstanceOf(UnlinkableWardrobeImageError)

    const notAPicture: FakePicture = { linkId: 'link-doc', subjects: ['item-1'], createdAt: '2026-10-01T00:00:00.000Z', meta: { category: 'DOCUMENT' } }
    await expect(
      linkWardrobeItemImage(makeRepos(notAPicture) as never, home, { userId: 'user-1', sourceFileId: 'link-doc' }),
    ).rejects.toBeInstanceOf(UnlinkableWardrobeImageError)

    // A link Quilltap recorded nothing about (no meta) is not a stored picture either.
    const noMeta: FakePicture = { linkId: 'link-bare', subjects: ['item-1'], createdAt: '2026-10-01T00:00:00.000Z', meta: null }
    await expect(
      linkWardrobeItemImage(makeRepos(noMeta) as never, home, { userId: 'user-1', sourceFileId: 'link-bare' }),
    ).rejects.toBeInstanceOf(UnlinkableWardrobeImageError)
    expect(mockWriteImage).not.toHaveBeenCalled()
  })
})
