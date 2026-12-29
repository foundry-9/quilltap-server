/**
 * The start-up repair of embeddings stored as text, on real SQLite: a page is
 * one unit of work.
 */

import path from 'path'

jest.mock('@/lib/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() },
}))

let mockDb: any
let mockBackend: unknown
jest.mock('@/lib/database/backends/sqlite/client', () => ({ getRawDatabase: () => mockDb }))
jest.mock('@/lib/database/manager', () => ({ getDatabaseAsync: async () => mockBackend }))
jest.mock('@/lib/database/backends/sqlite/backend', () => ({
  SQLiteBackend: class MockSQLiteBackend {
    db?: unknown
  },
}))

import { SQLiteBackend } from '@/lib/database/backends/sqlite/backend'
import { blobToFloat32 } from '@/lib/embedding/float32-conversion'
import { repairTextEmbeddings } from '@/lib/startup/repair-text-embeddings'

// The bare name is mocked in the unit suite; this is the real driver.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'))

function tableOf(name: string, rows: Record<string, string>): void {
  mockDb.exec(`CREATE TABLE "${name}" (id TEXT PRIMARY KEY, embedding BLOB)`)
  for (const [id, embedding] of Object.entries(rows)) {
    mockDb.prepare(`INSERT INTO "${name}" VALUES (?, ?)`).run(id, embedding)
  }
}
const stored = (table: string, id: string): unknown =>
  mockDb.prepare(`SELECT embedding FROM "${table}" WHERE id = ?`).pluck().get(id)

beforeEach(() => {
  mockDb = new Database(':memory:')
  mockBackend = Object.assign(new (SQLiteBackend as unknown as new () => object)(), { db: mockDb })
})
afterEach(() => mockDb.close())

describe('repairTextEmbeddings', () => {
  it('returns early when the active backend is not SQLite', async () => {
    mockBackend = {}
    const result = await repairTextEmbeddings()
    expect(result.memoriesRepaired).toBe(0)
    expect(result.durationMs).toBeGreaterThanOrEqual(0)
  })

  it('repairs JSON text embeddings in memories and never touches a leftover vector_entries table', async () => {
    tableOf('memories', { 'mem-1': '[4, 5]', 'mem-empty': '[]', 'mem-bad': '{oops' })
    tableOf('vector_entries', { 'vec-1': '[4, 5]' })

    const result = await repairTextEmbeddings()

    expect(result).toMatchObject({ memoriesRepaired: 2 })
    expect(result).not.toHaveProperty('vectorEntriesRepaired')
    expect(blobToFloat32(stored('memories', 'mem-1') as Buffer)).toHaveLength(2)
    expect(stored('memories', 'mem-empty')).toBeNull()
    // What cannot be read is cleared, so that it does not start the repair at every boot.
    expect(stored('memories', 'mem-bad')).toBeNull()
    expect(stored('vector_entries', 'vec-1')).toBe('[4, 5]')
  })

  it('repairs help_docs embeddings stored in the index-keyed object shape', async () => {
    // The legacy hot-reload bug wrote some embeddings via JSON.stringify(Float32Array),
    // producing {"0":..,"1":..} rather than an array. The old repair could not parse
    // these and nulled them (data loss); they must now convert to BLOB.
    const objectShape = JSON.stringify(new Float32Array([0.1, 0.2, 0.3, 0.4]))
    expect(objectShape.startsWith('{')).toBe(true)
    tableOf('help_docs', { 'doc-array': '[0.5, 0.6]', 'doc-object': objectShape })

    const result = await repairTextEmbeddings()

    expect(result.helpDocsRepaired).toBe(2)
    expect(blobToFloat32(stored('help_docs', 'doc-array') as Buffer)).toHaveLength(2)
    expect(blobToFloat32(stored('help_docs', 'doc-object') as Buffer)).toHaveLength(4)
  })

  it('leaves a page as it was when one of its rows cannot be written', async () => {
    tableOf('memories', { a: '[1, 2]', b: '[3, 4]' })
    mockDb.exec(`CREATE TRIGGER refused BEFORE UPDATE ON memories WHEN NEW.id = 'b' BEGIN SELECT RAISE(ABORT, 'refused'); END`)
    await repairTextEmbeddings()
    expect([stored('memories', 'a'), stored('memories', 'b')]).toEqual(['[1, 2]', '[3, 4]'])
  })
})
