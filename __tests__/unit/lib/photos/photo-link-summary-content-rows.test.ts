/**
 * Who has a picture whose bytes have more than one content row (refactor 5.1,
 * S1.P31). Bytes on disk never share a row with bytes in the database, so the
 * same picture in a database store and in a folder has two rows for one hash.
 * The real repositories, over a real mount index and a real folder.
 */

import { createHash } from 'crypto'
import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'

// The real binding, by its absolute path (TESTING_GUIDE.md).
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'))

import { createRepositories } from '@/lib/database/repositories'
import { getPhotoLinkSummaryBySha256, readPhotoLinkSummaryBySha256 } from '@/lib/photos/photo-link-summary'
import { defineFence } from '../../../helpers/fence'

const BYTES = Buffer.from('the lighthouse at Skerrow, painted')
const SHA = createHash('sha256').update(BYTES).digest('hex')

type MountIndexGlobals = { __quilltapMountIndexDatabase?: unknown; __quilltapMountIndexDegraded?: boolean }

let db: { close(): void; exec(sql: string): void }
let shelf: string
let repos: ReturnType<typeof createRepositories>

beforeEach(async () => {
  db = new Database(':memory:')
  Object.assign(globalThis as MountIndexGlobals, { __quilltapMountIndexDatabase: db, __quilltapMountIndexDegraded: false })
  shelf = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'link-summary-')))
  repos = createRepositories()
  // The tables are made on first use.
  await repos.docMountFiles.findById('seed')
  await repos.docMountFolders.findByMountPointId('seed')
  await repos.docMountBlobs.findByFileId('seed')
  await repos.docMountDocuments.findByFileId('seed')
})

afterEach(async () => {
  db.close()
  delete (globalThis as MountIndexGlobals).__quilltapMountIndexDatabase
  delete (globalThis as MountIndexGlobals).__quilltapMountIndexDegraded
  await fs.rm(shelf, { recursive: true, force: true })
})

const store = (name: string, basePath = '') => repos.docMountPoints.create({
  name, basePath, mountType: basePath ? 'filesystem' : 'database', storeType: 'documents', includePatterns: [], excludePatterns: [],
  enabled: true, scanStatus: 'idle', conversionStatus: 'idle', fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
} as never)

async function inDatabase(mountPointId: string, relativePath: string) {
  const { link } = await repos.docMountFileLinks.linkBlobContent({
    mountPointId, relativePath, fileName: path.basename(relativePath), folderId: null, originalFileName: null,
    originalMimeType: 'image/webp', storedMimeType: 'image/webp', sha256: SHA, data: BYTES, normalizeImages: false,
  } as never)
  return link
}

const inFolder = (mountPointId: string, relativePath: string) => repos.docMountFileLinks.linkFilesystemFile({
  mountPointId, relativePath, fileName: path.basename(relativePath), fileType: 'blob', sha256: SHA,
  fileSizeBytes: BYTES.length, lastModified: '2026-01-01T00:00:00.000Z',
} as never)

/** The Lantern's copy first, then one in the album of a store kept in a folder. */
async function twoContentRows() {
  const drawn = await inDatabase((await store('Lantern Backgrounds')).id, 'generated/skerrow.webp')
  const kept = await inFolder((await store('Shelf', shelf)).id, 'photos/skerrow.webp')
  expect(kept.fileId).not.toBe(drawn.fileId)
  return { drawn, kept }
}

it.each([
  ['the summary a delete is decided by', readPhotoLinkSummaryBySha256],
  ['the summary for display', getPhotoLinkSummaryBySha256],
])('L384: %s names the links of every content row the bytes have', async (_which, summaryOf) => {
  const { drawn, kept } = await twoContentRows()
  const summary = await summaryOf(SHA, repos)
  expect(summary.count).toBe(2)
  expect(Object.fromEntries(summary.linkers.map((linker) => [linker.linkId, linker.isPhotoAlbum]))).toEqual({
    [drawn.id]: false,
    [kept.id]: true,
  })
})

it('names each link of one content row once, and none for bytes no store holds', async () => {
  const lantern = await store('Lantern Backgrounds')
  await inDatabase(lantern.id, 'generated/a.webp')
  await inDatabase(lantern.id, 'generated/b.webp')
  const summary = await readPhotoLinkSummaryBySha256(SHA, repos)
  expect(summary.linkers.map((linker) => linker.relativePath).sort()).toEqual(['generated/a.webp', 'generated/b.webp'])
  expect(await readPhotoLinkSummaryBySha256('0'.repeat(64), repos)).toEqual({ count: 0, linkers: [] })
})

it('is refused when the links cannot be read, where the display summary is empty', async () => {
  await twoContentRows()
  db.exec('ALTER TABLE doc_mount_files RENAME COLUMN sha256 TO gone')
  await expect(readPhotoLinkSummaryBySha256(SHA, repos)).rejects.toThrow('sha256')
  expect(await getPhotoLinkSummaryBySha256(SHA, repos)).toEqual({ count: 0, linkers: [] })
})

defineFence({
  name: 'one content row, asked for by its hash',
  door: '`docMountFileLinks.findBySha256`, which answers the links of every content row those bytes have',
  roots: ['lib', 'server'],
  sees: ['lib/photos/photo-link-summary.ts', 'lib/photos/auto-describe-attachment.ts'],
  find: /\bdocMountFiles\s*\??\.\s*findBySha256\b/,
  allowed: {
    'lib/photos/auto-describe-attachment.ts': 'asks the described file\'s own row as well, so only a copy of another kind goes without a description',
  },
  catches: ['const file = await repos.docMountFiles.findBySha256(sha256)', 'await getRepositories()\n  .docMountFiles\n  .findBySha256(hash)'],
  passes: ['await repos.docMountFileLinks.findBySha256(sha256)', 'await repos.docMountFiles.findById(link.fileId)'],
})
