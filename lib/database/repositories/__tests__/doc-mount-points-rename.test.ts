/**
 * @jest-environment node
 *
 * The store repository's name chokepoint, on a real (in-memory) database:
 * `create`, `update` and `renameStores` are the only writers of a store's
 * name and of its former names, and they keep the two in step — a renamed
 * store still answers to its old name until another store takes it.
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

/** id → { name, formerNames }, straight from the table. */
const rows = (): Record<string, { name: string; formerNames: string[] }> =>
  Object.fromEntries(
    db
      .prepare('SELECT id, name, formerNames FROM doc_mount_points')
      .all()
      .map((r: any) => [r.id, { name: r.name, formerNames: JSON.parse(r.formerNames) }]),
  )

beforeEach(() => {
  jest.clearAllMocks()
  db = new Database(':memory:')
  requireMountIndexDb.mockReturnValue(db)
  repo = new DocMountPointsRepository()
})
afterEach(() => db.close())

describe('rename through update()', () => {
  it('records the name a store gives up', async () => {
    const a = await repo.create(newStore('Novel Drafts'))
    const updated = await repo.update(a.id, { name: 'Novel' })

    expect(updated?.name).toBe('Novel')
    expect(updated?.formerNames).toEqual(['Novel Drafts'])
    expect(rows()[a.id]).toEqual({ name: 'Novel', formerNames: ['Novel Drafts'] })
  })

  it('applies the other fields of the same update', async () => {
    const a = await repo.create(newStore('Novel Drafts'))
    const updated = await repo.update(a.id, { name: 'Novel', enabled: false })
    expect(updated).toMatchObject({ name: 'Novel', enabled: false, formerNames: ['Novel Drafts'] })
  })

  it('records nothing for a change of capitals', async () => {
    const a = await repo.create(newStore('lore'))
    await repo.update(a.id, { name: 'Lore' })
    expect(rows()[a.id]).toEqual({ name: 'Lore', formerNames: [] })
  })

  it('forgets a former name the store takes back', async () => {
    const a = await repo.create(newStore('Novel Drafts'))
    await repo.update(a.id, { name: 'Novel' })
    await repo.update(a.id, { name: 'Novel Drafts' })
    expect(rows()[a.id]).toEqual({ name: 'Novel Drafts', formerNames: ['Novel'] })
  })

  it('refuses a name another store holds, in any casing, and changes nothing', async () => {
    const a = await repo.create(newStore('Notes'))
    const b = await repo.create(newStore('Lore'))
    await expect(repo.update(b.id, { name: 'NOTES' })).rejects.toThrow(MountPointNameTakenError)
    expect(rows()).toEqual({
      [a.id]: { name: 'Notes', formerNames: [] },
      [b.id]: { name: 'Lore', formerNames: [] },
    })
  })

  it('lets another store take a former name, which then stops answering for the first', async () => {
    const a = await repo.create(newStore('Novel Drafts'))
    await repo.update(a.id, { name: 'Novel' })
    const b = await repo.create(newStore('Scratch'))
    await repo.update(b.id, { name: 'Novel Drafts' })
    expect(rows()).toEqual({
      [a.id]: { name: 'Novel', formerNames: [] },
      [b.id]: { name: 'Novel Drafts', formerNames: ['Scratch'] },
    })
  })

  it('ignores a caller-supplied formerNames', async () => {
    const a = await repo.create(newStore('Novel'))
    await repo.update(a.id, { formerNames: ['Forged'], enabled: false })
    expect(rows()[a.id].formerNames).toEqual([])
  })

  it('returns null for a store that does not exist', async () => {
    expect(await repo.update('00000000-0000-4000-8000-000000000000', { name: 'Anything' })).toBeNull()
  })
})

describe('a write that is not a rename', () => {
  it('cannot carry a stale name back over a rename', async () => {
    const a = await repo.create(newStore('Novel Drafts'))
    // A scan-status update built from a snapshot read before the rename…
    const findById = jest.spyOn(repo, 'findById')
    findById.mockResolvedValueOnce({ ...a })
    await repo.update(a.id, { name: 'Novel' })
    findById.mockResolvedValueOnce({ ...a }) // …still showing the old name
    await repo.updateScanStatus(a.id, 'scanning')
    findById.mockRestore()

    expect(rows()[a.id]).toEqual({ name: 'Novel', formerNames: ['Novel Drafts'] })
    expect((await repo.findById(a.id))?.scanStatus).toBe('scanning')
  })
})

describe('create()', () => {
  it('refuses a name another store holds, ignoring case', async () => {
    await repo.create(newStore('Tester Character Vault'))
    await expect(repo.create(newStore(' tester character vault'))).rejects.toThrow(MountPointNameTakenError)
  })

  it('takes a name away from the store that used to carry it', async () => {
    const a = await repo.create(newStore('Tester Character Vault'))
    await repo.update(a.id, { name: 'Tester Version 2026-09-01T100000Z Store' })
    const b = await repo.create(newStore('Tester Character Vault'))
    expect(rows()).toEqual({
      [a.id]: { name: 'Tester Version 2026-09-01T100000Z Store', formerNames: [] },
      [b.id]: { name: 'Tester Character Vault', formerNames: [] },
    })
  })

  it('keeps only the incoming former names no store here holds or used to hold', async () => {
    const a = await repo.create(newStore('Lore'))
    await repo.update(a.id, { name: 'World Lore' }) // A used to be "Lore"
    const b = await repo.create(
      newStore('Atlas', { formerNames: ['World Lore', 'lore', 'Atlas', 'Maps', 'maps', '  '] }),
    )
    expect(b.formerNames).toEqual(['Maps'])
    expect(rows()[a.id].formerNames).toEqual(['Lore'])
  })
})

describe('renameStores()', () => {
  it('swaps two names in one pass, under the unique name index', async () => {
    const orphan = await repo.create(newStore('Tester Character Vault'))
    const live = await repo.create(newStore('Tester Character Vault (2)'))
    await repo.renameStores([
      { id: orphan.id, to: 'Tester Version 2026-09-01T100000Z Store' },
      { id: live.id, to: 'Tester Character Vault' },
    ])
    expect(rows()).toEqual({
      [orphan.id]: { name: 'Tester Version 2026-09-01T100000Z Store', formerNames: [] },
      [live.id]: { name: 'Tester Character Vault', formerNames: ['Tester Character Vault (2)'] },
    })
  })

  it('refuses a plan that would leave two stores with one name, and changes nothing', async () => {
    const a = await repo.create(newStore('One'))
    const b = await repo.create(newStore('Two'))
    const c = await repo.create(newStore('Three'))
    await expect(
      repo.renameStores([
        { id: a.id, to: 'Shared' },
        { id: b.id, to: 'shared' },
      ]),
    ).rejects.toThrow(MountPointNameTakenError)
    expect(Object.values(rows()).map((r) => r.name).sort()).toEqual(['One', 'Three', 'Two'])
    expect(rows()[c.id].formerNames).toEqual([])
  })

  it('skips a store that no longer exists', async () => {
    const a = await repo.create(newStore('One'))
    await repo.renameStores([
      { id: '00000000-0000-4000-8000-000000000000', to: 'Ghost' },
      { id: a.id, to: 'Uno' },
    ])
    expect(rows()).toEqual({ [a.id]: { name: 'Uno', formerNames: ['One'] } })
  })

  it('with no renames, repairs former names that drifted from the rules', async () => {
    const a = await repo.create(newStore('Novel'))
    const b = await repo.create(newStore('Lore'))
    // Edited by hand: a name B holds, A's own name, and a duplicate.
    db.prepare('UPDATE doc_mount_points SET formerNames = ? WHERE id = ?').run(
      JSON.stringify(['Lore', 'Novel', 'Drafts', 'drafts']),
      a.id,
    )
    db.prepare('UPDATE doc_mount_points SET formerNames = ? WHERE id = ?').run('not json', b.id)
    await repo.renameStores([])
    expect(rows()).toEqual({
      [a.id]: { name: 'Novel', formerNames: ['Drafts'] },
      [b.id]: { name: 'Lore', formerNames: [] },
    })
  })
})

describe('a database from before stores kept their former names', () => {
  it('gains the column, with every store starting at none', async () => {
    db.exec(`CREATE TABLE doc_mount_points (
      "id" TEXT PRIMARY KEY, "name" TEXT NOT NULL, "basePath" TEXT NOT NULL DEFAULT '',
      "mountType" TEXT NOT NULL DEFAULT 'filesystem', "storeType" TEXT NOT NULL DEFAULT 'documents',
      "includePatterns" TEXT NOT NULL DEFAULT '[]', "excludePatterns" TEXT NOT NULL DEFAULT '[]',
      "enabled" INTEGER NOT NULL DEFAULT 1, "lastScannedAt" TEXT, "scanStatus" TEXT NOT NULL DEFAULT 'idle',
      "lastScanError" TEXT, "conversionStatus" TEXT NOT NULL DEFAULT 'idle', "conversionError" TEXT,
      "fileCount" INTEGER NOT NULL DEFAULT 0, "chunkCount" INTEGER NOT NULL DEFAULT 0,
      "totalSizeBytes" INTEGER NOT NULL DEFAULT 0, "createdAt" TEXT NOT NULL, "updatedAt" TEXT NOT NULL)`)
    db.prepare(`INSERT INTO doc_mount_points (id, name, createdAt, updatedAt) VALUES (?, ?, ?, ?)`).run(
      '11111111-1111-4111-8111-111111111111',
      'Old Store',
      '2026-01-01T00:00:00.000Z',
      '2026-01-01T00:00:00.000Z',
    )

    const found = await repo.findById('11111111-1111-4111-8111-111111111111')
    expect(found?.formerNames).toEqual([])

    await repo.update('11111111-1111-4111-8111-111111111111', { name: 'New Store' })
    expect(rows()['11111111-1111-4111-8111-111111111111']).toEqual({ name: 'New Store', formerNames: ['Old Store'] })
  })
})
