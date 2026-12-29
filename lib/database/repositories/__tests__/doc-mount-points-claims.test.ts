/**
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

import { DocMountPointsRepository, MountPointNameTakenError } from '../doc-mount-points.repository'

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
    await repo.updateLastScanned(a.id, { files: 1, bytes: 1, linkChunks: 1 })
    expect(await repo.beginScan(a.id)).toBe(true)
  })

  it('does not claim a store that is not there', async () => {
    expect(await repo.beginScan('00000000-0000-4000-8000-000000000000')).toBe(false)
  })
})

// A count, a rename or a settings change is not the claim's to end, and none of
// them may carry back a copy of the row it read a moment earlier.
describe('a write beside a claim', () => {
  const totals = { files: 4, bytes: 40, linkChunks: 9 }

  it.each<[string, (id: string) => Promise<unknown>]>([
    ['the watcher\'s recount', (id) => repo.updateTotals(id, totals)],
    ['a change of store type', (id) => repo.update(id, { storeType: 'character' })],
  ])('%s leaves a scan claimed at the same moment in place', async (_what, write) => {
    const a = await repo.create(newStore('Lore'))
    // The claim lands between the write's read of the row and its own statement.
    const reader = repo as unknown as { readForUpdate(id: string): Promise<unknown> }
    const read = reader.readForUpdate.bind(repo)
    let claimed = false
    const spy = jest.spyOn(reader, 'readForUpdate').mockImplementation(async (id) => {
      const row = await read(id)
      if (!claimed) claimed = await repo.beginScan(id)
      return row
    })
    await write(a.id)
    spy.mockRestore()
    expect(claimed).toBe(true)
    expect(statusOf(a.id).scanStatus).toBe('scanning')
    expect(await repo.beginConversion(a.id, 'converting')).toBe(false)
  })

  it('a recount changes the counts and nothing else', async () => {
    const a = await repo.create(newStore('Lore'))
    await repo.beginScan(a.id)
    await repo.updateTotals(a.id, totals)
    expect(await repo.findById(a.id)).toMatchObject({
      fileCount: 4, chunkCount: 9, totalSizeBytes: 40, scanStatus: 'scanning',
    })
    expect((await repo.findById(a.id))?.lastScannedAt ?? null).toBeNull()
  })
})

describe('updateSettingsUnlessConverting', () => {
  it('writes the settings it is given, as the ordinary reads expect them', async () => {
    const a = await repo.create(newStore('Lore', { mountType: 'filesystem', basePath: '/srv/lore', includePatterns: ['*.md'] }))
    const settings = { basePath: '/srv/other', mountType: 'obsidian' as const, excludePatterns: ['.git', 'a "quoted" one'], enabled: false }
    expect(await repo.updateSettingsUnlessConverting(a.id, settings)).toBe(true)
    expect(await repo.findById(a.id)).toMatchObject({ name: 'Lore', includePatterns: ['*.md'], ...settings })
  })

  it.each(['converting', 'deconverting'] as const)('writes nothing while the store is %s', async (status) => {
    const a = await repo.create(newStore('Lore'))
    await repo.beginConversion(a.id, status)
    expect(await repo.updateSettingsUnlessConverting(a.id, { enabled: false })).toBe(false)
    expect(await repo.findById(a.id)).toMatchObject({ enabled: true, conversionStatus: status })
  })

  it('is accepted during a scan, and leaves the scan its claim', async () => {
    const a = await repo.create(newStore('Lore'))
    await repo.beginScan(a.id)
    expect(await repo.updateSettingsUnlessConverting(a.id, { enabled: false })).toBe(true)
    expect(statusOf(a.id).scanStatus).toBe('scanning')
  })

  it('writes a name and a store type with the settings, and keeps the name given up', async () => {
    const a = await repo.create(newStore('Lore', { mountType: 'filesystem', basePath: '/srv/lore' }))
    const patch = { name: 'Tales', storeType: 'character' as const, basePath: '/srv/tales' }
    expect(await repo.updateSettingsUnlessConverting(a.id, patch)).toBe(true)
    expect(await repo.findById(a.id)).toMatchObject({ ...patch, formerNames: ['Lore'] })
  })

  it('writes nothing at all when another store holds the name', async () => {
    const a = await repo.create(newStore('Lore', { mountType: 'filesystem', basePath: '/srv/lore' }))
    await repo.create(newStore('Tales'))
    const before = await repo.findById(a.id)
    await expect(
      repo.updateSettingsUnlessConverting(a.id, { name: 'tales', storeType: 'character', basePath: '/srv/other' }),
    ).rejects.toBeInstanceOf(MountPointNameTakenError)
    expect(await repo.findById(a.id)).toEqual(before)
  })

  it('does not rename a converting store when the patch also names a setting', async () => {
    const a = await repo.create(newStore('Lore'))
    await repo.beginConversion(a.id, 'converting')
    expect(await repo.updateSettingsUnlessConverting(a.id, { name: 'Tales', enabled: false })).toBe(false)
    expect(await repo.findById(a.id)).toMatchObject({ name: 'Lore', enabled: true })
  })

  it('renames and retypes a converting store when the patch names nothing else', async () => {
    const a = await repo.create(newStore('Lore'))
    await repo.beginConversion(a.id, 'converting')
    expect(await repo.updateSettingsUnlessConverting(a.id, { name: 'Tales', storeType: 'character' })).toBe(true)
    expect(await repo.findById(a.id)).toMatchObject({ name: 'Tales', storeType: 'character', conversionStatus: 'converting' })
  })

  it('answers false for a store that does not exist', async () => {
    expect(await repo.updateSettingsUnlessConverting('00000000-0000-4000-8000-000000000000', { enabled: false })).toBe(false)
  })
})
