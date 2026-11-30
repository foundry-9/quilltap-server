/**
 * @jest-environment node
 *
 * reconcileStoreNames applies the naming plan to the mount-index database in
 * one transaction, under the unique name index — including a swap of names
 * between two stores, which a one-pass rename would trip over (bug 186). It
 * goes through the repository's rename door, so every rename leaves the old
 * name behind as a former name unless another store now holds it.
 */

import path from 'path'

jest.mock('@/lib/logger', () => {
  const l = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() }
  l.child.mockReturnValue(l)
  return { logger: l }
})
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }))
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))
jest.mock('@/lib/database/backends/sqlite/mount-index-client', () => ({
  getRawMountIndexDatabase: jest.fn(),
  isMountIndexDegraded: jest.fn(() => false),
}))
jest.mock('@/lib/database/backends/sqlite/mount-index-guard', () => ({ requireMountIndexDb: jest.fn() }))

import { reconcileStoreNames } from '@/lib/mount-index/reconcile-store-names'
import { DocMountPointsRepository } from '@/lib/database/repositories/doc-mount-points.repository'

const { getRepositories } = jest.requireMock('@/lib/repositories/factory')
const { getRawMountIndexDatabase } = jest.requireMock('@/lib/database/backends/sqlite/mount-index-client')
const { requireMountIndexDb } = jest.requireMock('@/lib/database/backends/sqlite/mount-index-guard')
const { publishRealtime } = jest.requireMock('@/lib/realtime/bus')

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'))

let db: any
let repo: DocMountPointsRepository
let characters: Array<{ id: string; name: string; characterDocumentMountPointId: string | null; createdAt: string }>

const ORPHAN = '11111111-1111-4111-8111-111111111111'
const LIVE = '22222222-2222-4222-8222-222222222222'

beforeEach(() => {
  jest.clearAllMocks()
  delete process.env.QUILLTAP_JOB_CHILD
  db = new Database(':memory:')
  getRawMountIndexDatabase.mockReturnValue(db)
  requireMountIndexDb.mockReturnValue(db)
  repo = new DocMountPointsRepository()
  characters = []
  getRepositories.mockReturnValue({
    docMountPoints: repo,
    characters: { findAllRaw: async () => characters },
  })
})
afterEach(() => db.close())

const insert = (id: string, name: string, createdAt: string) =>
  repo.create(
    {
      name,
      basePath: '',
      mountType: 'database',
      storeType: 'character',
      includePatterns: [],
      excludePatterns: [],
      enabled: true,
      scanStatus: 'idle',
      conversionStatus: 'idle',
      fileCount: 0,
      chunkCount: 0,
      totalSizeBytes: 0,
    },
    { id, createdAt },
  )
const stores = () =>
  Object.fromEntries(
    db
      .prepare('SELECT id, name, formerNames FROM doc_mount_points')
      .all()
      .map((r: any) => [r.id, { name: r.name, formerNames: JSON.parse(r.formerNames) }]),
  )

it('swaps the plain name from an orphan to the live vault without tripping the index', async () => {
  await insert(ORPHAN, 'Tester Character Vault', '2026-09-01T10:00:00.000Z')
  await insert(LIVE, 'Tester Character Vault (2)', '2026-10-01T10:00:00.000Z')
  characters = [{ id: 't', name: 'Tester', characterDocumentMountPointId: LIVE, createdAt: '2026-01-01T00:00:00.000Z' }]

  const result = await reconcileStoreNames('test')

  expect(result.renamed).toHaveLength(2)
  expect(stores()).toEqual({
    // The live vault holds the plain name now, so the orphan does not keep it.
    [ORPHAN]: { name: 'Tester Version 2026-09-01T100000Z Store', formerNames: [] },
    [LIVE]: { name: 'Tester Character Vault', formerNames: ['Tester Character Vault (2)'] },
  })
  expect(publishRealtime).toHaveBeenCalledWith('mountPoints')
  expect((await reconcileStoreNames('again')).renamed).toEqual([])
})

it('leaves the old name behind when a vault follows its character through a rename', async () => {
  await insert(LIVE, 'Tester Character Vault', '2026-10-01T10:00:00.000Z')
  characters = [{ id: 't', name: 'Testy', characterDocumentMountPointId: LIVE, createdAt: '2026-01-01T00:00:00.000Z' }]

  await reconcileStoreNames('character-renamed')

  expect(stores()).toEqual({
    [LIVE]: { name: 'Testy Character Vault', formerNames: ['Tester Character Vault'] },
  })
})

it('repairs former names that drifted, even with nothing to rename', async () => {
  await insert(LIVE, 'Tester Character Vault', '2026-10-01T10:00:00.000Z')
  characters = [{ id: 't', name: 'Tester', characterDocumentMountPointId: LIVE, createdAt: '2026-01-01T00:00:00.000Z' }]
  db.prepare('UPDATE doc_mount_points SET formerNames = ? WHERE id = ?').run(
    JSON.stringify(['Tester Character Vault', 'Old Tester']),
    LIVE,
  )

  const result = await reconcileStoreNames('boot')

  expect(result.renamed).toEqual([])
  expect(stores()[LIVE].formerNames).toEqual(['Old Tester'])
  expect(publishRealtime).not.toHaveBeenCalled()
})

it('does nothing in the job child', async () => {
  await insert(ORPHAN, 'Tester Character Vault', '2026-09-01T10:00:00.000Z')
  process.env.QUILLTAP_JOB_CHILD = '1'
  expect(await reconcileStoreNames('test')).toEqual({ renamed: [], skippedReason: 'job-child' })
  expect(stores()[ORPHAN].name).toBe('Tester Character Vault')
})
