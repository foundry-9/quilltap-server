/**
 * @jest-environment node
 *
 * The item-store kernel's pictures (`createItemImages`): a parent's pictures
 * show through for an item with none, the error classes carry the family's
 * names, and deleting the current picture promotes the next-newest.
 */

jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() }
  mock.child.mockReturnValue(mock)
  return { logger: mock }
})
// Listed pictures are links (`linkId`), as `listWardrobeItemImages` answers them from link meta.
const files: Record<string, Array<{ linkId: string; link: object; meta: object }>> = {}
const pic = (linkId: string) => ({ linkId, link: {}, meta: {} })
const mockWriteImage = jest.fn()
jest.mock('@/lib/file-storage/wardrobe-image-bridge', () => ({
  writeWardrobeItemImage: (...args: unknown[]) => mockWriteImage(...args),
  deleteWardrobeItemImageLink: jest.fn(async () => true),
}))
const mockCreateRow = jest.fn()
jest.mock('@/lib/files/generated-file-row', () => ({
  ...jest.requireActual('@/lib/files/generated-file-row'),
  createGeneratedFileRow: (...args: unknown[]) => mockCreateRow(...args),
}))
jest.mock('@/lib/wardrobe/item-images', () => ({
  ...jest.requireActual('@/lib/wardrobe/item-images'),
  listWardrobeItemImages: jest.fn(async (_repos: unknown, itemId: string) => files[itemId] ?? []),
  toWardrobeImageSummary: jest.fn((picture: { linkId: string }) => ({ fileId: picture.linkId })),
  removeImageFile: jest.fn(async () => undefined),
}))

import { createItemImages, ForeignItemImageError, type ItemImageLocation } from '@/lib/mount-index/item-family-images'

type Rec = { id: string; imageFileId?: string | null; parentId?: string | null }

function location(): ItemImageLocation<Rec> & { update: jest.Mock } {
  return {
    scope: 'general',
    id: null,
    characterId: null,
    writableMountPointId: jest.fn(async () => 'mp-1'),
    update: jest.fn(async (id: string, patch: { imageFileId: string | null }) => ({ id, ...patch })),
  }
}

const images = createItemImages<Rec, Rec, ItemImageLocation<Rec>>({
  kind: 'inventory',
  imagesFolder: 'Toys/images',
  tags: { images: '[ToyImages]', generation: '[ToyImage]' },
  noun: 'toy',
  idKey: 'toyId',
  describe: (item) => `Toy ${item.id}`,
  logType: 'INVENTORY_ITEM_IMAGE',
  buildPrompt: (item) => `A toy ${item.id}`,
  noProfileMessage: 'No profile for toys',
  errorNames: { noProfile: 'NoToyImageProfileError', generation: 'ToyImageGenerationError' },
  parentOf: (item) => item.parentId,
  resolveLocation: async () => location(),
  find: async (_location, id) => ({ id }),
  resolveItem: async (_repos, _location, record) => record,
})

// A retired row id reaches its picture through the row's alias.
const ALIASES = new Map([['file-a', 'link-a']])
const repos = {
  docMountLinkAliases: {
    findLinkIdsByLegacyFileIds: jest.fn(async (ids: string[]) =>
      new Map(ids.filter((id) => ALIASES.has(id)).map((id) => [id, ALIASES.get(id)!] as [string, string]))),
  },
} as never

beforeEach(() => {
  for (const key of Object.keys(files)) delete files[key]
})

it("shows an item's own pictures, or its parent's marked inherited when it has none", async () => {
  files['parent'] = [pic('p1')]
  expect(await images.listShown(repos, { id: 'child', parentId: 'parent' })).toEqual([{ fileId: 'p1', inherited: true }])
  files['child'] = [pic('c1')]
  expect(await images.listShown(repos, { id: 'child', parentId: 'parent' })).toEqual([{ fileId: 'c1' }])
  expect(await images.listShown(repos, { id: 'orphan' })).toEqual([])
})

it("names its error classes for the family", () => {
  expect(new images.NoProfileError().name).toBe('NoToyImageProfileError')
  expect(new images.NoProfileError().message).toBe('No profile for toys')
  const failed = new images.GenerationError('refused', null, true)
  expect(failed.name).toBe('ToyImageGenerationError')
  expect(failed.refused).toBe(true)
})

it('deleting the current picture makes the next-newest current; a foreign one is refused', async () => {
  files['t1'] = [pic('new'), pic('old')]
  const loc = location()
  const home = { location: loc, record: { id: 't1', imageFileId: 'new' }, item: { id: 't1' } }
  expect(await images.remove(repos, home, 'new')).toBe('old')
  expect(loc.update).toHaveBeenCalledWith('t1', { imageFileId: 'old' })
  await expect(images.remove(repos, home, 'stranger')).rejects.toBeInstanceOf(ForeignItemImageError)
})

it('a new picture is current by the link the bridge wrote, never the row id (refactor 4.17)', async () => {
  mockWriteImage.mockResolvedValue({
    storageKey: 'mount-blob:mp-1:blob-9',
    linkId: 'link-9',
    blobId: 'blob-9',
    leafName: '20261209-generated.webp',
    relativePath: 'Toys/images/t1/20261209-generated.webp',
    storedMimeType: 'image/webp',
    sha256: 'sha-9',
    sizeBytes: 9,
  })
  mockCreateRow.mockResolvedValue({ id: 'file-row-9', mountLinkId: 'link-9' })
  const loc = location()
  const home = { location: loc, record: { id: 't1', imageFileId: null }, item: { id: 't1' } }

  const result = await images.add(repos, home, { userId: 'user-1', kind: 'uploaded', content: Buffer.from('x'), contentType: 'image/webp' })

  expect(result.linkId).toBe('link-9')
  // The bridge carries the picture's link meta and the item as its subject
  // (refactor 4.17 Phase 7).
  expect(mockWriteImage).toHaveBeenCalledWith(expect.objectContaining({
    meta: expect.objectContaining({ category: 'IMAGE', source: 'UPLOADED', tags: ['t1'] }),
    subjects: ['t1'],
  }))
  expect(mockCreateRow).toHaveBeenCalledWith(repos, expect.objectContaining({ stored: expect.objectContaining({ linkId: 'link-9' }) }))
  expect(loc.update).toHaveBeenCalledWith('t1', { imageFileId: 'link-9' })
  expect(loc.update).not.toHaveBeenCalledWith('t1', { imageFileId: 'file-row-9' })
})

it('set-current records the link id whichever id it was chosen by', async () => {
  files['t1'] = [pic('link-a')]
  const loc = location()
  const home = { location: loc, record: { id: 't1', imageFileId: null }, item: { id: 't1' } }
  // By its link, or by the retired row id its alias names.
  expect(await images.setCurrent(repos, home, 'link-a')).toBe('link-a')
  expect(await images.setCurrent(repos, home, 'file-a')).toBe('link-a')
  expect(loc.update).toHaveBeenCalledWith('t1', { imageFileId: 'link-a' })
  // A row no link holds (refactor 4.17 Phase 5) names no picture and is never chosen.
  await expect(images.setCurrent(repos, home, 'file-b')).rejects.toBeInstanceOf(ForeignItemImageError)
  expect(loc.update).toHaveBeenCalledTimes(2)
})

it('resolves a home in the named tier', async () => {
  const home = await images.resolveHome(repos, 'general', null, 't9')
  expect(home?.record).toEqual({ id: 't9' })
  expect(home?.item).toEqual({ id: 't9' })
})
