/**
 * Wardrobe item pictures (lib/wardrobe/item-images.ts): history, the
 * current-picture pointer, deletion with promotion, and the lifecycle hooks
 * the delete and transfer routes call.
 *
 * The history is read from the links filed for the item and their meta
 * (refactor 4.17 Phase 8), over the in-memory fake in
 * `__tests__/helpers/item-picture-repos.ts`; the `files` rows behind the
 * pictures are still deleted, repointed and copied beside the links.
 */

import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import type { WardrobeItem } from '@/lib/schemas/wardrobe.types'
import { makeItemPictureRepos, type FakePicture } from '../../../helpers/item-picture-repos'

jest.mock('@/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}))

jest.mock('@/lib/instance-settings', () => ({
  getGeneralMountPointId: jest.fn(async () => 'general-mount'),
}))

jest.mock('@/lib/wardrobe/vault-writes', () => ({
  resolveWardrobeMount: jest.fn(),
  updateMountWardrobeItem: jest.fn(),
}))

const mockWriteImage = jest.fn<(...args: any[]) => Promise<any>>()
const mockDeleteLink = jest.fn<(...args: any[]) => Promise<boolean>>()
jest.mock('@/lib/file-storage/wardrobe-image-bridge', () => ({
  writeWardrobeItemImage: (...args: unknown[]) => mockWriteImage(...args),
  deleteWardrobeItemImageLink: (...args: unknown[]) => mockDeleteLink(...args),
}))

// A link's bytes are `bytes:<mount>:<path>`.
const mockReadBytes = jest.fn<(...args: any[]) => Promise<any>>()
jest.mock('@/lib/mount-index/read-file', () => ({
  readMountFileBytes: (...args: unknown[]) => mockReadBytes(...args),
}))

jest.mock('@/lib/wardrobe/location', () => ({
  resolveWardrobeLocation: jest.fn(),
}))

const {
  addWardrobeItemImage,
  assertItemImageChoice,
  carryItemImages,
  cleanupItemImages,
  commitMovedImages,
  deleteWardrobeItemImage,
  discardMovedImages,
  dropSourceImageLinks,
  ForeignWardrobeImageError,
  listWardrobeItemImages,
  setCurrentWardrobeItemImage,
} = require('@/lib/wardrobe/item-images') as typeof import('@/lib/wardrobe/item-images')

const ITEM_ID = 'item-1'

/**
 * One of the item's pictures: link `link-<x>` for row `file-<x>`, stored as
 * `file-<x>.webp`. The row is known only by its alias (the normal case for a
 * picture made before 4.17), so a retired row id still names it.
 */
function pic(rowId: string, createdAt: string, extra: Partial<FakePicture> = {}): FakePicture {
  return {
    linkId: `link-${rowId.replace('file-', '')}`,
    subjects: [ITEM_ID],
    createdAt,
    fileName: `${rowId}.webp`,
    meta: { generationPrompt: `prompt for ${rowId}` },
    row: { id: rowId, via: 'alias' },
    ...extra,
  }
}

const oldest = pic('file-a', '2026-01-01T00:00:00.000Z')
const middle = pic('file-b', '2026-02-01T00:00:00.000Z')
const newest = pic('file-c', '2026-03-01T00:00:00.000Z')

let repos: any
let fake: ReturnType<typeof makeItemPictureRepos>

/** The fake over these pictures, with the bridge's link delete dropping from it. */
function useFake(pictures: FakePicture[]) {
  fake = makeItemPictureRepos(pictures)
  repos = fake.repos
  mockDeleteLink.mockImplementation(async (mountPointId: string, itemId: string, leafName: string, folder?: string) =>
    fake.dropLinkAt(mountPointId, itemId, leafName, folder))
}

function makeHome(imageFileId: string | null) {
  return {
    scope: 'character' as const,
    characterId: 'char-1',
    item: { id: ITEM_ID, title: 'Opera coat', imageFileId } as WardrobeItem,
    containerItems: [],
    resolveMount: jest.fn(async () => 'vault-src'),
    update: jest.fn(async (patch: Partial<WardrobeItem>) => ({ id: ITEM_ID, ...patch }) as WardrobeItem),
  }
}

beforeEach(() => {
  jest.clearAllMocks()
  useFake([
    middle,
    oldest,
    // A non-image file filed for the item must never count as one of its pictures.
    pic('file-doc', '2026-04-01T00:00:00.000Z', { meta: { category: 'DOCUMENT' } }),
    newest,
    // A chat avatar drawn while a disguise was worn is filed for the
    // disguise's id; it is an avatar roll, never the item's picture (#439).
    pic('file-avatar', '2026-04-02T00:00:00.000Z', { meta: { generationKey: 'avatar-cache-key' } }),
  ])
  mockReadBytes.mockImplementation(async (mountPointId: string, relativePath: string) => ({
    bytes: Buffer.from(`bytes:${mountPointId}:${relativePath}`),
    mimeType: 'image/webp',
    sha256: 'sha',
    sizeBytes: 10,
    fileType: 'blob',
  }))
  mockWriteImage.mockImplementation(async (input: any) => ({
    storageKey: `mount-blob:${input.mountPointId}:blob-dest-${input.leafName ?? 'new'}`,
    // Each write mints its own link.
    linkId: `link-${input.leafName ?? 'new'}`,
    blobId: `blob-dest-${input.leafName ?? 'new'}`,
    relativePath: `Wardrobe/images/${input.itemId}/${input.leafName ?? 'new.webp'}`,
    leafName: input.leafName ?? '20261007-120000-generated.webp',
    storedMimeType: 'image/webp',
    sha256: 'sha-new',
    sizeBytes: 42,
  }))
})

describe('history', () => {
  it('lists IMAGE files only, newest first, by link id, from the link meta', async () => {
    const images = await listWardrobeItemImages(repos, ITEM_ID)
    expect(images.map((f) => f.linkId)).toEqual(['link-c', 'link-b', 'link-a'])
    expect(images[0].meta.generationPrompt).toBe('prompt for file-c')
    // No `files` row is read to list them.
    expect(repos.files.findByIdOrMountLinkId).not.toHaveBeenCalled()
  })

  it('assertItemImageChoice accepts null and an own link id, refuses a foreign file and a row id that is not a link (Phase 5)', async () => {
    await expect(assertItemImageChoice(repos, ITEM_ID, 'link-b')).resolves.toBeUndefined()
    // `file-b` is one of the item's pictures' row id: the choice would store
    // a `files.id`, which a stored reference never is.
    await expect(assertItemImageChoice(repos, ITEM_ID, 'file-b')).rejects.toBeInstanceOf(ForeignWardrobeImageError)
    await expect(assertItemImageChoice(repos, ITEM_ID, null)).resolves.toBeUndefined()
    await expect(assertItemImageChoice(repos, ITEM_ID, undefined)).resolves.toBeUndefined()
    await expect(assertItemImageChoice(repos, ITEM_ID, 'file-elsewhere')).rejects.toBeInstanceOf(ForeignWardrobeImageError)
    // A non-image file filed for the item is not a picture either.
    await expect(assertItemImageChoice(repos, ITEM_ID, 'link-doc')).rejects.toBeInstanceOf(ForeignWardrobeImageError)
    // Nor is a chat avatar filed for it.
    await expect(assertItemImageChoice(repos, ITEM_ID, 'link-avatar')).rejects.toBeInstanceOf(ForeignWardrobeImageError)
  })
})

describe('history from link meta (refactor 4.17 Phase 8)', () => {
  it('leaves out a link filed for the item that has no meta', async () => {
    useFake([oldest, pic('file-x', '2026-05-01T00:00:00.000Z', { meta: null })])
    expect((await listWardrobeItemImages(repos, ITEM_ID)).map((p) => p.linkId)).toEqual(['link-a'])
  })

  it('lists a picture whose files row is gone (its link and meta stand), and removes its link without one', async () => {
    useFake([{ ...oldest, row: null }])
    const images = await listWardrobeItemImages(repos, ITEM_ID)
    expect(images.map((p) => p.linkId)).toEqual(['link-a'])
    const home = makeHome('link-a')
    expect(await deleteWardrobeItemImage(repos, home as any, 'link-a')).toBeNull()
    expect(mockDeleteLink).toHaveBeenCalledWith('vault-src', ITEM_ID, 'file-a.webp')
    expect(repos.files.delete).not.toHaveBeenCalled()
  })

  it("finds a picture's alias-only row before its link goes", async () => {
    useFake([oldest])
    await deleteWardrobeItemImage(repos, makeHome(null) as any, 'link-a')
    expect(repos.docMountLinkAliases.findLegacyFileIdsByLinkId).toHaveBeenCalledWith('link-a')
    expect(repos.files.delete).toHaveBeenCalledWith('file-a')
  })
})

describe('addWardrobeItemImage', () => {
  it('writes the bytes, creates a linked IMAGE row carrying the prompt, and makes it current', async () => {
    const home = makeHome(null)
    const { file: stored } = await addWardrobeItemImage(repos, home as any, {
      userId: 'user-1',
      kind: 'generated',
      content: Buffer.from('webp'),
      contentType: 'image/webp',
      generationPrompt: 'the prompt',
      generationModel: 'gpt-image-1',
    })

    expect(mockWriteImage).toHaveBeenCalledWith(expect.objectContaining({ mountPointId: 'vault-src', itemId: ITEM_ID, kind: 'generated' }))
    expect(repos.files.create).toHaveBeenCalledWith(
      expect.objectContaining({
        linkedTo: [ITEM_ID],
        category: 'IMAGE',
        source: 'GENERATED',
        generationPrompt: 'the prompt',
        generationModel: 'gpt-image-1',
        originalFilename: '20261007-120000-generated.webp',
        storageKey: 'mount-blob:vault-src:blob-dest-new',
        // The row records the link the bridge wrote (#401).
        mountLinkId: 'link-new',
      }),
      expect.objectContaining({ id: expect.any(String) }),
    )
    // The item binds the bridge's link id, never the `files` row's id
    // (refactor 4.17, Phase 3: the traced claim that `imageFileId` held a
    // `files.id`).
    expect(home.update).toHaveBeenCalledWith({ imageFileId: 'link-new' })
    expect(home.update).not.toHaveBeenCalledWith({ imageFileId: stored.id })
  })
})

describe('pictures named by either id (refactor 4.17, Phase 3)', () => {
  // The item names a picture by its link from 4.17; an item written before
  // then still names it by its row id, which reaches it through the alias.
  beforeEach(() => {
    useFake([oldest, middle])
  })

  it('accepts a hand-set choice by link id only (Phase 5); a row id is refused', async () => {
    await expect(assertItemImageChoice(repos, ITEM_ID, 'link-a')).resolves.toBeUndefined()
    await expect(assertItemImageChoice(repos, ITEM_ID, 'file-a')).rejects.toBeInstanceOf(ForeignWardrobeImageError)
    await expect(assertItemImageChoice(repos, ITEM_ID, 'link-elsewhere')).rejects.toBeInstanceOf(ForeignWardrobeImageError)
  })

  it('records the link id whichever id the picture was chosen by', async () => {
    const home = makeHome(null)
    expect(await setCurrentWardrobeItemImage(repos, home as any, 'file-a')).toBe('link-a')
    expect(home.update).toHaveBeenCalledWith({ imageFileId: 'link-a' })
  })

  it('deleting the current picture named by its old row id promotes the next by its link id', async () => {
    const home = makeHome('file-b')
    expect(await deleteWardrobeItemImage(repos, home as any, 'link-b')).toBe('link-a')
    expect(repos.files.delete).toHaveBeenCalledWith('file-b')
    expect(home.update).toHaveBeenCalledWith({ imageFileId: 'link-a' })
  })

  it('a transfer maps both of a picture\'s ids to its new link', async () => {
    const { fileIdMap } = await carryItemImages(repos, {
      mode: 'move',
      sourceItemId: ITEM_ID,
      destinationItemId: ITEM_ID,
      destinationMountPointId: 'vault-dest',
      userId: 'user-1',
    })
    expect(fileIdMap.get('file-a')).toBe('link-file-a.webp')
    expect(fileIdMap.get('link-a')).toBe('link-file-a.webp')
  })
})

describe('setCurrentWardrobeItemImage', () => {
  it('refuses a foreign file without writing', async () => {
    const home = makeHome('file-a')
    await expect(setCurrentWardrobeItemImage(repos, home as any, 'file-foreign')).rejects.toBeInstanceOf(ForeignWardrobeImageError)
    expect(home.update).not.toHaveBeenCalled()
  })

  it('points the item at one of its own pictures, by its link', async () => {
    useFake([middle, oldest])
    const home = makeHome('file-a')
    expect(await setCurrentWardrobeItemImage(repos, home as any, 'file-b')).toBe('link-b')
    expect(home.update).toHaveBeenCalledWith({ imageFileId: 'link-b' })
  })

  it('refuses a picture no link holds (refactor 4.17 Phase 5)', async () => {
    // The row's bytes are gone: no link, so no meta, so it is not one of the
    // item's pictures, and its row id names nothing.
    useFake([oldest])
    fake.state.pictures = []
    const home = makeHome(null)
    await expect(setCurrentWardrobeItemImage(repos, home as any, 'file-a')).rejects.toBeInstanceOf(ForeignWardrobeImageError)
    expect(home.update).not.toHaveBeenCalled()
  })
})

describe('deleteWardrobeItemImage', () => {
  it('deleting the current picture promotes the next-newest, by its link', async () => {
    // Rows that record their link (written from 4.17).
    useFake([newest, middle, oldest].map((p) => ({ ...p, row: { id: p.row!.id, via: 'recorded' as const } })))
    const home = makeHome('link-c')
    const current = await deleteWardrobeItemImage(repos, home as any, 'link-c')

    expect(current).toBe('link-b')
    expect(mockDeleteLink).toHaveBeenCalledWith('vault-src', ITEM_ID, 'file-c.webp')
    expect(repos.files.delete).toHaveBeenCalledWith('file-c')
    expect(home.update).toHaveBeenCalledWith({ imageFileId: 'link-b' })
  })

  it('deleting a non-current picture leaves the current one alone', async () => {
    const home = makeHome('file-c')
    const current = await deleteWardrobeItemImage(repos, home as any, 'file-a')
    expect(current).toBe('file-c')
    expect(home.update).not.toHaveBeenCalled()
  })

  it('deleting the last picture clears the pointer', async () => {
    useFake([oldest])
    const home = makeHome('file-a')
    expect(await deleteWardrobeItemImage(repos, home as any, 'file-a')).toBeNull()
    expect(home.update).toHaveBeenCalledWith({ imageFileId: null })
  })

  it('refuses a foreign file without deleting anything', async () => {
    const home = makeHome('file-c')
    await expect(deleteWardrobeItemImage(repos, home as any, 'file-foreign')).rejects.toBeInstanceOf(ForeignWardrobeImageError)
    expect(repos.files.delete).not.toHaveBeenCalled()
    expect(mockDeleteLink).not.toHaveBeenCalled()
  })

  it('refuses a tombstone before touching anything', async () => {
    const home = makeHome('file-c')
    const archived = new Error('archived')
    home.resolveMount.mockRejectedValue(archived)
    await expect(deleteWardrobeItemImage(repos, home as any, 'file-c')).rejects.toBe(archived)
    expect(repos.files.delete).not.toHaveBeenCalled()
    expect(mockDeleteLink).not.toHaveBeenCalled()
  })
})

describe('cleanupItemImages', () => {
  it('drops each picture\'s link and files row', async () => {
    await cleanupItemImages(repos, ITEM_ID, '[Test]', {})

    expect(mockDeleteLink).toHaveBeenCalledTimes(3)
    for (const f of [oldest, middle, newest]) {
      expect(mockDeleteLink).toHaveBeenCalledWith('vault-src', ITEM_ID, f.fileName)
      expect(repos.files.delete).toHaveBeenCalledWith(f.row!.id)
    }
    expect(repos.files.delete).not.toHaveBeenCalledWith('file-doc')
    // A chat avatar filed for the item keeps its row: old bubbles keep their face.
    expect(repos.files.delete).not.toHaveBeenCalledWith('file-avatar')
    expect(fake.state.pictures.map((p) => p.linkId)).toEqual(['link-doc', 'link-avatar'])
  })

  it('carries on past a picture that fails to go, and does not throw', async () => {
    mockDeleteLink.mockRejectedValueOnce(new Error('locked'))
    await expect(cleanupItemImages(repos, ITEM_ID, '[Test]', {})).resolves.toBeUndefined()
    expect(mockDeleteLink).toHaveBeenCalledTimes(3)
    // The first picture's row stays (its link could not go); the others are removed.
    expect(repos.files.delete).toHaveBeenCalledTimes(2)
  })

  it('logs rather than throws when the clean-up fails', async () => {
    repos.docMountLinkMeta.findLinksBySubjects.mockRejectedValue(new Error('db gone'))
    await expect(cleanupItemImages(repos, ITEM_ID, '[Test]', {})).resolves.toBeUndefined()
  })
})

describe('carryItemImages', () => {
  it('move: re-links each picture in the destination and defers the row repoints and source drops', async () => {
    const { fileIdMap, pendingMove } = await carryItemImages(repos, {
      mode: 'move',
      sourceItemId: ITEM_ID,
      destinationItemId: ITEM_ID,
      destinationMountPointId: 'vault-dest',
      userId: 'user-1',
    })

    expect(mockWriteImage).toHaveBeenCalledTimes(3)
    expect(mockWriteImage).toHaveBeenCalledWith(expect.objectContaining({
      mountPointId: 'vault-dest',
      itemId: ITEM_ID,
      leafName: 'file-a.webp',
      content: Buffer.from('bytes:vault-src:Wardrobe/images/item-1/file-a.webp'),
    }))
    // Nothing at the source changes yet: a transfer failing later leaves it whole.
    expect(repos.files.update).not.toHaveBeenCalled()
    expect(mockDeleteLink).not.toHaveBeenCalled()
    expect(repos.files.create).not.toHaveBeenCalled()
    // The landed item names each picture by its destination link (4.17).
    expect([...fileIdMap.entries()]).toEqual(
      expect.arrayContaining([['file-a', 'link-file-a.webp'], ['file-b', 'link-file-b.webp'], ['file-c', 'link-file-c.webp']]),
    )
    expect(pendingMove.repoints).toEqual(expect.arrayContaining([
      {
        fileId: 'file-a',
        storageKey: 'mount-blob:vault-dest:blob-dest-file-a.webp',
        // The destination link the row will own once it is repointed (#401).
        linkId: 'link-file-a.webp',
        // Where that link is, so an unfinished move can drop it.
        destinationLink: { mountPointId: 'vault-dest', leafName: 'file-a.webp' },
        sourceLink: { mountPointId: 'vault-src', leafName: 'file-a.webp' },
      },
    ]))
    expect(pendingMove.repoints).toHaveLength(3)
  })

  it('move within the same mount returns no source links to drop', async () => {
    const { pendingMove } = await carryItemImages(repos, {
      mode: 'move',
      sourceItemId: ITEM_ID,
      destinationItemId: ITEM_ID,
      destinationMountPointId: 'vault-src',
      userId: 'user-1',
    })
    expect(pendingMove.repoints.every((r) => r.sourceLink === null)).toBe(true)
  })

  it('copy: creates new rows linked to the new id and returns the id map', async () => {
    const { fileIdMap, pendingMove } = await carryItemImages(repos, {
      mode: 'copy',
      sourceItemId: ITEM_ID,
      destinationItemId: 'item-copy',
      destinationMountPointId: 'vault-dest',
      userId: 'user-1',
    })

    expect(repos.files.update).not.toHaveBeenCalled()
    expect(repos.files.create).toHaveBeenCalledTimes(3)
    expect(mockWriteImage).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'item-copy', mountPointId: 'vault-dest' }))
    for (const call of repos.files.create.mock.calls) {
      const [data] = call as [Record<string, unknown>]
      expect(data.linkedTo).toEqual(['item-copy'])
      expect(data.tags).toEqual(['item-copy'])
      expect(String(data.storageKey)).toMatch(/^mount-blob:vault-dest:/)
      // The copy's own link, never the source row's (#401).
      expect(data.mountLinkId).toBe(`link-${data.originalFilename}`)
      expect(data.category).toBe('IMAGE')
      expect(data.id).toBeUndefined()
    }
    // The copy's item names each picture by the copy's own link (4.17),
    // whether it named the source by its link or by its retired row id.
    expect(fileIdMap.size).toBe(6)
    for (const row of ['file-a', 'file-b', 'file-c']) {
      expect(fileIdMap.get(row)).toBe(`link-${row}.webp`)
      expect(fileIdMap.get(row.replace('file-', 'link-'))).toBe(`link-${row}.webp`)
    }
    expect(pendingMove.repoints).toEqual([])
  })

  it('skips a picture whose bytes cannot be read', async () => {
    mockReadBytes.mockImplementation(async (_mp: string, path: string) => {
      if (path.endsWith('file-b.webp')) throw new Error('gone')
      return { bytes: Buffer.from('x'), mimeType: 'image/webp', sha256: 'sha', sizeBytes: 1, fileType: 'blob' }
    })
    const { fileIdMap } = await carryItemImages(repos, {
      mode: 'copy',
      sourceItemId: ITEM_ID,
      destinationItemId: 'item-copy',
      destinationMountPointId: 'vault-dest',
      userId: 'user-1',
    })
    expect(fileIdMap.has('file-b')).toBe(false)
    expect(fileIdMap.has('link-b')).toBe(false)
    expect(fileIdMap.size).toBe(4)
  })
})

describe('commitMovedImages', () => {
  it('repoints each row, then drops only the source links whose row moved', async () => {
    repos.files.update.mockImplementation(async (id: string) => {
      if (id === 'file-b') throw new Error('busy')
      return null
    })
    await commitMovedImages(repos, ITEM_ID, {
      repoints: [
        { fileId: 'file-a', storageKey: 'mount-blob:vault-dest:a', linkId: 'link-a', destinationLink: { mountPointId: 'vault-dest', leafName: 'a.webp' }, sourceLink: { mountPointId: 'vault-src', leafName: 'a.webp' } },
        { fileId: 'file-b', storageKey: 'mount-blob:vault-dest:b', linkId: 'link-b', destinationLink: { mountPointId: 'vault-dest', leafName: 'b.webp' }, sourceLink: { mountPointId: 'vault-src', leafName: 'b.webp' } },
        { fileId: 'file-c', storageKey: 'mount-blob:vault-src:c', linkId: 'link-c', destinationLink: { mountPointId: 'vault-src', leafName: 'c.webp' }, sourceLink: null },
      ],
    })
    expect(repos.files.update).toHaveBeenCalledWith('file-a', { storageKey: 'mount-blob:vault-dest:a', mountLinkId: 'link-a' })
    expect(mockDeleteLink).toHaveBeenCalledWith('vault-src', ITEM_ID, 'a.webp')
    // file-b failed to repoint, so its source link — still its only home — stays.
    expect(mockDeleteLink).not.toHaveBeenCalledWith('vault-src', ITEM_ID, 'b.webp')
    expect(mockDeleteLink).toHaveBeenCalledTimes(1)
  })

  it('drops the source link of a moved picture with no files row behind it', async () => {
    await commitMovedImages(repos, ITEM_ID, {
      repoints: [
        { fileId: null, storageKey: 'mount-blob:vault-dest:a', linkId: 'link-a', destinationLink: { mountPointId: 'vault-dest', leafName: 'a.webp' }, sourceLink: { mountPointId: 'vault-src', leafName: 'a.webp' } },
      ],
    })
    expect(repos.files.update).not.toHaveBeenCalled()
    expect(mockDeleteLink).toHaveBeenCalledWith('vault-src', ITEM_ID, 'a.webp')
  })
})

// I2 (4.16 bug hunt): a move that did not finish left its carried links at
// the destination, pointing at bytes no item there owned.
describe('discardMovedImages', () => {
  it('drops the links a move carried to another mount, and never a link the source still uses', async () => {
    await discardMovedImages(ITEM_ID, {
      repoints: [
        { fileId: 'file-a', storageKey: 'mount-blob:vault-dest:a', linkId: 'link-a', destinationLink: { mountPointId: 'vault-dest', leafName: 'a.webp' }, sourceLink: { mountPointId: 'vault-src', leafName: 'a.webp' } },
        // Same mount: the "destination link" is the source's own.
        { fileId: 'file-c', storageKey: 'mount-blob:vault-src:c', linkId: 'link-c', destinationLink: { mountPointId: 'vault-src', leafName: 'c.webp' }, sourceLink: null },
      ],
    })
    expect(mockDeleteLink).toHaveBeenCalledTimes(1)
    expect(mockDeleteLink).toHaveBeenCalledWith('vault-dest', ITEM_ID, 'a.webp')
    expect(repos.files.update).not.toHaveBeenCalled()
    expect(repos.files.delete).not.toHaveBeenCalled()
  })

  it('carries on past a link that fails to go, and does not throw', async () => {
    mockDeleteLink.mockRejectedValueOnce(new Error('locked'))
    await expect(discardMovedImages(ITEM_ID, {
      repoints: [
        { fileId: 'file-a', storageKey: 'k', linkId: 'l', destinationLink: { mountPointId: 'vault-dest', leafName: 'a.webp' }, sourceLink: { mountPointId: 'vault-src', leafName: 'a.webp' } },
        { fileId: 'file-b', storageKey: 'k', linkId: 'l', destinationLink: { mountPointId: 'vault-dest', leafName: 'b.webp' }, sourceLink: { mountPointId: 'vault-src', leafName: 'b.webp' } },
      ],
    })).resolves.toBeUndefined()
    expect(mockDeleteLink).toHaveBeenCalledTimes(2)
  })
})

describe('dropSourceImageLinks', () => {
  it('drops each source link and swallows a failure', async () => {
    mockDeleteLink.mockResolvedValueOnce(true).mockRejectedValueOnce(new Error('boom'))
    await expect(
      dropSourceImageLinks(ITEM_ID, [
        { mountPointId: 'vault-src', leafName: 'a.webp' },
        { mountPointId: 'vault-src', leafName: 'b.webp' },
      ]),
    ).resolves.toBeUndefined()
    expect(mockDeleteLink).toHaveBeenCalledWith('vault-src', ITEM_ID, 'a.webp')
    expect(mockDeleteLink).toHaveBeenCalledWith('vault-src', ITEM_ID, 'b.webp')
  })
})

describe('resolveWardrobeItemHome', () => {
  const { resolveWardrobeItemHome } = require('@/lib/wardrobe/item-images') as typeof import('@/lib/wardrobe/item-images')
  const { resolveWardrobeLocation } = require('@/lib/wardrobe/location') as { resolveWardrobeLocation: jest.Mock<any> }

  function location(items: Array<Partial<WardrobeItem>>, overrides: Record<string, unknown> = {}) {
    return {
      scope: 'character',
      id: 'char-1',
      characterId: 'char-1',
      mountPointId: 'vault-src',
      readItems: jest.fn(async () => items),
      update: jest.fn(async (id: string, patch: Partial<WardrobeItem>) => ({ id, ...patch })),
      writableMountPointId: jest.fn(async () => 'vault-src'),
      ...overrides,
    }
  }

  it('finds an item its tier holds, reading archived items too', async () => {
    const loc = location([{ id: 'own', characterId: 'char-1' }])
    resolveWardrobeLocation.mockResolvedValue(loc)
    const home = await resolveWardrobeItemHome(repos, 'character', 'char-1', 'own')
    expect(home?.item.id).toBe('own')
    expect(home?.characterId).toBe('char-1')
    expect(home?.location).toBe(loc)
    expect(loc.readItems).toHaveBeenCalledWith(true)
  })

  it('resolves the location as a read — never provisioning a store', async () => {
    resolveWardrobeLocation.mockResolvedValue(null)
    await resolveWardrobeItemHome(repos, 'project', 'proj-x', 'own')
    expect(resolveWardrobeLocation).toHaveBeenCalledWith('project', 'proj-x', repos)
  })

  it("does not find a General item through a character's tier (the folder holds only the vault's own)", async () => {
    resolveWardrobeLocation.mockResolvedValue(location([{ id: 'own', characterId: 'char-1' }]))
    expect(await resolveWardrobeItemHome(repos, 'character', 'char-1', 'arche')).toBeNull()
  })

  it('returns null when the tier does not resolve', async () => {
    resolveWardrobeLocation.mockResolvedValue(null)
    expect(await resolveWardrobeItemHome(repos, 'project', 'proj-x', 'own')).toBeNull()
  })

  it('writes and resolves its mount through the location (so the tombstone check applies)', async () => {
    const loc = location([{ id: 'own', characterId: 'char-1' }])
    resolveWardrobeLocation.mockResolvedValue(loc)
    const home = await resolveWardrobeItemHome(repos, 'character', 'char-1', 'own')
    await home!.update({ imageFileId: 'file-z' })
    expect(loc.update).toHaveBeenCalledWith('own', { imageFileId: 'file-z' })
    expect(await home!.resolveMount()).toBe('vault-src')
    expect(loc.writableMountPointId).toHaveBeenCalled()
  })
})

describe('link meta beside the link (refactor 4.17 Phase 7)', () => {
  it('addWardrobeItemImage passes the picture\'s meta, the item as subject and tag, to the bridge', async () => {
    await addWardrobeItemImage(repos, makeHome(null) as any, {
      userId: 'user-1',
      kind: 'generated',
      content: Buffer.from('webp'),
      contentType: 'image/webp',
      width: 640,
      height: 960,
      generationPrompt: 'the prompt',
      generationModel: 'gpt-image-1',
    })

    expect(mockWriteImage).toHaveBeenCalledWith(expect.objectContaining({
      meta: expect.objectContaining({
        category: 'IMAGE',
        source: 'GENERATED',
        width: 640,
        height: 960,
        generationPrompt: 'the prompt',
        generationModel: 'gpt-image-1',
        tags: [ITEM_ID],
      }),
      subjects: [ITEM_ID],
    }))
  })

  it('addWardrobeItemImage records an uploaded picture\'s source as UPLOADED', async () => {
    await addWardrobeItemImage(repos, makeHome(null) as any, {
      userId: 'user-1',
      kind: 'uploaded',
      content: Buffer.from('webp'),
      contentType: 'image/webp',
    })

    const arg = mockWriteImage.mock.calls[0][0] as { meta: Record<string, unknown>; subjects: string[] }
    const row = repos.files.create.mock.calls[0][0] as Record<string, unknown>
    expect(arg.meta.source).toBe(row.source)
    expect(arg.meta.source).toBe('UPLOADED')
    expect(arg.subjects).toEqual([ITEM_ID])
  })

  it('carryItemImages copy: the destination link takes the source picture\'s meta, filed for the new item', async () => {
    await carryItemImages(repos, {
      mode: 'copy',
      sourceItemId: ITEM_ID,
      destinationItemId: 'item-copy',
      destinationMountPointId: 'vault-dest',
      userId: 'user-1',
    })

    expect(mockWriteImage).toHaveBeenCalledWith(expect.objectContaining({
      leafName: 'file-a.webp',
      meta: expect.objectContaining({
        category: 'IMAGE',
        source: 'GENERATED',
        generationPrompt: 'prompt for file-a',
        tags: ['item-copy'],
      }),
      subjects: ['item-copy'],
    }))
  })

  it('carryItemImages move: the destination link takes the row\'s own meta, subjects and tags', async () => {
    await carryItemImages(repos, {
      mode: 'move',
      sourceItemId: ITEM_ID,
      destinationItemId: 'item-moved',
      destinationMountPointId: 'vault-dest',
      userId: 'user-1',
    })

    expect(mockWriteImage).toHaveBeenCalledWith(expect.objectContaining({
      leafName: 'file-b.webp',
      meta: expect.objectContaining({
        category: 'IMAGE',
        source: 'GENERATED',
        generationPrompt: 'prompt for file-b',
        // The row's own tags: a move repoints the row, it does not refile it.
        tags: [ITEM_ID],
      }),
      subjects: [ITEM_ID],
    }))
  })
})
