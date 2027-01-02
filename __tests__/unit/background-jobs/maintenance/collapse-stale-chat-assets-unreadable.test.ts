/**
 * The stale-chat sweep keeps a picture it cannot judge (refactor 5.1, S1.P2).
 *
 * It deletes for good, with nobody to ask, so "no character uses it", "no album
 * holds it" and "the chat does not show it" must each be what a read found, and
 * never what a failed one answers. The reads are the real ones: the characters'
 * over a real database, the others broken by `failReads`.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})
jest.mock('@/lib/background-jobs/maintenance/retention-constants', () => ({
  resolveStaleChatDays: async () => 30,
  retentionCutoff: (days: number, now: number) => new Date(now - days * 24 * 60 * 60 * 1000),
}))
jest.mock('@/lib/instance-settings', () => ({ getBuiltInStoreIdOrThrow: async () => 'mp-lantern' }))
jest.mock('@/lib/mount-index/file-ops', () => ({ deleteFile: jest.fn() }))

import { randomUUID } from 'crypto'
import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'
import { collapseStaleChatAssets } from '@/lib/background-jobs/maintenance/collapse-stale-chat-assets'
import { deleteFile } from '@/lib/mount-index/file-ops'
import { characterRows } from '../../../helpers/character-rows'
import { failDiskReadsOf } from '../../../helpers/disk-fault'
import { useFakeRepositories, type FakeRepositories } from '../../../helpers/fake-repositories'

const NOW = Date.parse('2026-12-01T00:00:00.000Z')
const LONG_AGO = '2026-06-01T00:00:00.000Z'
const CHAT = 'chat-stale'
const PORTRAIT = randomUUID()
const OLD_BACKDROP = randomUUID()
const SHOWN = randomUUID()

interface Picture { id: string; sha256: string; mountPointId?: string; subject?: boolean; relativePath?: string; fileId?: string }

let rows: ReturnType<typeof characterRows>
let repos: FakeRepositories
let pictures: Picture[]
/** The stores whose rows are there and do not validate. */
let damagedStores: Set<string>
/** The stores kept in a folder, and where. */
let folders: Map<string, string>

const linkOf = ({ id, sha256, mountPointId = 'mp-lantern', relativePath = `generated/${id}.webp`, fileId = `content-${sha256}` }: Picture) => ({
  id, sha256, mountPointId, fileId, relativePath, fileName: `${id}.webp`,
  originalMimeType: 'image/webp', originalFileName: 'story_background_1700000000000.webp', fileSizeBytes: 100, createdAt: LONG_AGO, extractedText: null,
})
const links = () => pictures.map(linkOf) as never[]
const pick = (test: (link: ReturnType<typeof linkOf>) => boolean) => (links() as ReturnType<typeof linkOf>[]).filter(test) as never

const deleted = () => jest.mocked(deleteFile).mock.calls.map(([file]) => file.relativePath.slice('generated/'.length, -'.webp'.length))

beforeEach(() => {
  jest.mocked(deleteFile).mockReset().mockImplementation(async ({ mountPointId, relativePath }) =>
    ({ deleted: true, mountPointId, path: relativePath }) as never)
  pictures = [{ id: PORTRAIT, sha256: 'sha-portrait' }, { id: OLD_BACKDROP, sha256: 'sha-old' }]
  damagedStores = new Set()
  folders = new Map()
  rows = characterRows()
  repos = useFakeRepositories({
    characters: rows.stubs,
    chats: {
      findAll: async () => [{ id: CHAT, updatedAt: LONG_AGO, storyBackgroundImageId: SHOWN, characterAvatars: {} }] as never,
      getLastPlayedMessageAt: async () => LONG_AGO,
      findById: async (id) => ({ id, updatedAt: LONG_AGO, storyBackgroundImageId: SHOWN, characterAvatars: {} }) as never,
      findAttachmentUsesInSlices: async () => ({ uses: [], readTo: null }),
      findShownPictures: async () => [],
      findExistingIds: async () => new Set(),
    },
    projects: { findNamesAndStores: async () => [] },
    users: { findImages: async () => [] },
    avatarTimeline: { findImagesNamed: async () => new Set() },
    docMountLinkAliases: { findLegacyFileIdsByLinkId: async () => [] },
    docMountLinkMeta: {
      findLinksBySubjects: async () => new Map([[CHAT, pictures.filter((p) => p.subject !== false).map((p) => p.id)]]),
      findByLinkIds: async (ids) => new Map(ids.map((linkId) => [linkId, { linkId, source: 'GENERATED', category: 'IMAGE', tags: [], createdAt: LONG_AGO }])) as never,
      findByLinkIdsOrThrow: async (ids) => new Map(ids.map((linkId) => [linkId, { linkId, source: 'GENERATED', category: 'IMAGE', tags: [], createdAt: LONG_AGO }])) as never,
      findSubjectsByLinkIds: async () => new Map(),
      findFilingTimes: async () => new Map(pictures.map((p) => [p.id, LONG_AGO])),
    },
    docMountFileLinks: {
      findByIdsWithContent: async (ids) => pick((link) => ids.includes(link.id)),
      findByIdWithContent: async (id) => (pick((link) => link.id === id) as unknown[])[0] as never ?? null,
      findBySha256: async (sha256) => pick((link) => link.sha256 === sha256),
    },
    docMountPoints: {
      findById: async (id) => damagedStores.has(id)
        ? null
        : { id, name: id, storeType: id.startsWith('vault') ? 'character' : 'documents', mountType: folders.has(id) ? 'filesystem' : 'database', basePath: folders.get(id) ?? '' } as never,
      findExistingIds: async (ids) => new Set(ids),
    },
    docMountDocuments: { findManyByMountPointsAndPath: async () => [], findManyByMountPointsInFolder: async () => [] },
  })
})

afterEach(() => rows.close())

it('reaps a superseded picture nothing uses', async () => {
  expect((await collapseStaleChatAssets(NOW)).filesDeleted).toBe(2)
  expect(deleted()).toEqual([PORTRAIT, OLD_BACKDROP])
})

it('L008: keeps the portrait of a character whose vault cannot be read, and goes on', async () => {
  rows.add({ name: 'Ottoline', defaultImageId: PORTRAIT, vaultId: randomUUID() })
  await collapseStaleChatAssets(NOW)
  expect(deleted()).toEqual([OLD_BACKDROP])
})

it('L008: keeps every picture when the characters cannot be read', async () => {
  rows.add({ name: 'Ottoline', defaultImageId: PORTRAIT })
  rows.breakReads()
  expect(await collapseStaleChatAssets(NOW)).toMatchObject({ staleChats: 1, chatsCollapsed: 0, filesDeleted: 0 })
  expect(deleted()).toEqual([])
})

it("L008: keeps every picture while a character's list of avatars does not parse", async () => {
  rows.add({ name: 'Barnaby', overrides: `[{"chatId":"chat-9","imageId":"${PORTRAIT}"` })
  await collapseStaleChatAssets(NOW)
  expect(deleted()).toEqual([])
})

it.each([
  ['its links', 'docMountFileLinks', 'findBySha256'],
  ['their stores', 'docMountPoints', 'findById'],
] as const)('keeps a picture saved to a vault when %s cannot be read', async (_what, repo, method) => {
  pictures = [{ id: PORTRAIT, sha256: 'sha-1' }, { id: randomUUID(), sha256: 'sha-1', mountPointId: 'vault-1', subject: false }]
  repos.failReads(repo, method as never)
  await collapseStaleChatAssets(NOW)
  expect(deleted()).toEqual([])
})

it('keeps a picture that is also in a store whose row is damaged: it may be a vault', async () => {
  pictures = [{ id: PORTRAIT, sha256: 'sha-1' }, { id: randomUUID(), sha256: 'sha-1', mountPointId: 'vault-1', subject: false }]
  damagedStores.add('vault-1')
  await collapseStaleChatAssets(NOW)
  expect(deleted()).toEqual([])
})

it('L384: keeps a picture whose copy in an album has a content row of its own', async () => {
  pictures = [
    { id: PORTRAIT, sha256: 'sha-1' },
    // Bytes on disk never share a content row with bytes in the database.
    { id: randomUUID(), sha256: 'sha-1', fileId: 'content-on-disk', mountPointId: 'mp-shelf', relativePath: 'photos/kept.webp', subject: false },
    { id: OLD_BACKDROP, sha256: 'sha-old' },
  ]
  await collapseStaleChatAssets(NOW)
  expect(deleted()).toEqual([OLD_BACKDROP])
})

it('reaps nothing when the picture the chat shows cannot be read', async () => {
  // A second link to the bytes the chat shows: only their hash protects it.
  pictures = [{ id: OLD_BACKDROP, sha256: 'sha-shown' }, { id: SHOWN, sha256: 'sha-shown', subject: false }]
  repos.failReads('docMountFileLinks', 'findByIdWithContent')
  await collapseStaleChatAssets(NOW)
  expect(deleted()).toEqual([])
})

describe('an album whose photos folder is a link', () => {
  let shelf: string

  beforeEach(async () => {
    shelf = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sweep-album-')))
    await fs.mkdir(path.join(shelf, 'restored', 'story-backgrounds'), { recursive: true })
    await fs.symlink('restored/story-backgrounds', path.join(shelf, 'photos'))
    folders.set('mp-shelf', shelf)
  })

  afterEach(async () => {
    jest.restoreAllMocks()
    await fs.rm(shelf, { recursive: true, force: true })
  })

  it.each([
    ['another link to its bytes is there', () => [
      { id: PORTRAIT, sha256: 'sha-1' },
      { id: randomUUID(), sha256: 'sha-1', mountPointId: 'mp-shelf', relativePath: 'restored/story-backgrounds/kept.webp', subject: false },
    ]],
    ['it is there itself', () => [{ id: PORTRAIT, sha256: 'sha-1', mountPointId: 'mp-shelf', relativePath: 'restored/story-backgrounds/kept.webp' }]],
    // No hash, so no summary is asked: the link alone is judged.
    ['it is there itself and has no hash', () => [{ id: PORTRAIT, sha256: '', mountPointId: 'mp-shelf', relativePath: 'restored/story-backgrounds/kept.webp' }]],
  ])('L345: keeps a picture when the link cannot be read and %s, and goes on', async (_where, filed) => {
    pictures = [...filed(), { id: OLD_BACKDROP, sha256: 'sha-old' }]
    failDiskReadsOf(path.join(shelf, 'photos'))
    await collapseStaleChatAssets(NOW)
    expect(deleted()).toEqual([OLD_BACKDROP])
  })
})
