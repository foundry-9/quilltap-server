/**
 * Stray files: bytes loose in the instance's files directory, in no store.
 * `lib/files/stray-files.ts` is the one place that says which files are
 * stray and what filing or discarding them does. From refactor 4.17 Phase 11
 * it reads the directory itself (no `files` rows), so these tests run on a
 * real temporary `files/` directory; the stores are mocked repositories.
 */

import fs from 'fs'
import os from 'os'
import path from 'path'
import { createHash } from 'crypto'
import sharp from 'sharp'

const mockFilesDir = { current: '' }

// The real storage manager reads and deletes the loose files (jest.setup mocks
// it for everyone else). It keeps the directory it first opened, so the suite
// uses one temporary directory and empties it between tests.
jest.unmock('@/lib/file-storage/manager')

jest.mock('@/lib/paths', () => ({
  ...jest.requireActual('@/lib/paths'),
  getFilesDir: () => mockFilesDir.current,
}))

jest.mock('@/lib/logger', () => {
  const log: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  log.child = jest.fn(() => log)
  return { logger: log }
})

jest.mock('@/lib/file-storage/user-uploads-bridge', () => ({
  writeUserUploadToMountStore: jest.fn(),
}))

jest.mock('@/lib/mount-index/reach', () => ({
  resolveProjectStore: jest.fn(),
}))

jest.mock('@/lib/instance-settings', () => ({
  isFileReferenceRetargetDone: jest.fn(),
}))

import {
  resetStrayHashCacheForTests,
  settleStrayFiles,
  StrayFilesNotReadyError,
  surveyStrayFiles,
} from '@/lib/files/stray-files'
import { writeUserUploadToMountStore } from '@/lib/file-storage/user-uploads-bridge'
import { resolveProjectStore } from '@/lib/mount-index/reach'
import { transcodeToWebP } from '@/lib/mount-index/blob-transcode'
import { isFileReferenceRetargetDone } from '@/lib/instance-settings'
import { fileStorageManager } from '@/lib/file-storage/manager'

const mockWrite = writeUserUploadToMountStore as jest.Mock
const mockResolveProjectStore = resolveProjectStore as jest.Mock
const mockRetargetDone = isFileReferenceRetargetDone as jest.Mock

const PROJECT_WITH_STORE = '11111111-1111-4111-8111-111111111111'
const PROJECT_WITHOUT_STORE = '22222222-2222-4222-8222-222222222222'
const ARCHIVE_ID = '33333333-3333-4333-8333-333333333333'
const NO_SUCH_PROJECT = '44444444-4444-4444-8444-444444444444'

const sha = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')

function put(relativePath: string, content: Buffer | string): void {
  const absolute = path.join(mockFilesDir.current, ...relativePath.split('/'))
  fs.mkdirSync(path.dirname(absolute), { recursive: true })
  fs.writeFileSync(absolute, content)
}

const exists = (relativePath: string) => fs.existsSync(path.join(mockFilesDir.current, ...relativePath.split('/')))

/**
 * Repositories where this content is held by some store: each entry's hash is
 * held, and its byte length is among the stored sizes.
 */
function makeRepos(stored: Array<Buffer | string> = [], stores: Array<{ id: string; mountType: string; basePath: string }> = []) {
  const held = new Set(stored.map((content) => sha(content)))
  const sizes = [...new Set(stored.map((content) => Buffer.byteLength(content)))]
  return {
    docMountFileLinks: {
      findBySha256: jest.fn(async (hash: string) => (held.has(hash) ? [{ id: `link-${hash.slice(0, 6)}` }] : [])),
    },
    docMountFiles: {
      listLinkedContentSizes: jest.fn(async () => sizes),
    },
    characters: {},
    projects: {},
    groups: {},
    docMountPoints: {
      findAllOrThrow: jest.fn(async () => stores),
    },
  }
}

type Repos = Parameters<typeof surveyStrayFiles>[0]
const asRepos = (repos: ReturnType<typeof makeRepos>) => repos as unknown as Repos

beforeAll(() => {
  mockFilesDir.current = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-strays-'))
})

afterAll(() => {
  fs.rmSync(mockFilesDir.current, { recursive: true, force: true })
})

beforeEach(() => {
  jest.clearAllMocks()
  jest.restoreAllMocks()
  resetStrayHashCacheForTests()
  mockRetargetDone.mockResolvedValue(true)
  fs.mkdirSync(mockFilesDir.current, { recursive: true })
  for (const entry of fs.readdirSync(mockFilesDir.current)) {
    fs.rmSync(path.join(mockFilesDir.current, entry), { recursive: true, force: true })
  }
  mockWrite.mockImplementation(async (input: { filename: string }) => ({
    linkId: 'link-new',
    relativePath: `recovered/${input.filename}`,
  }))
  mockResolveProjectStore.mockImplementation(async (id: string) => {
    if (id === PROJECT_WITH_STORE) return { status: 'ok', store: { id: 'mp-1' } }
    if (id === PROJECT_WITHOUT_STORE) return { status: 'unset', store: null }
    return { status: 'no-project', store: null }
  })
})

describe('surveyStrayFiles', () => {
  it('counts nothing in an empty directory', async () => {
    expect(await surveyStrayFiles(asRepos(makeRepos()))).toEqual({
      strayCount: 0, duplicateCount: 0, uniqueCount: 0, totalSize: 0, uniqueSize: 0, waitingForStartupFiling: false,
    })
  })

  it('tells a copy of stored bytes from a file held nowhere else', async () => {
    put('dropped/notes.txt', 'held nowhere else')
    put('_general/letter.txt', 'already in a store')

    const survey = await surveyStrayFiles(asRepos(makeRepos(['already in a store'])))

    expect(survey).toEqual({
      strayCount: 2,
      duplicateCount: 1,
      uniqueCount: 1,
      totalSize: 'held nowhere else'.length + 'already in a store'.length,
      uniqueSize: 'held nowhere else'.length,
      waitingForStartupFiling: false,
    })
  })

  it('skips the scanner\'s skip list: thumbnails, migration archives, hidden files and sidecars', async () => {
    put('_thumbnails/55555555-5555-4555-8555-555555555555_150.webp', 'thumb')
    put(`${PROJECT_WITH_STORE}_doc_store_archive/old.txt`, 'safety net')
    put(`${PROJECT_WITH_STORE}_doc_store_archive_v2/old.txt`, 'second safety net')
    put('_general/_uploads_archive/old.txt', 'safety net')
    put('.DS_Store', 'finder')
    put('loose.png.meta.json', '{}')

    expect((await surveyStrayFiles(asRepos(makeRepos()))).strayCount).toBe(0)
  })

  it('skips an archive bundle directory, by its bundle or its sidecar', async () => {
    put(`${ARCHIVE_ID}/character-archive.qtap`, 'encrypted bundle')
    put('66666666-6666-4666-8666-666666666666/bundle.json', '{}')

    expect((await surveyStrayFiles(asRepos(makeRepos()))).strayCount).toBe(0)
    // An archive directory is never asked about as a project's.
    expect(mockResolveProjectStore).not.toHaveBeenCalled()
  })

  it('leaves a project\'s legacy directory alone only while the project names no store', async () => {
    put(`${PROJECT_WITHOUT_STORE}/chapter-one.md`, 'live project file')
    put(`${PROJECT_WITH_STORE}/chapter-two.md`, 'left behind')
    put(`${NO_SUCH_PROJECT}/chapter-three.md`, 'nobody\'s')

    const survey = await surveyStrayFiles(asRepos(makeRepos()))

    expect(survey.strayCount).toBe(2)
    expect(survey.uniqueCount).toBe(2)
    expect(mockResolveProjectStore).toHaveBeenCalledWith(
      PROJECT_WITHOUT_STORE, expect.objectContaining({ requireEnabled: false }), expect.anything(),
    )
  })

  it('leaves a directory alone when its project cannot be looked up', async () => {
    put(`${PROJECT_WITH_STORE}/chapter-two.md`, 'left behind')
    mockResolveProjectStore.mockRejectedValue(new Error('database is locked'))

    expect((await surveyStrayFiles(asRepos(makeRepos()))).strayCount).toBe(0)
  })

  it('counts a picture\'s original as unique when a store holds only its WebP transcode', async () => {
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 200, g: 40, b: 40 } } }).png().toBuffer()
    put('story-backgrounds/sunset.png', png)
    const stored = await transcodeToWebP(png, 'image/png')
    expect(stored.sha256).not.toBe(sha(png))

    const repos = makeRepos([stored.data])
    // Make the original's size one a store holds too, so it is hashed and compared.
    repos.docMountFiles.listLinkedContentSizes.mockResolvedValue([stored.sizeBytes, png.length])

    const survey = await surveyStrayFiles(asRepos(repos))

    expect(survey).toMatchObject({ strayCount: 1, duplicateCount: 0, uniqueCount: 1, uniqueSize: png.length })
  })

  it('counts nothing and reads nothing until the start-up filing has finished', async () => {
    put('dropped/notes.txt', 'held nowhere else')
    put('_general/letter.txt', 'already in a store')
    mockRetargetDone.mockResolvedValue(false)
    const repos = makeRepos(['already in a store'])

    expect(await surveyStrayFiles(asRepos(repos))).toEqual({
      strayCount: 0, duplicateCount: 0, uniqueCount: 0, totalSize: 0, uniqueSize: 0, waitingForStartupFiling: true,
    })
    expect(repos.docMountFiles.listLinkedContentSizes).not.toHaveBeenCalled()
    expect(mockResolveProjectStore).not.toHaveBeenCalled()
  })

  it('hashes no file whose size matches neither stored content nor another stray', async () => {
    put('dropped/one.txt', 'a')
    put('dropped/three.txt', 'abc')
    const readRaw = jest.spyOn(fileStorageManager, 'readRaw')
    const repos = makeRepos(['xy'])

    expect(await surveyStrayFiles(asRepos(repos))).toMatchObject({ strayCount: 2, uniqueCount: 2, duplicateCount: 0 })
    expect(readRaw).not.toHaveBeenCalled()
    expect(repos.docMountFileLinks.findBySha256).not.toHaveBeenCalled()
  })

  it('hashes a file whose size matches stored content, and calls it unique when the bytes differ', async () => {
    put('dropped/same-size.txt', 'xz')
    const readRaw = jest.spyOn(fileStorageManager, 'readRaw')

    expect(await surveyStrayFiles(asRepos(makeRepos(['xy'])))).toMatchObject({ uniqueCount: 1, duplicateCount: 0 })
    expect(readRaw).toHaveBeenCalledWith('dropped/same-size.txt')
  })

  it('does not read an unchanged file again on the next survey, and does once it changes', async () => {
    put('_general/letter.txt', 'already in a store')
    const readRaw = jest.spyOn(fileStorageManager, 'readRaw')
    const repos = asRepos(makeRepos(['already in a store']))

    await surveyStrayFiles(repos)
    expect(readRaw).toHaveBeenCalledTimes(1)

    expect(await surveyStrayFiles(repos)).toMatchObject({ duplicateCount: 1 })
    expect(readRaw).toHaveBeenCalledTimes(1)

    // Same size, new bytes and a new modification time: hashed afresh.
    put('_general/letter.txt', 'ALREADY IN A STORE')
    const later = new Date(Date.now() + 60_000)
    fs.utimesSync(path.join(mockFilesDir.current, '_general', 'letter.txt'), later, later)
    expect(await surveyStrayFiles(repos)).toMatchObject({ duplicateCount: 0, uniqueCount: 1 })
    expect(readRaw).toHaveBeenCalledTimes(2)
  })

  it('counts a file made at the top of files/, where a terminal starts, as a stray', async () => {
    put('scratch-from-terminal.txt', 'typed in a shell')

    expect(await surveyStrayFiles(asRepos(makeRepos()))).toMatchObject({ strayCount: 1, uniqueCount: 1 })
  })

  it('counts a second loose copy of the same bytes as a duplicate, not a second unique file', async () => {
    put('a/first.txt', 'twins')
    put('b/second.txt', 'twins')

    expect(await surveyStrayFiles(asRepos(makeRepos()))).toMatchObject({
      strayCount: 2, duplicateCount: 1, uniqueCount: 1, uniqueSize: 'twins'.length,
    })
  })
})

describe('settleStrayFiles', () => {
  it('files a unique stray under recovered/ as an upload, then removes the loose file', async () => {
    put('dropped/notes.txt', 'held nowhere else')

    const outcome = await settleStrayFiles(asRepos(makeRepos()), 'file')

    expect(mockWrite).toHaveBeenCalledWith(expect.objectContaining({
      filename: 'notes.txt',
      content: Buffer.from('held nowhere else'),
      contentType: 'text/plain',
      subfolder: 'recovered',
      meta: { category: 'DOCUMENT', source: 'UPLOADED', tags: [] },
    }))
    expect(exists('dropped/notes.txt')).toBe(false)
    expect(outcome).toMatchObject({ mode: 'file', filed: 1, discarded: 0, errors: [] })
  })

  it('leaves a folder-backed store\'s own files alone when its folder is inside files/', async () => {
    const chapter = '# Chapter One\n\nIt was a dark and stormy night.\n'
    put('manuscripts/chapter-01.md', chapter)
    put('manuscripts/cover-notes.bin', 'not matched by the store patterns')
    put('dropped/notes.txt', 'held nowhere else')
    const stores = [
      { id: 'mp-folder', mountType: 'filesystem', basePath: path.join(mockFilesDir.current, 'manuscripts') },
      { id: 'mp-db', mountType: 'database', basePath: '' },
    ]

    const outcome = await settleStrayFiles(asRepos(makeRepos([chapter], stores)), 'discard')

    expect(exists('manuscripts/chapter-01.md')).toBe(true)
    expect(exists('manuscripts/cover-notes.bin')).toBe(true)
    expect(exists('dropped/notes.txt')).toBe(false)
    expect(outcome).toMatchObject({ discarded: 1 })
  })

  it('leaves all of files/ alone when a store\'s folder holds files/ itself', async () => {
    put('dropped/notes.txt', 'held nowhere else')
    const stores = [{ id: 'mp-wide', mountType: 'obsidian', basePath: path.dirname(mockFilesDir.current) }]

    const survey = await surveyStrayFiles(asRepos(makeRepos([], stores)))

    expect(survey.strayCount).toBe(0)
  })

  it('settles nothing when the stores cannot be read', async () => {
    put('dropped/notes.txt', 'held nowhere else')
    const repos = makeRepos()
    repos.docMountPoints.findAllOrThrow.mockRejectedValue(new Error('mount index unavailable'))

    await expect(settleStrayFiles(asRepos(repos), 'discard')).rejects.toThrow('mount index unavailable')
    expect(exists('dropped/notes.txt')).toBe(true)
  })

  it('removes duplicates in either mode and files nothing for them', async () => {
    put('_general/letter.txt', 'already in a store')

    const outcome = await settleStrayFiles(asRepos(makeRepos(['already in a store'])), 'file')

    expect(mockWrite).not.toHaveBeenCalled()
    expect(exists('_general/letter.txt')).toBe(false)
    expect(outcome).toMatchObject({ filed: 0, discarded: 1 })
  })

  it('discards unique strays under discard, writing nothing', async () => {
    put('dropped/notes.txt', 'held nowhere else')
    put('dropped/again.txt', 'also nowhere else')

    const outcome = await settleStrayFiles(asRepos(makeRepos()), 'discard')

    expect(mockWrite).not.toHaveBeenCalled()
    expect(exists('dropped/notes.txt')).toBe(false)
    expect(exists('dropped/again.txt')).toBe(false)
    expect(outcome).toMatchObject({ mode: 'discard', filed: 0, discarded: 2, errors: [] })
  })

  it('files only one of two loose copies and removes the other', async () => {
    put('a/first.txt', 'twins')
    put('b/second.txt', 'twins')

    const outcome = await settleStrayFiles(asRepos(makeRepos()), 'file')

    expect(mockWrite).toHaveBeenCalledTimes(1)
    expect(mockWrite).toHaveBeenCalledWith(expect.objectContaining({ filename: 'first.txt' }))
    expect(exists('a/first.txt')).toBe(false)
    expect(exists('b/second.txt')).toBe(false)
    expect(outcome).toMatchObject({ filed: 1, discarded: 1 })
  })

  it('files a picture\'s original whose WebP a store holds, keeping it, in file mode', async () => {
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 40, g: 200, b: 40 } } }).png().toBuffer()
    put('story-backgrounds/meadow.png', png)
    const stored = await transcodeToWebP(png, 'image/png')

    const outcome = await settleStrayFiles(asRepos(makeRepos([stored.data])), 'file')

    expect(mockWrite).toHaveBeenCalledWith(expect.objectContaining({
      filename: 'meadow.png',
      content: png,
      subfolder: 'recovered',
      meta: expect.objectContaining({ category: 'IMAGE' }),
    }))
    expect(outcome).toMatchObject({ filed: 1, discarded: 0, duplicateCount: 0, uniqueCount: 1 })
  })

  it('refuses to settle, touching nothing, until the start-up filing has finished', async () => {
    put('dropped/notes.txt', 'held nowhere else')
    put('_general/letter.txt', 'already in a store')
    mockRetargetDone.mockResolvedValue(false)

    for (const mode of ['file', 'discard'] as const) {
      await expect(settleStrayFiles(asRepos(makeRepos(['already in a store'])), mode)).rejects.toBeInstanceOf(StrayFilesNotReadyError)
    }
    expect(mockWrite).not.toHaveBeenCalled()
    expect(exists('dropped/notes.txt')).toBe(true)
    expect(exists('_general/letter.txt')).toBe(true)
  })

  it('never touches what is not stray', async () => {
    put(`${ARCHIVE_ID}/character-archive.qtap`, 'encrypted bundle')
    put(`${PROJECT_WITHOUT_STORE}/chapter-one.md`, 'live project file')
    put('_thumbnails/55555555-5555-4555-8555-555555555555_150.webp', 'thumb')

    const outcome = await settleStrayFiles(asRepos(makeRepos()), 'discard')

    expect(outcome.discarded).toBe(0)
    expect(exists(`${ARCHIVE_ID}/character-archive.qtap`)).toBe(true)
    expect(exists(`${PROJECT_WITHOUT_STORE}/chapter-one.md`)).toBe(true)
    expect(exists('_thumbnails/55555555-5555-4555-8555-555555555555_150.webp')).toBe(true)
  })

  it('records a file that fails, keeps its loose copy, and carries on with the rest', async () => {
    put('dropped/bad.txt', 'will not file')
    put('dropped/good.txt', 'files fine')
    mockWrite.mockImplementation(async (input: { filename: string }) => {
      if (input.filename === 'bad.txt') throw new Error('Quilltap Uploads mount has not been provisioned')
      return { linkId: 'link-new', relativePath: `recovered/${input.filename}` }
    })

    const outcome = await settleStrayFiles(asRepos(makeRepos()), 'file')

    expect(outcome.filed).toBe(1)
    expect(outcome.errors).toEqual(['dropped/bad.txt: Quilltap Uploads mount has not been provisioned'])
    expect(exists('dropped/bad.txt')).toBe(true)
    expect(exists('dropped/good.txt')).toBe(false)
  })
})

/**
 * Terminals used to start in `files/`, and a program may be writing there while
 * the strays are settled. Only what was read or judged is removed.
 */
describe('settleStrayFiles, while something else writes to files/', () => {
  const read = (relativePath: string) => fs.readFileSync(path.join(mockFilesDir.current, ...relativePath.split('/')), 'utf-8')

  it('keeps a file that is saved again while its copy is being stored, and names it', async () => {
    put('dropped/log.txt', 'first lines')
    mockWrite.mockImplementationOnce(async (input: { filename: string }) => {
      put('dropped/log.txt', 'first lines, and more')
      return { linkId: 'link-new', relativePath: `recovered/${input.filename}` }
    })
    const repos = asRepos(makeRepos())

    const outcome = await settleStrayFiles(repos, 'file')

    expect(read('dropped/log.txt')).toBe('first lines, and more')
    expect(outcome.filed).toBe(0)
    expect(outcome.errors).toEqual([expect.stringMatching(/^dropped\/log\.txt: .*changed.*recovered\//)])
    // It is offered again, and filed then.
    expect(await surveyStrayFiles(repos)).toMatchObject({ uniqueCount: 1 })
    expect(await settleStrayFiles(repos, 'file')).toMatchObject({ filed: 1, errors: [] })
    expect(exists('dropped/log.txt')).toBe(false)
  })

  it('keeps a copy that is overwritten after it was judged one', async () => {
    put('_general/letter.txt', 'already in a store')
    const repos = makeRepos(['already in a store'])
    repos.docMountFileLinks.findBySha256.mockImplementationOnce(async () => {
      put('_general/letter.txt', 'something new, held nowhere')
      return [{ id: 'link-1' }]
    })

    const outcome = await settleStrayFiles(asRepos(repos), 'file')

    expect(read('_general/letter.txt')).toBe('something new, held nowhere')
    expect(outcome).toMatchObject({ discarded: 0 })
    expect(outcome.errors).toEqual([expect.stringContaining('_general/letter.txt: ')])
  })

  it('keeps a unique file that is overwritten after it was counted, under discard', async () => {
    put('dropped/notes.txt', 'held nowhere else')
    const repos = makeRepos()
    repos.docMountFiles.listLinkedContentSizes.mockImplementationOnce(async () => {
      put('dropped/notes.txt', 'written after the count')
      return []
    })

    const outcome = await settleStrayFiles(asRepos(repos), 'discard')

    expect(read('dropped/notes.txt')).toBe('written after the count')
    expect(outcome).toMatchObject({ discarded: 0 })
    expect(outcome.errors).toHaveLength(1)
  })

  it('keeps a copy when the file it is a copy of has left the store', async () => {
    put('_general/letter.txt', 'was in a store')
    const repos = makeRepos(['was in a store'])
    repos.docMountFileLinks.findBySha256.mockResolvedValueOnce([{ id: 'link-1' }]).mockResolvedValue([])

    const outcome = await settleStrayFiles(asRepos(repos), 'file')

    expect(read('_general/letter.txt')).toBe('was in a store')
    expect(outcome).toMatchObject({ discarded: 0 })
    expect(outcome.errors).toHaveLength(1)
  })

  it('keeps the second of two loose copies when the first is overwritten meanwhile', async () => {
    put('a/first.txt', 'twins')
    put('b/second.txt', 'twins')
    const readRaw = fileStorageManager.readRaw.bind(fileStorageManager)
    let overwritten = false
    jest.spyOn(fileStorageManager, 'readRaw').mockImplementation(async (key: string) => {
      const bytes = await readRaw(key)
      if (key === 'b/second.txt' && !overwritten) {
        overwritten = true
        put('a/first.txt', 'no longer a twin')
      }
      return bytes
    })

    const outcome = await settleStrayFiles(asRepos(makeRepos()), 'file')

    expect(read('b/second.txt')).toBe('twins')
    expect(outcome.errors).toEqual([expect.stringContaining('b/second.txt: ')])
    // The first is filed as it now is.
    expect(mockWrite).toHaveBeenCalledTimes(1)
    expect(mockWrite).toHaveBeenCalledWith(expect.objectContaining({ content: Buffer.from('no longer a twin') }))
  })

  it('removes both of two loose copies of a stored file', async () => {
    put('a/first.txt', 'twins')
    put('b/second.txt', 'twins')

    expect(await settleStrayFiles(asRepos(makeRepos(['twins'])), 'file')).toMatchObject({ discarded: 2, errors: [] })
    expect(exists('a/first.txt') || exists('b/second.txt')).toBe(false)
  })

  it('does not call it a failure when a file it was to remove has gone', async () => {
    put('dropped/notes.txt', 'held nowhere else')
    const repos = makeRepos()
    repos.docMountFiles.listLinkedContentSizes.mockImplementationOnce(async () => {
      fs.rmSync(path.join(mockFilesDir.current, 'dropped', 'notes.txt'))
      return []
    })

    expect(await settleStrayFiles(asRepos(repos), 'discard')).toMatchObject({ errors: [] })
  })

  it('takes the old sidecar of a file it removes', async () => {
    put('dropped/notes.txt', 'held nowhere else')
    put('dropped/notes.txt.meta.json', '{}')

    await settleStrayFiles(asRepos(makeRepos()), 'discard')

    expect(exists('dropped/notes.txt')).toBe(false)
    expect(exists('dropped/notes.txt.meta.json')).toBe(false)
  })
})
