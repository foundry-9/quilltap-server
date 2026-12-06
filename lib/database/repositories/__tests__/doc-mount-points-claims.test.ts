/**
 * @jest-environment node
 *
 * The store repository's claims, on a real (in-memory) database:
 * `beginConversion` and `beginScan` are compare-and-set, so of two callers
 * that both saw an idle store only one takes it (#428).
 */

import path from 'path'

jest.mock('@/lib/logger', () => {
  const l = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() }
  l.child.mockReturnValue(l)
  return { logger: l }
})
jest.mock('@/lib/database/backends/sqlite/mount-index-guard', () => ({ requireMountIndexDb: jest.fn() }))

import { DocMountPointsRepository } from '../doc-mount-points.repository'

const { requireMountIndexDb } = jest.requireMock('@/lib/database/backends/sqlite/mount-index-guard')

// The real driver: `better-sqlite3` is auto-mocked for unit tests.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'))

let db: any
let repo: DocMountPointsRepository

const newStore = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  basePath: '',
  mountType: 'database' as const,
  storeType: 'documents' as const,
  includePatterns: [],
  excludePatterns: [],
  enabled: true,
  scanStatus: 'idle' as const,
  conversionStatus: 'idle' as const,
  fileCount: 0,
  chunkCount: 0,
  totalSizeBytes: 0,
  ...extra,
})

const statusOf = (id: string) =>
  db
    .prepare('SELECT scanStatus, conversionStatus, conversionError, lastScanError FROM doc_mount_points WHERE id = ?')
    .get(id) as { scanStatus: string; conversionStatus: string; conversionError: string | null; lastScanError: string | null }

beforeEach(() => {
  jest.clearAllMocks()
  db = new Database(':memory:')
  requireMountIndexDb.mockReturnValue(db)
  repo = new DocMountPointsRepository()
})
afterEach(() => db.close())

describe('beginConversion', () => {
  it('takes an idle store once: the second claim is refused', async () => {
    const a = await repo.create(newStore('Lore'))

    const claims = await Promise.all([repo.beginConversion(a.id, 'converting'), repo.beginConversion(a.id, 'converting')])

    expect(claims.filter(Boolean)).toHaveLength(1)
    expect(statusOf(a.id).conversionStatus).toBe('converting')
  })

  it('is refused while the other kind of conversion holds the store, and leaves its mark alone', async () => {
    const a = await repo.create(newStore('Lore'))
    expect(await repo.beginConversion(a.id, 'deconverting')).toBe(true)
    expect(await repo.beginConversion(a.id, 'converting')).toBe(false)
    expect(statusOf(a.id).conversionStatus).toBe('deconverting')
  })

  it('is refused while the store is being scanned', async () => {
    const a = await repo.create(newStore('Lore'))
    await repo.updateScanStatus(a.id, 'scanning')
    expect(await repo.beginConversion(a.id, 'converting')).toBe(false)
    expect(statusOf(a.id).conversionStatus).toBe('idle')
  })

  it('takes a store whose last conversion or scan failed, and clears the old conversion error', async () => {
    const a = await repo.create(newStore('Lore'))
    await repo.updateConversionStatus(a.id, 'error', 'no room')
    await repo.updateScanStatus(a.id, 'error', 'folder gone')

    expect(await repo.beginConversion(a.id, 'converting')).toBe(true)
    expect(statusOf(a.id)).toMatchObject({ conversionStatus: 'converting', conversionError: null, scanStatus: 'error' })
  })

  it('can be claimed again once the conversion is over', async () => {
    const a = await repo.create(newStore('Lore'))
    expect(await repo.beginConversion(a.id, 'converting')).toBe(true)
    await repo.updateConversionStatus(a.id, 'idle')
    expect(await repo.beginConversion(a.id, 'deconverting')).toBe(true)
  })

  it('claims only the store named', async () => {
    const a = await repo.create(newStore('Lore'))
    const b = await repo.create(newStore('Notes'))
    expect(await repo.beginConversion(a.id, 'converting')).toBe(true)
    expect(statusOf(b.id).conversionStatus).toBe('idle')
    expect(await repo.beginConversion(b.id, 'converting')).toBe(true)
  })

  it('does not claim a store that is not there', async () => {
    await repo.create(newStore('Lore'))
    expect(await repo.beginConversion('00000000-0000-4000-8000-000000000000', 'converting')).toBe(false)
  })

  it('keeps the store row readable through the repository', async () => {
    const a = await repo.create(newStore('Lore'))
    await repo.beginConversion(a.id, 'converting')
    expect(await repo.findById(a.id)).toMatchObject({ name: 'Lore', conversionStatus: 'converting' })
  })
})

describe('beginScan', () => {
  it('takes an idle store once: the second claim is refused', async () => {
    const a = await repo.create(newStore('Lore'))

    const claims = await Promise.all([repo.beginScan(a.id), repo.beginScan(a.id)])

    expect(claims.filter(Boolean)).toHaveLength(1)
    expect(statusOf(a.id).scanStatus).toBe('scanning')
  })

  it('is refused while a conversion holds the store', async () => {
    const a = await repo.create(newStore('Lore'))
    await repo.beginConversion(a.id, 'deconverting')
    expect(await repo.beginScan(a.id)).toBe(false)
    expect(statusOf(a.id).scanStatus).toBe('idle')
  })

  it('takes a store whose last scan failed, and clears the old error', async () => {
    const a = await repo.create(newStore('Lore'))
    await repo.updateScanStatus(a.id, 'error', 'folder gone')
    expect(await repo.beginScan(a.id)).toBe(true)
    expect(statusOf(a.id)).toMatchObject({ scanStatus: 'scanning', lastScanError: null })
  })

  it('can be claimed again once the scan is over', async () => {
    const a = await repo.create(newStore('Lore'))
    expect(await repo.beginScan(a.id)).toBe(true)
    await repo.updateLastScanned(a.id, 1, 1, 1)
    expect(await repo.beginScan(a.id)).toBe(true)
  })

  it('does not claim a store that is not there', async () => {
    expect(await repo.beginScan('00000000-0000-4000-8000-000000000000')).toBe(false)
  })
})
