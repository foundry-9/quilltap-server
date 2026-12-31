/**
 * An operator reindex and a conversion to a database store both read a
 * folder-backed store's files by the paths its index rows name. What is at a
 * path on disk need not be what was indexed there, so both place the path
 * inside the store's folder by its real location (`resolveFsAbsolute`, and
 * the conversion's `containedPath`), not only by its spelling: the rule the
 * scanner and the file operations hold.
 */

jest.mock('@/lib/mount-index/store-write-guard', () => jest.requireActual('@/__tests__/helpers/stores-switched-on').storesSwitchedOn())
jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: jest.fn(() => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() })),
}))
jest.mock('@/lib/logger', () => {
  const mock: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  mock.child = jest.fn(() => mock)
  return { logger: mock }
})
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))
// The scanner is real: it is the reindex's one indexer of a file on disk (#426).
jest.mock('@/lib/database/backends/sqlite/mount-index-client', () => ({ getRawMountIndexDatabase: jest.fn() }))
jest.mock('@/lib/mount-index/realtime', () => ({ publishMountChange: jest.fn() }))
jest.mock('@/lib/mount-index/post-write-reindex', () => ({ reindexAfterDatabaseWrite: jest.fn() }))
jest.mock('@/lib/mount-index/persistent-target', () => ({ assertPersistentTarget: jest.fn() }))

import fs from 'fs'
import os from 'os'
import path from 'path'
import { reindexLinks } from '@/lib/mount-index/reindex'
import { convertMountPointToDatabase, ConvertIncompleteError } from '@/lib/mount-index/conversion'
import { getRepositories } from '@/lib/repositories/factory'
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client'
import type { DocMountPoint } from '@/lib/schemas/mount-index.types'

const OUTSIDE_TEXT = 'words kept in a file that is not in the store'
const INSIDE_TEXT = 'words kept in a file that is in the store'

let root: string
let storeDir: string
let outsideDir: string
let store: DocMountPoint

function row(relativePath: string, id: string) {
  return {
    id,
    fileId: `file-${id}`,
    mountPointId: 'mp-1',
    relativePath,
    fileName: path.basename(relativePath),
    folderId: null,
    fileType: 'markdown',
    extractionStatus: 'none',
    chunkCount: 0,
    sha256: 'indexed-earlier',
  }
}

function makeRepos(rows: ReturnType<typeof row>[]) {
  const repos = {
    docMountFileLinks: {
      findMovedByConversion: jest.fn(async () => []),
      findByMountPointId: jest.fn(async () => rows),
      findByMountPointAndPath: jest.fn(async (_mountPointId: string, relativePath: string) =>
        rows.find(r => r.relativePath === relativePath) ?? null),
      linkFilesystemFile: jest.fn(async (input: { relativePath: string }) => ({ id: `link-${input.relativePath}` })),
      update: jest.fn(async () => null),
      linkDocumentContent: jest.fn(async (input: { relativePath: string }) => ({
        file: { id: `db-${input.relativePath}`, fileType: 'markdown' },
      })),
      linkBlobContent: jest.fn(async (input: { relativePath: string }) => ({
        file: { id: `db-${input.relativePath}`, fileType: 'blob' },
      })),
      deleteWithGC: jest.fn(async () => true),
    },
    docMountFiles: {
      findByMountPointId: jest.fn(async () => rows),
    },
    docMountChunks: {
      replaceForLink: jest.fn(async () => 1),
    },
  }
  jest.mocked(getRepositories).mockReturnValue(repos as never)
  // The conversion's strict count of the store's links.
  jest.mocked(getRawMountIndexDatabase).mockReturnValue({
    prepare: () => ({ get: () => ({ c: rows.length }) }),
  } as never)
  return repos
}

/** A conversion that could not move every file refuses; its result names them. */
async function incompleteConvert(): Promise<ConvertIncompleteError['result']> {
  const failure = await convertMountPointToDatabase(store).then(() => null, e => e)
  expect(failure).toBeInstanceOf(ConvertIncompleteError)
  return (failure as ConvertIncompleteError).result
}

/** Everything handed to a repository, as one string. */
function everythingWritten(repos: ReturnType<typeof makeRepos>): string {
  return JSON.stringify([
    repos.docMountChunks.replaceForLink.mock.calls,
    repos.docMountFileLinks.update.mock.calls,
    repos.docMountFileLinks.linkFilesystemFile.mock.calls,
    repos.docMountFileLinks.linkDocumentContent.mock.calls,
    repos.docMountFileLinks.linkBlobContent.mock.calls,
  ])
}

beforeEach(() => {
  jest.clearAllMocks()
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'store-read-boundary-')))
  storeDir = path.join(root, 'store')
  outsideDir = path.join(root, 'elsewhere')
  fs.mkdirSync(path.join(storeDir, 'notes'), { recursive: true })
  fs.mkdirSync(outsideDir)
  fs.writeFileSync(path.join(storeDir, 'notes', 'inside.md'), `# Inside\n\n${INSIDE_TEXT}\n`)
  fs.writeFileSync(path.join(outsideDir, 'private.md'), `# Private\n\n${OUTSIDE_TEXT}\n`)
  store = {
    id: 'mp-1',
    name: 'Notes',
    mountType: 'filesystem',
    basePath: storeDir,
    enabled: true,
    includePatterns: [],
    excludePatterns: [],
  } as unknown as DocMountPoint
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

describe('an operator reindex of a folder-backed store', () => {
  it('reads and chunks a file that is in the store', async () => {
    const repos = makeRepos([row('notes/inside.md', 'l-1')])

    const result = await reindexLinks(store)

    expect(result).toMatchObject({ processed: 1, succeeded: 1, failed: 0 })
    expect(JSON.stringify(repos.docMountChunks.replaceForLink.mock.calls)).toContain(INSIDE_TEXT)
  })

  it('refuses a link in the folder that points at a file outside it', async () => {
    fs.symlinkSync(path.join(outsideDir, 'private.md'), path.join(storeDir, 'notes', 'leak.md'))
    const repos = makeRepos([row('notes/leak.md', 'l-1')])

    const result = await reindexLinks(store)

    expect(result).toMatchObject({ processed: 1, succeeded: 0, failed: 1 })
    expect(result.errors[0]).toMatchObject({ relativePath: 'notes/leak.md' })
    expect(result.errors[0].error).toMatch(/escapes mount boundary/)
    expect(repos.docMountChunks.replaceForLink).not.toHaveBeenCalled()
    expect(repos.docMountFileLinks.linkFilesystemFile).not.toHaveBeenCalled()
    expect(everythingWritten(repos)).not.toContain(OUTSIDE_TEXT)
  })

  it('refuses a file reached through a linked folder that leaves the store', async () => {
    fs.symlinkSync(outsideDir, path.join(storeDir, 'shared'))
    const repos = makeRepos([row('shared/private.md', 'l-1')])

    const result = await reindexLinks(store)

    expect(result).toMatchObject({ succeeded: 0, failed: 1 })
    expect(repos.docMountChunks.replaceForLink).not.toHaveBeenCalled()
    expect(everythingWritten(repos)).not.toContain(OUTSIDE_TEXT)
  })

  it('leaves the other files of the same pass alone', async () => {
    fs.symlinkSync(path.join(outsideDir, 'private.md'), path.join(storeDir, 'notes', 'leak.md'))
    const repos = makeRepos([row('notes/leak.md', 'l-1'), row('notes/inside.md', 'l-2')])

    const result = await reindexLinks(store)

    expect(result).toMatchObject({ processed: 2, succeeded: 1, failed: 1 })
    expect(repos.docMountChunks.replaceForLink).toHaveBeenCalledTimes(1)
    expect(repos.docMountChunks.replaceForLink).toHaveBeenCalledWith('l-2', 'mp-1', expect.any(Array), { forDiskFile: expect.any(String) })
  })

  it('still reads through a link that stays inside the store', async () => {
    // The rule is where the bytes really are, not whether a link is involved.
    fs.symlinkSync(path.join(storeDir, 'notes', 'inside.md'), path.join(storeDir, 'alias.md'))
    const repos = makeRepos([row('alias.md', 'l-1')])

    const result = await reindexLinks(store)

    expect(result).toMatchObject({ succeeded: 1, failed: 0 })
    expect(JSON.stringify(repos.docMountChunks.replaceForLink.mock.calls)).toContain(INSIDE_TEXT)
  })
})

describe('converting a folder-backed store to a database store', () => {
  it('takes in a file that is in the store', async () => {
    const repos = makeRepos([row('notes/inside.md', 'f-1')])

    const result = await convertMountPointToDatabase(store)

    expect(result).toMatchObject({ filesMigrated: 1, documentsWritten: 1, errors: [] })
    expect(repos.docMountFileLinks.linkDocumentContent).toHaveBeenCalledWith(
      expect.objectContaining({ relativePath: 'notes/inside.md', content: expect.stringContaining(INSIDE_TEXT) }),
    )
  })

  it('does not take in a file outside the store through a link in the folder', async () => {
    fs.symlinkSync(path.join(outsideDir, 'private.md'), path.join(storeDir, 'notes', 'leak.md'))
    const repos = makeRepos([row('notes/leak.md', 'f-1'), row('notes/inside.md', 'f-2')])

    const result = await incompleteConvert()

    expect(result.filesMigrated).toBe(1)
    expect(result.errors).toEqual([
      { relativePath: 'notes/leak.md', error: expect.stringMatching(/outside the store directory/) },
    ])
    expect(repos.docMountFileLinks.linkDocumentContent).toHaveBeenCalledTimes(1)
    expect(repos.docMountFileLinks.linkBlobContent).not.toHaveBeenCalled()
    expect(everythingWritten(repos)).not.toContain(OUTSIDE_TEXT)
  })

  it('does not take in a file reached through a linked folder that leaves the store', async () => {
    fs.symlinkSync(outsideDir, path.join(storeDir, 'shared'))
    const repos = makeRepos([row('shared/private.md', 'f-1')])

    const result = await incompleteConvert()

    expect(result.filesMigrated).toBe(0)
    expect(result.errors).toHaveLength(1)
    expect(everythingWritten(repos)).not.toContain(OUTSIDE_TEXT)
  })
})
