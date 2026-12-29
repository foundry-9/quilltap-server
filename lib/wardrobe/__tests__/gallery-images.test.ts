/**
 * listWardrobeGalleryImages (lib/wardrobe/gallery-images.ts): reads the
 * character's wearable pool with no project tier, keeps only GENERATED IMAGE
 * links filed for a reachable item (read from the links and their meta,
 * refactor 4.17 Phase 8), captions each with the item's title and tier, flags
 * archived items and the item's current pick, and sorts newest first. A
 * missing character throws; an archived one returns nothing.
 */

jest.mock('@/lib/logger', () => {
  const mock = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn() }
  mock.child.mockReturnValue(mock)
  return { logger: mock }
})

jest.mock('@/lib/wardrobe/pool', () => ({
  loadWearablePool: jest.fn(),
}))

jest.mock('@/lib/file-storage/wardrobe-image-bridge', () => ({
  writeWardrobeItemImage: jest.fn(),
  deleteWardrobeItemImageLink: jest.fn(),
}))
jest.mock('@/lib/wardrobe/location', () => ({ resolveWardrobeLocation: jest.fn() }))

import { listWardrobeGalleryImages, OWN_WARDROBE_LABEL } from '@/lib/wardrobe/gallery-images'
import { loadWearablePool } from '@/lib/wardrobe/pool'
import { fakeRepositories } from '../../../__tests__/helpers/fake-repositories'
import { makeItemPictureRepos, type FakePicture } from '../../../__tests__/helpers/item-picture-repos'

const mockLoadPool = loadWearablePool as jest.Mock

const CHAR = 'char-1'

function item(id: string, title: string, origin: any, extra: Record<string, unknown> = {}) {
  return { id, title, types: ['top'], origin, ...extra }
}

/** A link filed for `subjects`, with its meta (GENERATED IMAGE unless `meta` says otherwise). */
function file(id: string, subjects: string[], extra: Partial<FakePicture> = {}): FakePicture {
  return { linkId: id, subjects, createdAt: '2026-10-01T00:00:00.000Z', ...extra }
}

function makeRepos(character: any, pictures: FakePicture[], aliases: Record<string, string> = {}) {
  const { repos } = makeItemPictureRepos(pictures, { extraAliases: aliases })
  return {
    ...repos,
    characters: { findById: jest.fn().mockResolvedValue(character) },
    wardrobe: {},
    projects: {},
    chats: {},
  } as any
}

beforeEach(() => {
  jest.clearAllMocks()
})

describe('listWardrobeGalleryImages', () => {
  it('captions generated pictures across tiers, newest first', async () => {
    const own = item('i-own', 'Velvet Coat', { scope: 'character', id: CHAR, name: '' }, { imageFileId: 'f-own' })
    const grp = item('i-grp', 'Guild Sash', { scope: 'group', id: 'g1', name: 'The Guild' }, { archivedAt: '2026-09-01T00:00:00.000Z' })
    const gen = item('i-gen', 'Plain Boots', { scope: 'general', id: null, name: 'Quilltap General' })
    mockLoadPool.mockResolvedValue({ byId: new Map([own, grp, gen].map((i) => [i.id, i])) })

    const repos = makeRepos({ id: CHAR, name: 'Ada' }, [
      file('f-own', ['i-own'], { createdAt: '2026-10-01T00:00:00.000Z', meta: { width: 512, height: 768 } }),
      file('f-grp', ['i-grp'], { createdAt: '2026-10-03T00:00:00.000Z' }),
      file('f-gen', ['i-gen'], { createdAt: '2026-10-02T00:00:00.000Z' }),
      file('f-upload', ['i-own'], { meta: { source: 'UPLOADED' } }),
      file('f-doc', ['i-own'], { meta: { category: 'DOCUMENT' } }),
      file('f-bare', ['i-own'], { meta: null }),
      file('f-stray', ['not-reachable']),
    ])
    repos.docMountLinkMeta.findModerationBySha256s.mockResolvedValue([
      { sha256: 'sha-f-grp', linkId: 'f-grp', generationModeration: 'uncensored' },
    ])

    const result = await listWardrobeGalleryImages(repos, CHAR)

    expect(mockLoadPool).toHaveBeenCalledWith(repos, CHAR, { mountPointIds: [], unread: [] })
    expect(repos.docMountLinkMeta.findLinksBySubjects).toHaveBeenCalledWith(['i-own', 'i-grp', 'i-gen'])
    expect(result.total).toBe(3)
    expect(result.entries.map((e) => e.fileId)).toEqual(['f-grp', 'f-gen', 'f-own'])

    const [grpEntry, genEntry, ownEntry] = result.entries
    expect(grpEntry).toMatchObject({
      itemTitle: 'Guild Sash',
      scope: 'group',
      locationLabel: 'Group · The Guild',
      itemArchived: true,
      isCurrentItemImage: false,
      generationModeration: 'uncensored',
    })
    expect(genEntry.locationLabel).toBe('Shared · Quilltap General')
    expect(ownEntry).toMatchObject({
      itemTitle: 'Velvet Coat',
      locationLabel: OWN_WARDROBE_LABEL,
      isCurrentItemImage: true,
      url: '/api/v1/files/f-own',
      thumbnailUrl: '/api/v1/files/f-own?action=thumbnail',
      fileName: 'f-own.webp',
      mimeType: 'image/webp',
      fileSizeBytes: 100,
      width: 512,
      height: 768,
      createdAt: '2026-10-01T00:00:00.000Z',
      generationPrompt: 'prompt for f-own',
      generationModeration: null,
    })
  })

  it('marks a picture current when its item still names it by a retired row id, through the alias (refactor 4.17 Phase 5)', async () => {
    const own = item('i-own', 'Velvet Coat', { scope: 'character', id: CHAR, name: '' }, { imageFileId: 'f-own' })
    mockLoadPool.mockResolvedValue({ byId: new Map([[own.id, own]]) })
    const repos = makeRepos({ id: CHAR, name: 'Ada' }, [file('link-own', ['i-own'])], { 'f-own': 'link-own' })

    const result = await listWardrobeGalleryImages(repos, CHAR)

    expect(result.entries).toHaveLength(1)
    expect(result.entries[0]).toMatchObject({
      fileId: 'link-own',
      url: '/api/v1/files/link-own',
      isCurrentItemImage: true,
    })
  })

  it('goes on without the mark on a picture named by a retired id when the aliases cannot be read', async () => {
    const own = item('i-own', 'Velvet Coat', { scope: 'character', id: CHAR, name: '' }, { imageFileId: 'f-own' })
    const hat = item('i-hat', 'Hat', { scope: 'character', id: CHAR, name: '' }, { imageFileId: 'link-hat' })
    mockLoadPool.mockResolvedValue({ byId: new Map([[own.id, own], [hat.id, hat]]) })
    const repos = makeRepos({ id: CHAR, name: 'Ada' }, [file('link-own', ['i-own']), file('link-hat', ['i-hat'])], { 'f-own': 'link-own' })
    const broken = fakeRepositories()
    broken.failReads('docMountLinkAliases', 'findLinkIdsByLegacyFileIds')
    repos.docMountLinkAliases = broken.container.docMountLinkAliases

    const { entries } = await listWardrobeGalleryImages(repos, CHAR)
    expect(new Map(entries.map((e) => [e.fileId, e.isCurrentItemImage]))).toEqual(new Map([['link-own', false], ['link-hat', true]]))
  })

  it('lists the pictures without the Uncensored badge when the verdicts cannot be read', async () => {
    const own = item('i-own', 'Velvet Coat', { scope: 'character', id: CHAR, name: '' })
    mockLoadPool.mockResolvedValue({ byId: new Map([[own.id, own]]) })
    const repos = makeRepos({ id: CHAR, name: 'Ada' }, [file('link-own', ['i-own'])])
    const broken = fakeRepositories()
    broken.failReads('docMountLinkMeta', 'findModerationBySha256s')
    repos.docMountLinkMeta.findModerationBySha256s = broken.container.docMountLinkMeta.findModerationBySha256s

    const { entries } = await listWardrobeGalleryImages(repos, CHAR)
    expect(entries.map((e) => [e.fileId, e.generationModeration])).toEqual([['link-own', null]])
  })

  it('shows a picture filed for two reachable items once', async () => {
    const a = item('i-a', 'Coat', { scope: 'character', id: CHAR, name: '' })
    const b = item('i-b', 'Hat', { scope: 'character', id: CHAR, name: '' })
    mockLoadPool.mockResolvedValue({ byId: new Map([[a.id, a], [b.id, b]]) })
    const repos = makeRepos({ id: CHAR, name: 'Ada' }, [file('link-both', ['i-a', 'i-b'])])

    const result = await listWardrobeGalleryImages(repos, CHAR)

    expect(result.entries.map((e) => [e.fileId, e.itemId])).toEqual([['link-both', 'i-a']])
  })

  it('returns nothing for an archived character without reading the pool', async () => {
    const repos = makeRepos({ id: CHAR, archivedAt: '2026-09-01T00:00:00.000Z' }, [])
    await expect(listWardrobeGalleryImages(repos, CHAR)).resolves.toEqual({ entries: [], total: 0 })
    expect(mockLoadPool).not.toHaveBeenCalled()
  })

  it('throws for a missing character', async () => {
    const repos = makeRepos(null, [])
    await expect(listWardrobeGalleryImages(repos, CHAR)).rejects.toThrow('Character not found')
  })

  it('skips the file lookup when the pool is empty', async () => {
    mockLoadPool.mockResolvedValue({ byId: new Map() })
    const repos = makeRepos({ id: CHAR }, [])
    await expect(listWardrobeGalleryImages(repos, CHAR)).resolves.toEqual({ entries: [], total: 0 })
    expect(repos.docMountLinkMeta.findLinksBySubjects).not.toHaveBeenCalled()
  })
})
