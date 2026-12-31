/**
 * Where an album is, asked by code that decides something on the answer
 * (refactor 5.1, S1.P30): a disk that does not answer must not pass for "the
 * picture is in no album". Real folders and links; only the reads of the
 * `photos` entry fail.
 */

import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'

import { isInAlbum, linkedAlbumFolder } from '@/lib/photos/album-places'
import { findPhotoLinkerByHashes } from '@/lib/photos/album-picture'
import { getPhotoLinkSummaryBySha256, readPhotoLinkSummaryBySha256 } from '@/lib/photos/photo-link-summary'
import { failDiskReadsOf } from '../../../helpers/disk-fault'
import { fakeRepositories } from '../../../helpers/fake-repositories'
import { defineFence } from '../../../helpers/fence'

let root: string
let shelf: string

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'album-places-')))
  shelf = path.join(root, 'shelf')
  await fs.mkdir(path.join(shelf, 'pictures'), { recursive: true })
})

afterEach(async () => {
  jest.restoreAllMocks()
  await fs.rm(root, { recursive: true, force: true })
})

const store = () => ({ id: 'mp-shelf', name: 'Shelf', storeType: 'documents' as const, mountType: 'filesystem' as const, basePath: shelf, enabled: true, conversionStatus: 'idle' as const, lastScannedAt: null })
const repos = () => fakeRepositories({
  docMountFileLinks: {
    findBySha256: async () => [{ id: 'link-1', mountPointId: 'mp-shelf', relativePath: 'pictures/quay.webp', createdAt: '2026-01-01', extractedText: null }] as never,
  },
  docMountPoints: { findById: async () => store() as never, findExistingIds: async (ids: string[]) => new Set(ids) },
}).container
const link = { mountPointId: 'mp-shelf', relativePath: 'pictures/quay.webp' }
const inAlbum = async () => (await readPhotoLinkSummaryBySha256('sha-1', repos())).linkers.map((linker) => linker.isPhotoAlbum)
const photos = () => path.join(shelf, 'photos')

describe('the album summary a delete is decided by', () => {
  it.each(['EIO', 'EACCES'])('L345: is refused when the photos link cannot be read (%s)', async (code) => {
    await fs.symlink('pictures', photos())
    failDiskReadsOf(photos(), { code })
    await expect(inAlbum()).rejects.toMatchObject({ code })
  })

  it("L345: is refused while the store's own folder is away (an unplugged drive)", async () => {
    await fs.symlink('pictures', photos())
    await fs.rename(shelf, `${shelf}-away`)
    await expect(inAlbum()).rejects.toThrow("The store's folder does not exist")
  })

  it('says the picture is in the album when the link can be read', async () => {
    await fs.symlink('pictures', photos())
    expect(await inAlbum()).toEqual([true])
  })

  it.each<[string, () => Promise<unknown>]>([
    ['with no photos folder', async () => undefined],
    ['whose photos folder is an ordinary one', () => fs.mkdir(photos())],
    ['whose photos link leads outside it', () => fs.symlink(root, photos())],
    ['whose photos link leads outside it, to nothing', () => fs.symlink(path.join(root, 'gone'), photos())],
    ['whose photos link leads to nothing', () => fs.symlink('gone', photos())],
    ['whose photos link goes round in a circle', () => fs.symlink('photos', photos())],
    ['whose photos link leads through a file', async () => {
      await fs.writeFile(path.join(shelf, 'note.md'), 'x')
      await fs.symlink('note.md/album', photos())
    }],
  ])('says a store %s has it in no album, without a throw', async (_what, arrange) => {
    await arrange()
    expect(await inAlbum()).toEqual([false])
  })
})

describe('"is it in this album already?", which a save asks', () => {
  const already = () => findPhotoLinkerByHashes(['sha-1'], 'mp-shelf', repos())

  it('is refused when the album folder cannot be read: "no" would file a second copy', async () => {
    await fs.symlink('pictures', photos())
    expect(await already()).toMatchObject({ linkId: 'link-1' })
    failDiskReadsOf(photos())
    await expect(already()).rejects.toMatchObject({ code: 'EIO' })
  })
})

describe('the forms for display', () => {
  it('still answer "in no album" when the disk does not', async () => {
    await fs.symlink('pictures', photos())
    failDiskReadsOf(photos())
    expect(await linkedAlbumFolder(store())).toBeNull()
    expect(await isInAlbum(link, repos())).toBe(false)
    expect((await getPhotoLinkSummaryBySha256('sha-1', repos())).linkers).toMatchObject([{ isPhotoAlbum: false }])
  })
})

/** The arguments of a call, from the bracket that opens them. */
function argumentsAt(code: string, open: number): string {
  let depth = 0
  for (let at = open; at < code.length; at += 1) {
    if (code[at] === '(') depth += 1
    if (code[at] === ')' && (depth -= 1) === 0) return code.slice(open + 1, at)
  }
  return code.slice(open + 1)
}

defineFence({
  name: 'where an album is, asked in the plain form',
  door: "`{ strict: true }` (lib/photos/album-places.ts), which throws when the disk does not say; or an allowance, with what a wrong \"in no album\" costs there",
  roots: ['lib', 'server'],
  exclude: ['lib/photos/album-places.ts'],
  sees: ['lib/photos/photo-link-summary.ts', 'lib/mount-index/store-admin.ts'],
  find: ({ code }) => [...code.matchAll(/(?<!\.)\b(?:linkedAlbumFolder|albumPathTester|isInAlbum)\(/g)].flatMap((match) => {
    const args = argumentsAt(code, match.index + match[0].length - 1)
    // `isInAlbum(link.relativePath)` is a tester that a caller made, under that name.
    if (/\bstrict\b/.test(args) || /^\w+\.relativePath$/.test(args)) return []
    return [{ line: code.slice(0, match.index).split('\n').length, text: `${match[0]}${args})` }]
  }),
  allowed: {
    'lib/photos/chat-gallery.ts': 'only the label a picture has in the chat gallery',
    'lib/photos/user-gallery-service.ts': 'the gallery lists fewer pictures, and refuses to delete one it does not list',
    'lib/research/pictures.ts': 'only the words that say where a picture is',
    'lib/tools/almanack/phase4-scriptorium.ts': 'only a count of pictures in a report',
    'server/routes/v1/chats/[id]/files/route.ts': 'the picture is described afresh and not from its stored caption',
    'server/routes/v1/mount-points/[id]/files/route.ts': 'only where the store browser points for the album',
  },
  catches: ['const linked = await linkedAlbumFolder(store)', 'if (await isInAlbum(record.link, repos)) keep()', 'albumPathTester(await find(id))'],
  passes: ['linkedAlbumFolder(store, { strict: true })', 'albumPathTester(await find(id), { strict })', 'links.filter((l) => isInAlbum(l.relativePath))'],
})
