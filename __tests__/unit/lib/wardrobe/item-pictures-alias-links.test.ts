/**
 * @jest-environment node
 *
 * Item pictures whose `files` rows record no link (refactor 4.17 Phase 5).
 *
 * Most pictures made before 4.17 have a row with no `mountLinkId`; their link
 * is known only through `doc_mount_link_aliases`, and Phase 4 rewrote each
 * item's `imageFileId` to that alias's link. A picture is therefore listed,
 * chosen, compared and promoted by that link, resolved once where the item's
 * pictures are listed. A row with neither a recorded link nor an alias (its
 * bytes are gone) is still listed, under its row id, and can never be chosen.
 *
 * Run for the Wardrobe module (`lib/wardrobe/item-images.ts`) and for the
 * generic family module (`createItemImages`, Inventory / Atlas / Disguises),
 * each also through the shared images route for the list and set-current.
 */

jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() }
  mock.child.mockReturnValue(mock)
  return { logger: mock }
})
jest.mock('@/lib/api/middleware', () => ({
  createContextParamsHandler: (handler: unknown) => handler,
  withActionDispatch: jest.requireActual('@/lib/api/middleware/actions').withActionDispatch,
}))
jest.mock('@/lib/file-storage/wardrobe-image-bridge', () => ({
  writeWardrobeItemImage: jest.fn(),
  deleteWardrobeItemImageLink: jest.fn(async () => true),
}))
jest.mock('@/lib/file-storage/store-blob', () => ({ readMountBlob: jest.fn() }))
jest.mock('@/lib/wardrobe/location', () => ({ resolveWardrobeLocation: jest.fn() }))
jest.mock('@/lib/wardrobe/vault-writes', () => ({ resolveWardrobeMount: jest.fn(), updateMountWardrobeItem: jest.fn() }))
jest.mock('@/lib/instance-settings', () => ({
  getGeneralMountPointId: jest.fn(async () => 'general-mount'),
  getInstanceSettings: jest.fn(async () => ({})),
}))
jest.mock('@/lib/background-jobs/activity-registry', () => ({ trackActivity: (_k: string, fn: () => unknown) => fn() }))
jest.mock('@/lib/images-v2', () => ({ validateImageFile: jest.fn() }))
jest.mock('@/lib/files/webp-conversion', () => ({ convertToWebP: jest.fn() }))
jest.mock('@/lib/photos/photo-album-options', () => ({ listAllPhotoAlbumOptions: jest.fn(async () => []) }))
jest.mock('@/lib/mount-index/character-vault', () => ({ getArchivedCharacterVaultMountPointIds: jest.fn(async () => []) }))

import { NextRequest, NextResponse } from 'next/server'
import type { FileEntry } from '@/lib/schemas/file.types'
import type { WardrobeItem } from '@/lib/schemas/wardrobe.types'
import {
  assertItemImageChoice,
  deleteWardrobeItemImage,
  ForeignWardrobeImageError,
  listWardrobeItemImages,
  setCurrentWardrobeItemImage,
  toWardrobeImageSummary,
} from '@/lib/wardrobe/item-images'
import { createItemImages, type ItemImageLocation } from '@/lib/mount-index/item-family-images'
import { createItemImagesRoute, type ItemImagesKind } from '@/lib/mount-index/item-images-route'
import { itemImagesRoute, type ItemImagesRoute } from '@/lib/api/contract/families/item-images'

const ITEM_ID = 'item-1'

function row(id: string, createdAt: string): FileEntry {
  return {
    id,
    sha256: `sha-${id}`,
    originalFilename: `${id}.webp`,
    mimeType: 'image/webp',
    size: 10,
    linkedTo: [ITEM_ID],
    source: 'GENERATED',
    category: 'IMAGE',
    tags: [ITEM_ID],
    storageKey: `mount-blob:vault-1:blob-${id}`,
    projectId: null,
    folderPath: null,
    mountLinkId: null,
    createdAt,
    updatedAt: createdAt,
  } as FileEntry
}

// Newest first: two older pictures known only by alias, and one whose bytes
// are gone (no recorded link, no alias).
const ROWS = [
  row('row-new', '2026-03-01T00:00:00.000Z'),
  row('row-mid', '2026-02-01T00:00:00.000Z'),
  row('row-gone', '2026-01-01T00:00:00.000Z'),
]
const ALIASES = new Map([['row-new', 'link-new'], ['row-mid', 'link-mid']])
const LINKS = new Set(['link-new', 'link-mid'])

function makeRepos() {
  let rows = [...ROWS]
  return {
    files: {
      findByLinkedTo: jest.fn(async () => rows),
      findByIdOrMountLinkId: jest.fn(async (id: string) => rows.find((r) => r.id === id || r.mountLinkId === id) ?? null),
      delete: jest.fn(async (id: string) => {
        rows = rows.filter((r) => r.id !== id)
        return true
      }),
    },
    docMountLinkAliases: {
      findLinkIdsByLegacyFileIds: jest.fn(async (ids: string[]) =>
        new Map(ids.filter((id) => ALIASES.has(id)).map((id) => [id, ALIASES.get(id)!] as [string, string]))),
    },
    docMountFileLinks: {
      findByIdWithContent: jest.fn(async (id: string) => (LINKS.has(id) ? { id } : null)),
    },
  }
}
type Repos = ReturnType<typeof makeRepos>

/** One module's picture operations, over an item whose current picture is `current`. */
interface Module {
  list(repos: Repos): Promise<Array<{ fileId: string }>>
  setCurrent(repos: Repos, id: string): Promise<string | null>
  remove(repos: Repos, id: string): Promise<string | null>
  assertChoice(repos: Repos, id: string, stored?: string | null): Promise<void>
  /** The writes to the item's `imageFileId`, in order. */
  writes(): Array<string | null>
}

function wardrobeModule(current: string | null): Module {
  const update = jest.fn(async (patch: Partial<WardrobeItem>) => ({ id: ITEM_ID, ...patch }) as WardrobeItem)
  const home = {
    scope: 'character' as const,
    characterId: 'char-1',
    item: { id: ITEM_ID, title: 'Opera coat', imageFileId: current } as WardrobeItem,
    containerItems: [],
    location: {} as never,
    resolveMount: jest.fn(async () => 'vault-1'),
    update,
  }
  return {
    list: async (repos) => (await listWardrobeItemImages(repos as never, ITEM_ID)).map(toWardrobeImageSummary),
    setCurrent: (repos, id) => setCurrentWardrobeItemImage(repos as never, home, id),
    remove: (repos, id) => deleteWardrobeItemImage(repos as never, home, id),
    assertChoice: (repos, id, stored) => assertItemImageChoice(repos as never, ITEM_ID, id, stored),
    writes: () => update.mock.calls.map(([patch]) => (patch as Partial<WardrobeItem>).imageFileId ?? null),
  }
}

type Rec = { id: string; imageFileId?: string | null }
const familyImages = createItemImages<Rec, Rec, ItemImageLocation<Rec>>({
  kind: 'inventory',
  imagesFolder: 'Inventory/images',
  tags: { images: '[InventoryImages]', generation: '[InventoryItemImage]' },
  noun: 'object',
  idKey: 'itemId',
  describe: (item) => `Object ${item.id}`,
  logType: 'INVENTORY_ITEM_IMAGE',
  buildPrompt: (item) => `An object ${item.id}`,
  noProfileMessage: 'No profile',
  errorNames: { noProfile: 'NoInventoryImageProfileError', generation: 'InventoryImageGenerationError' },
  resolveLocation: async () => null,
  find: async () => null,
  resolveItem: async (_repos, _location, record) => record,
})

function familyModule(current: string | null): Module {
  const update = jest.fn(async (id: string, patch: { imageFileId: string | null }) => ({ id, ...patch }))
  const location: ItemImageLocation<Rec> = {
    scope: 'character',
    id: 'char-1',
    characterId: 'char-1',
    writableMountPointId: jest.fn(async () => 'vault-1'),
    update,
  }
  const home = { location, record: { id: ITEM_ID, imageFileId: current }, item: { id: ITEM_ID, imageFileId: current } }
  return {
    list: (repos) => familyImages.listShown(repos as never, home.item),
    setCurrent: (repos, id) => familyImages.setCurrent(repos as never, home, id),
    remove: (repos, id) => familyImages.remove(repos as never, home, id),
    assertChoice: (repos, id, stored) => familyImages.assertChoice(repos as never, ITEM_ID, id, stored),
    writes: () => update.mock.calls.map(([, patch]) => patch.imageFileId),
  }
}

/** The shared images route over a module, for the list and set-current. */
function routeOver(pictures: Module, current: string | null) {
  const kind: ItemImagesKind<{ item: { imageFileId: string | null } }> = {
    contract: itemImagesRoute() as ItemImagesRoute<never>,
    logTag: '[Pictures]',
    context: 'test',
    messages: { itemNotFound: 'Item', foreignPicture: 'Not yours', invalidJson: 'Bad JSON', refusedSubject: 'this' },
    resolveHome: async () => ({ item: { imageFileId: current } }),
    listImages: (repos) => pictures.list(repos as unknown as Repos),
    captionOf: () => 'caption',
    summarize: (file) => ({ fileId: file.id }),
    generate: jest.fn(),
    noProfileError: class extends Error {},
    generationError: class extends Error { trail = null; refused = false },
    addImage: jest.fn(),
    setCurrent: (repos, _home, id) => pictures.setCurrent(repos as unknown as Repos, id),
    deleteImage: (repos, _home, id) => pictures.remove(repos as unknown as Repos, id),
    errorResponse: (error) => {
      if (error instanceof ForeignWardrobeImageError) return NextResponse.json({ error: 'Not yours' }, { status: 400 })
      throw error
    },
  }
  return createItemImagesRoute(kind) as unknown as Record<'GET' | 'POST', (req: NextRequest, ctx: unknown, params: unknown) => Promise<Response>>
}

const url = (query: string) => `http://localhost/api/v1/x/${ITEM_ID}/images?${query}`
const params = { itemId: ITEM_ID }

describe.each([
  ['the Wardrobe module', wardrobeModule],
  ['the generic family module', familyModule],
] as const)('pictures whose rows record no link, through %s', (_name, make) => {
  let repos: Repos
  beforeEach(() => {
    jest.clearAllMocks()
    repos = makeRepos()
  })

  it("lists each picture under its link id and marks the item's current one", async () => {
    const pictures = make('link-mid')
    const { GET } = routeOver(pictures, 'link-mid')
    const res = await GET(new NextRequest(url('scope=character&id=char-1')), { repos, user: { id: 'u-1' } }, params)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.images.map((i: { fileId: string }) => i.fileId)).toEqual(['link-new', 'link-mid', 'row-gone'])
    expect(body.current).toBe('link-mid')
    // One batched alias read for the rows that record no link.
    expect(repos.docMountLinkAliases.findLinkIdsByLegacyFileIds).toHaveBeenCalledTimes(1)
  })

  it("set-current of another older picture is accepted and stores that picture's link id", async () => {
    const pictures = make('link-mid')
    const { POST } = routeOver(pictures, 'link-mid')
    const res = await POST(
      new NextRequest(url('action=set-current&scope=character&id=char-1'), {
        method: 'POST',
        body: JSON.stringify({ linkId: 'link-new' }),
        headers: { 'content-type': 'application/json' },
      }),
      { repos, user: { id: 'u-1' } },
      params,
    )
    expect(res.status).toBe(200)
    expect((await res.json()).current).toBe('link-new')
    expect(pictures.writes()).toEqual(['link-new'])
  })

  it("accepts an item PUT that carries its existing imageFileId back", async () => {
    await expect(make('link-mid').assertChoice(repos, 'link-mid')).resolves.toBeUndefined()
    // A retired row id of the same picture is still not a link, and is refused.
    await expect(make('link-mid').assertChoice(repos, 'row-mid')).rejects.toBeInstanceOf(ForeignWardrobeImageError)
  })

  it('accepts an item PUT that sends back an unchanged imageFileId not yet rewritten, and refuses a new one', async () => {
    // A folder-backed store the boot step skipped: the item still holds a row id.
    await expect(make('row-mid').assertChoice(repos, 'row-mid', 'row-mid')).resolves.toBeUndefined()
    await expect(make('row-mid').assertChoice(repos, 'row-new', 'row-mid')).rejects.toBeInstanceOf(ForeignWardrobeImageError)
    await expect(make('row-mid').assertChoice(repos, 'link-new', 'row-mid')).resolves.toBeUndefined()
  })

  it('deleting a picture that is not current leaves imageFileId alone', async () => {
    const pictures = make('link-mid')
    expect(await pictures.remove(repos, 'link-new')).toBe('link-mid')
    expect(pictures.writes()).toEqual([])
    expect(repos.files.delete).toHaveBeenCalledWith('row-new')
  })

  it("deleting the current picture moves imageFileId to the next picture's link id", async () => {
    const pictures = make('link-new')
    expect(await pictures.remove(repos, 'link-new')).toBe('link-mid')
    expect(pictures.writes()).toEqual(['link-mid'])
  })

  it('never promotes a picture no link holds when the current one goes', async () => {
    const pictures = make('link-mid')
    // Only the current picture and the gone one are left after the newest goes.
    await pictures.remove(repos, 'link-new')
    expect(await pictures.remove(repos, 'link-mid')).toBeNull()
    expect(pictures.writes()).toEqual([null])
  })

  it('lists a picture with neither a recorded link nor an alias, and refuses to make it current', async () => {
    const pictures = make('link-mid')
    const { GET, POST } = routeOver(pictures, 'link-mid')
    const listed = await GET(new NextRequest(url('scope=character&id=char-1')), { repos, user: { id: 'u-1' } }, params)
    expect(listed.status).toBe(200)
    expect((await listed.json()).images.map((i: { fileId: string }) => i.fileId)).toContain('row-gone')

    const res = await POST(
      new NextRequest(url('action=set-current&scope=character&id=char-1'), {
        method: 'POST',
        body: JSON.stringify({ linkId: 'row-gone' }),
        headers: { 'content-type': 'application/json' },
      }),
      { repos, user: { id: 'u-1' } },
      params,
    )
    expect(res.status).toBe(400)
    expect(pictures.writes()).toEqual([])
    // The module refuses it too, for a caller that skips the route's check.
    await expect(pictures.setCurrent(repos, 'row-gone')).rejects.toBeInstanceOf(ForeignWardrobeImageError)
  })
})
