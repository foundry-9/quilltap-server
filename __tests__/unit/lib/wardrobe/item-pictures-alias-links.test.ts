/**
 * Item pictures whose `files` rows record no link (refactor 4.17 Phase 5).
 *
 * Most pictures made before 4.17 have a row with no `mountLinkId`; their link
 * is known only through `doc_mount_link_aliases`, and Phase 4 rewrote each
 * item's `imageFileId` to that alias's link. From Phase 8 a picture is its
 * link, listed from the links filed for the item and their meta, so it is
 * listed, chosen, compared, promoted and deleted by that link (refactor 4.17
 * Phase 11: no row is left to delete beside it). A row with neither a recorded link nor
 * an alias (its bytes are gone) has no link and so no meta: it is not listed
 * and can never be chosen.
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
jest.mock('@/lib/wardrobe/location', () => ({ resolveWardrobeLocation: jest.fn() }))
jest.mock('@/lib/wardrobe/vault-writes', () => ({ resolveWardrobeMount: jest.fn(), updateMountWardrobeItem: jest.fn() }))
jest.mock('@/lib/instance-settings', () => ({
  getGeneralMountPointId: jest.fn(async () => 'general-mount'),
  getInstanceSettings: jest.fn(async () => ({})),
}))
jest.mock('@/lib/background-jobs/activity-registry', () => ({ trackActivity: (_k: string, fn: () => unknown) => fn() }))
jest.mock('@/lib/images', () => ({ validateImageFile: jest.fn() }))
jest.mock('@/lib/files/webp-conversion', () => ({ convertToWebP: jest.fn() }))
jest.mock('@/lib/photos/photo-album-options', () => ({ listAllPhotoAlbumOptions: jest.fn(async () => []) }))
jest.mock('@/lib/mount-index/character-vault', () => ({ getArchivedCharacterVaultMountPointIds: jest.fn(async () => []) }))

import type { WardrobeItem } from '@/lib/schemas/wardrobe.types'
import { deleteWardrobeItemImageLink } from '@/lib/file-storage/wardrobe-image-bridge'
import {
  assertItemImageChoice,
  deleteWardrobeItemImage,
  ForeignWardrobeImageError,
  listWardrobeItemImages,
  pictureIdOf,
  setCurrentWardrobeItemImage,
  toWardrobeImageSummary,
} from '@/lib/wardrobe/item-images'
import { fakeRepositories } from '../../../helpers/fake-repositories'
import { makeItemPictureRepos, type FakePicture } from '../../../helpers/item-picture-repos'
import { createItemImages, type ItemImageLocation } from '@/lib/mount-index/item-family-images'
import { createItemImagesRoute, type ItemImagesKind } from '@/lib/mount-index/item-images-route'
import { itemImagesRoute, type ItemImagesRoute } from '@/lib/api/contract/families/item-images'

const ITEM_ID = 'item-1'

/** A picture known only through its row's alias: link `link-<x>`, row `row-<x>`. */
function aliased(name: string, createdAt: string): FakePicture {
  return { linkId: `link-${name}`, subjects: [ITEM_ID], createdAt, mountPointId: 'vault-1', row: { id: `row-${name}`, via: 'alias' } }
}

// Two older pictures known only by alias. A third row, `row-gone`, had its
// bytes go (no recorded link, no alias): there is no link for it, so it is
// nowhere in what the item's pictures are read from.
const PICTURES = [
  aliased('new', '2026-03-01T00:00:00.000Z'),
  aliased('mid', '2026-02-01T00:00:00.000Z'),
]

/** The fake over the pictures, stored under the module's images folder. */
function makeRepos(imagesFolder: string) {
  const fake = makeItemPictureRepos(PICTURES.map((p) => ({ ...p, imagesFolder })))
  ;(deleteWardrobeItemImageLink as jest.Mock).mockImplementation(async (mp: string, itemId: string, leaf: string, folder?: string) =>
    fake.dropLinkAt(mp, itemId, leaf, folder))
  return fake.repos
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
    summarize: (picture) => ({ fileId: pictureIdOf(picture) }),
    generate: jest.fn(),
    noProfileError: class extends Error {},
    generationError: class extends Error { trail = null; refused = false },
    addImage: jest.fn(),
    setCurrent: (repos, _home, id) => pictures.setCurrent(repos as unknown as Repos, id),
    deleteImage: (repos, _home, id) => pictures.remove(repos as unknown as Repos, id),
    errorResponse: (error) => {
      if (error instanceof ForeignWardrobeImageError) return Response.json({ error: 'Not yours' }, { status: 400 })
      throw error
    },
  }
  return createItemImagesRoute(kind) as unknown as Record<'GET' | 'POST', (req: Request, ctx: unknown, params: unknown) => Promise<Response>>
}

const url = (query: string) => `http://localhost/api/v1/x/${ITEM_ID}/images?${query}`
const params = { itemId: ITEM_ID }

describe.each([
  ['the Wardrobe module', wardrobeModule, 'Wardrobe/images'],
  ['the generic family module', familyModule, 'Inventory/images'],
] as const)('pictures whose rows record no link, through %s', (_name, make, imagesFolder) => {
  let repos: Repos
  beforeEach(() => {
    jest.clearAllMocks()
    repos = makeRepos(imagesFolder)
  })

  it("lists each picture under its link id and marks the item's current one", async () => {
    const pictures = make('link-mid')
    const { GET } = routeOver(pictures, 'link-mid')
    const res = await GET(new Request(url('scope=character&id=char-1')), { repos, user: { id: 'u-1' } }, params)
    expect(res.status).toBe(200)
    const body = await res.json()
    // Refactor 4.17 Phase 8: `row-gone` (no link, so no meta) is no longer listed.
    expect(body.images.map((i: { fileId: string }) => i.fileId)).toEqual(['link-new', 'link-mid'])
    expect(body.current).toBe('link-mid')
    // Listed from the links and their meta: no alias is read.
    expect(repos.docMountLinkAliases.findLinkIdsByLegacyFileIds).not.toHaveBeenCalled()
  })

  it("reports an item that still holds a retired row id as current by that row's alias link", async () => {
    const pictures = make('row-mid')
    const { GET } = routeOver(pictures, 'row-mid')
    const body = await (await GET(new Request(url('scope=character&id=char-1')), { repos, user: { id: 'u-1' } }, params)).json()
    expect(body.current).toBe('link-mid')
    // Deleting that picture promotes the next by its link.
    expect(await pictures.remove(repos, 'link-mid')).toBe('link-new')
    expect(pictures.writes()).toEqual(['link-new'])
  })

  it("set-current of another older picture is accepted and stores that picture's link id", async () => {
    const pictures = make('link-mid')
    const { POST } = routeOver(pictures, 'link-mid')
    const res = await POST(
      new Request(url('action=set-current&scope=character&id=char-1'), {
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

  it('deletes nothing when the older id the item holds cannot be looked up (5.1, S1.P23)', async () => {
    const failing = fakeRepositories()
    failing.failReads('docMountLinkAliases', 'findLinkIdsByLegacyFileIds')
    repos.docMountLinkAliases.findLinkIdsByLegacyFileIds = failing.mocks.docMountLinkAliases.findLinkIdsByLegacyFileIds as never
    const pictures = make('row-mid')
    await expect(pictures.remove(repos, 'link-new')).rejects.toMatchObject({ code: 'READ_FAILED' })
    expect(deleteWardrobeItemImageLink).not.toHaveBeenCalled()
    expect(pictures.writes()).toEqual([])
  })

  it('leaves out a picture with neither a recorded link nor an alias, and refuses to make it current', async () => {
    const pictures = make('link-mid')
    const { GET, POST } = routeOver(pictures, 'link-mid')
    const listed = await GET(new Request(url('scope=character&id=char-1')), { repos, user: { id: 'u-1' } }, params)
    expect(listed.status).toBe(200)
    // Refactor 4.17 Phase 8: a reference that names nothing is left out of
    // what is shown (it was listed under its row id before).
    expect((await listed.json()).images.map((i: { fileId: string }) => i.fileId)).not.toContain('row-gone')

    const res = await POST(
      new Request(url('action=set-current&scope=character&id=char-1'), {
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
