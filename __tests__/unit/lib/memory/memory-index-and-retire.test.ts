/**
 * Memory refactor Phase B — the index gets an owner; one deletion.
 *
 * - `memoryIndex` round-trips against real memory rows: upsert → search →
 *   setTier → hot-only search → remove, and a reload reads tiers from the rows
 *   so a cold row stays cold (bug 205 closed structurally).
 * - The per-character cache's first load is memoised.
 * - `retireMemories` scrubs all three link columns, retires a digest with its
 *   last member (except under retention), and under `keep: 'manual'` spares
 *   MANUAL rows, cold rows and a digest that still has a member.
 * - Grep-tests (invariant 5): nothing outside `index-store/` imports the
 *   vector cache, calls `updateTierBulk` or writes an embedding through
 *   `updateForCharacter`; nothing outside `retire.ts` calls `bulkDeleteUnsafe`.
 *
 * The SQL runs against a real in-memory SQLite table.
 */

import fs from 'fs'
import path from 'path'
import { readSourceFiles } from '../../../helpers/source-tree'

jest.unmock('@/lib/embedding/vector-store')

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}))

jest.mock('@/lib/database/manager', () => ({
  __esModule: true,
  rawQuery: jest.fn(),
  getDatabase: jest.fn(),
  getDatabaseAsync: jest.fn(),
  initializeDatabase: jest.fn(),
}))

jest.mock('@/lib/database/backends/sqlite/client', () => ({
  getRawDatabase: jest.fn(),
}))

jest.mock('@/lib/realtime/bus', () => ({
  publishRealtime: jest.fn(),
}))

jest.mock('@/lib/memory/commonplace-mirror', () => ({
  mirrorCommonplaceForSubjects: jest.fn(async () => 0),
}))

jest.mock('@/lib/logger', () => {
  const make = (): Record<string, unknown> => ({
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(),
    child: jest.fn(() => make()),
  })
  return { logger: make() }
})

import { rawQuery } from '@/lib/database/manager'
import { getRawDatabase } from '@/lib/database/backends/sqlite/client'
import { getRepositories } from '@/lib/repositories/factory'
import { publishRealtime } from '@/lib/realtime/bus'
import { MemoriesRepository } from '@/lib/database/repositories/memories.repository'
import { float32ToBlob } from '@/lib/embedding/float32-conversion'
import { getVectorStoreManager } from '@/lib/embedding/vector-store'
import { memoryIndex } from '@/lib/memory/index-store'
import { setMemoryIndexChildListener } from '@/lib/memory/index-store/child-cache'
import { retireMemories, retireChatMemories, scrubDanglingMemoryLinks } from '@/lib/memory/retire'

// Real binding by absolute root path — a bare require resolves to the suite-wide mock.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'))

const CHAR = 'char-1'
/** The text a vector was made from. The repository below does not compare it; the real one does. */
const madeFrom = 'hash-of-the-row'
let db: InstanceType<typeof Database>

function vec(...xs: number[]): Float32Array {
  const v = Float32Array.from(xs)
  const norm = Math.hypot(...xs) || 1
  return v.map((x) => x / norm)
}

function seed(rows: Array<Record<string, unknown>>) {
  const insert = db.prepare(`INSERT INTO memories
    (id, characterId, aboutCharacterId, chatId, tier, source, supersededById, supersededAt, consolidatedFrom, relatedMemoryIds, embedding, updatedAt, keystone)
    VALUES (@id, @characterId, @aboutCharacterId, @chatId, @tier, @source, @supersededById, @supersededAt, @consolidatedFrom, @relatedMemoryIds, @embedding, @updatedAt, @keystone)`)
  for (const r of rows) {
    insert.run({
      characterId: CHAR, aboutCharacterId: null, chatId: null, tier: 'hot', source: 'AUTO',
      supersededById: null, supersededAt: null, consolidatedFrom: '[]', relatedMemoryIds: '[]',
      updatedAt: '2026-01-01T00:00:00.000Z', keystone: 0,
      ...r,
      embedding: r.embedding instanceof Float32Array ? float32ToBlob(r.embedding) : (r.embedding ?? null),
    })
  }
}

function read(id: string) {
  return db.prepare('SELECT * FROM memories WHERE id = ?').get(id) as Record<string, unknown> | undefined
}

function ids(column: string, id: string): string[] {
  return JSON.parse((read(id)?.[column] as string) ?? '[]')
}

function rowAsMemory(row: Record<string, unknown>) {
  return {
    ...row,
    consolidatedFrom: JSON.parse((row.consolidatedFrom as string) ?? '[]'),
    relatedMemoryIds: JSON.parse((row.relatedMemoryIds as string) ?? '[]'),
  }
}

/** The repository surface the index and the retirement chokepoint use, on the real table. */
function installRepos() {
  const real = new MemoriesRepository()
  const memories = {
    findIndexRowsByCharacterId: jest.fn((c: string) => real.findIndexRowsByCharacterId(c)),
    findDigestsContainingMembers: jest.fn((c: string[], m: string[]) => real.findDigestsContainingMembers(c, m)),
    findIdsSupersededByAny: jest.fn((c: string[], d: string[]) => real.findIdsSupersededByAny(c, d)),
    removeConsolidatedMembers: jest.fn((c: string, d: string, m: string[]) => real.removeConsolidatedMembers(c, d, m)),
    removeRelatedMemoryIdsEverywhere: jest.fn((list: string[]) => real.removeRelatedMemoryIdsEverywhere(list)),
    findStoredRowsByChatId: jest.fn(async (chatId: string) =>
      (db.prepare('SELECT * FROM memories WHERE chatId = ?').all(chatId) as Record<string, unknown>[]).map(rowAsMemory)),
    updateForCharacter: jest.fn(async (_c: string, id: string, patch: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(patch)) {
        const value = v instanceof Float32Array ? float32ToBlob(v) : Array.isArray(v) ? JSON.stringify(v) : v
        db.prepare(`UPDATE memories SET "${k}" = ? WHERE id = ?`).run(value, id)
      }
      const row = read(id)
      return row ? rowAsMemory(row) : null
    }),
    updateTierBulk: jest.fn(async (_c: string, list: string[], tier: string, extra: Record<string, unknown> = {}) => {
      for (const id of list) {
        db.prepare('UPDATE memories SET tier = ? WHERE id = ?').run(tier, id)
        if (extra.supersededById !== undefined) {
          db.prepare('UPDATE memories SET supersededById = ?, supersededAt = NULL WHERE id = ?')
            .run(extra.supersededById, id)
        }
      }
      return list.length
    }),
    bulkDeleteUnsafe: jest.fn(async (_c: string, list: string[]) => {
      let n = 0
      for (const id of list) n += db.prepare('DELETE FROM memories WHERE id = ?').run(id).changes
      return n
    }),
  }
  ;(getRepositories as jest.Mock).mockReturnValue({ memories, embeddingStatus })
  return memories
}

/** The status-row delete retire owns (#702); returns nothing, as in the job child. */
const embeddingStatus = {
  deleteByEntityIds: jest.fn(async (_type: string, _ids: string[]): Promise<number | undefined> => undefined),
}

beforeEach(() => {
  jest.clearAllMocks()
  getVectorStoreManager().unloadAll()
  db = new Database(':memory:')
  db.exec(`CREATE TABLE memories (
    id TEXT PRIMARY KEY, characterId TEXT, aboutCharacterId TEXT, chatId TEXT, tier TEXT, source TEXT,
    supersededById TEXT, supersededAt TEXT, consolidatedFrom TEXT, sceneCloseId TEXT, relatedMemoryIds TEXT,
    embedding BLOB, updatedAt TEXT, keystone INTEGER NOT NULL DEFAULT 0)`)
  ;(rawQuery as jest.Mock).mockImplementation(async (sql: string, params: unknown[] = []) =>
    db.prepare(sql).all(...params))
  ;(getRawDatabase as jest.Mock).mockReturnValue(db)
})

afterEach(() => {
  db.close()
})

describe('memoryIndex — the rows are the index', () => {
  it('round-trips upsert → search → setTier → hot-only search → remove', async () => {
    seed([
      { id: 'a', embedding: vec(1, 0, 0) },
      { id: 'b', embedding: vec(0, 1, 0) },
      { id: 'c' }, // no vector yet
    ])
    const repos = installRepos()

    // Loaded from the rows: two vectors, c has none.
    expect((await memoryIndex.search(CHAR, vec(1, 0, 0), { limit: 5, hotOnly: false })).map((h) => h.id)).toEqual(['a', 'b'])

    // Upsert writes the row and the loaded cache.
    await memoryIndex.upsert(CHAR, [{ id: 'c', embedding: vec(0.9, 0.1, 0), madeFrom }])
    expect(repos.updateForCharacter).toHaveBeenCalledWith(CHAR, 'c', expect.objectContaining({ embedding: expect.any(Float32Array) }), { expectedTextHash: madeFrom })
    expect(read('c')!.embedding).not.toBeNull()
    expect((await memoryIndex.search(CHAR, vec(1, 0, 0), { limit: 2, hotOnly: false })).map((h) => h.id)).toEqual(['a', 'c'])

    // setTier writes the row and re-stamps the cache; hot-only search drops it.
    await memoryIndex.setTier(CHAR, ['a'], 'cold')
    expect(read('a')!.tier).toBe('cold')
    expect((await memoryIndex.search(CHAR, vec(1, 0, 0), { limit: 5, hotOnly: true })).map((h) => h.id)).toEqual(['c', 'b'])
    expect((await memoryIndex.search(CHAR, vec(1, 0, 0), { limit: 5, hotOnly: false })).map((h) => h.id)).toContain('a')

    // remove evicts from the cache.
    expect(await memoryIndex.remove(CHAR, ['c'])).toBe(1)
    expect((await memoryIndex.search(CHAR, vec(1, 0, 0), { limit: 5, hotOnly: false })).map((h) => h.id)).toEqual(['a', 'b'])
  })

  it('a reload reads the tier with the vector, so a cold row stays cold (bug 205)', async () => {
    seed([
      { id: 'hot', embedding: vec(1, 0) },
      { id: 'cold', tier: 'cold', embedding: vec(1, 0.01) },
    ])
    installRepos()

    memoryIndex.reload(CHAR)
    const hits = await memoryIndex.search(CHAR, vec(1, 0), { limit: 5, hotOnly: true })
    expect(hits.map((h) => h.id)).toEqual(['hot'])
  })

  it('an upsert with no stated tier keeps the row\'s tier', async () => {
    seed([{ id: 'cold', tier: 'cold', embedding: vec(1, 0) }])
    installRepos()
    await memoryIndex.search(CHAR, vec(1, 0), { limit: 1, hotOnly: false }) // load

    await memoryIndex.upsert(CHAR, [{ id: 'cold', embedding: vec(0.8, 0.2), madeFrom }])
    expect(await memoryIndex.search(CHAR, vec(1, 0), { limit: 5, hotOnly: true })).toEqual([])
  })

  it('does not cache the vector of a row that vanished before the write (bug 200 shape)', async () => {
    seed([{ id: 'a', embedding: vec(1, 0) }])
    installRepos()
    await memoryIndex.search(CHAR, vec(1, 0), { limit: 1, hotOnly: false }) // load

    // Retired between the caller's read and this upsert: the repository answers null.
    db.prepare('DELETE FROM memories WHERE id = ?').run('a')
    memoryIndex.reload(CHAR)
    await memoryIndex.search(CHAR, vec(1, 0), { limit: 1, hotOnly: false }) // reload, now empty
    const rows = await memoryIndex.upsert(CHAR, [{ id: 'a', embedding: vec(1, 0), madeFrom }])

    expect(rows).toEqual([null])
    expect(await memoryIndex.search(CHAR, vec(1, 0), { limit: 5, hotOnly: false })).toEqual([])
  })

  it('does not load a cache just to take a write', async () => {
    seed([{ id: 'a' }])
    const repos = installRepos()
    await memoryIndex.upsert(CHAR, [{ id: 'a', embedding: vec(1, 0), madeFrom }])
    expect(repos.findIndexRowsByCharacterId).not.toHaveBeenCalled()
    // The next search loads the row as written.
    expect((await memoryIndex.search(CHAR, vec(1, 0), { limit: 1, hotOnly: false })).map((h) => h.id)).toEqual(['a'])
  })

  it('memoises the first load: concurrent first uses share one read', async () => {
    seed([{ id: 'a', embedding: vec(1, 0) }])
    const repos = installRepos()
    await Promise.all([
      memoryIndex.search(CHAR, vec(1, 0), { limit: 1, hotOnly: false }),
      memoryIndex.search(CHAR, vec(1, 0), { limit: 1, hotOnly: false }),
      memoryIndex.shape(CHAR, 2),
    ])
    expect(repos.findIndexRowsByCharacterId).toHaveBeenCalledTimes(1)
  })

  it('finds the memories again after one failed read of the index rows (#908)', async () => {
    seed([{ id: 'a', embedding: vec(1, 0) }])
    installRepos()
    ;(rawQuery as jest.Mock).mockImplementationOnce(async () => {
      throw new Error('disk I/O error')
    })

    // The failed read costs that search its hits, and nothing after it.
    expect(await memoryIndex.search(CHAR, vec(1, 0), { limit: 5, hotOnly: false })).toEqual([])
    expect((await memoryIndex.search(CHAR, vec(1, 0), { limit: 5, hotOnly: false })).map((h) => h.id)).toEqual(['a'])
    expect((await memoryIndex.shape(CHAR, 2)).size).toBe(1)
  })

  it('reports a dimension mismatch through shape, and searches only matching vectors', async () => {
    seed([
      { id: 'old', embedding: vec(1, 0, 0) },
      { id: 'new', embedding: vec(1, 0) },
    ])
    installRepos()
    expect(await memoryIndex.shape(CHAR, 4)).toEqual({ size: 2, dominantDimensions: expect.any(Number), matching: 0 })
    expect((await memoryIndex.search(CHAR, vec(1, 0), { limit: 5, hotOnly: false })).map((h) => h.id)).toEqual(['new'])
  })
})

describe('retireMemories — the one deletion', () => {
  it('scrubs relatedMemoryIds, consolidatedFrom and supersededById, and evicts the vectors', async () => {
    seed([
      { id: 'digest', source: 'CONSOLIDATED', consolidatedFrom: JSON.stringify(['m-1', 'm-2']), embedding: vec(1, 0) },
      { id: 'm-1', tier: 'cold', supersededById: 'digest', embedding: vec(1, 0.1) },
      { id: 'm-2', tier: 'cold', supersededById: 'digest', relatedMemoryIds: JSON.stringify(['m-1', 'x']) },
      { id: 'x', relatedMemoryIds: JSON.stringify(['m-1']), embedding: vec(0, 1) },
      { id: 'other-digest', source: 'CONSOLIDATED', consolidatedFrom: JSON.stringify(['o-1']) },
      { id: 'o-1', tier: 'cold', supersededById: 'other-digest' },
    ])
    installRepos()
    await memoryIndex.search(CHAR, vec(1, 0), { limit: 1, hotOnly: false }) // load the cache

    const report = await retireMemories(['m-1', 'other-digest'], { reason: 'item-delete' })

    expect(report.retired).toBe(2)
    expect(read('m-1')).toBeUndefined()
    // relatedMemoryIds: every holder loses the retired id.
    expect(ids('relatedMemoryIds', 'x')).toEqual([])
    expect(ids('relatedMemoryIds', 'm-2')).toEqual(['x'])
    // consolidatedFrom: the surviving digest counts only surviving members.
    expect(ids('consolidatedFrom', 'digest')).toEqual(['m-2'])
    // supersededById: a member of a retired digest becomes a demoted cold row.
    expect(read('o-1')!.supersededById).toBeNull()
    expect(read('o-1')!.tier).toBe('cold')
    // The vector is gone from the cache.
    const hits = await memoryIndex.search(CHAR, vec(1, 0.1), { limit: 5, hotOnly: false })
    expect(hits.map((h) => h.id)).not.toContain('m-1')
    expect(publishRealtime).toHaveBeenCalledWith('memories')
  })

  it('retires a digest with its last member', async () => {
    seed([
      { id: 'digest', source: 'CONSOLIDATED', consolidatedFrom: JSON.stringify(['m-1', 'gone']) },
      { id: 'm-1', tier: 'cold', supersededById: 'digest' },
    ])
    installRepos()

    const report = await retireMemories(['m-1'], { reason: 'item-delete' })

    expect(report.digestsRetiredWithLastMember).toBe(1)
    expect(read('digest')).toBeUndefined()
  })

  it('a member promoted out of its digest no longer keeps it alive (one liveness rule)', async () => {
    seed([
      { id: 'digest', source: 'CONSOLIDATED', consolidatedFrom: JSON.stringify(['m-1', 'promoted']) },
      { id: 'm-1', tier: 'cold', supersededById: 'digest' },
      // Exists, but was promoted back to hot: it no longer names the digest.
      { id: 'promoted', tier: 'hot', supersededById: null },
    ])
    installRepos()

    const report = await retireMemories(['m-1'], { reason: 'item-delete' })

    expect(report.digestsRetiredWithLastMember).toBe(1)
    expect(read('digest')).toBeUndefined()
    expect(read('promoted')).toBeDefined()
  })

  it('reads the digests containing doomed members once when the cascade adds nothing', async () => {
    seed([
      { id: 'digest', source: 'CONSOLIDATED', consolidatedFrom: JSON.stringify(['m-1', 'm-2']) },
      { id: 'm-1', tier: 'cold', supersededById: 'digest' },
      { id: 'm-2', tier: 'cold', supersededById: 'digest' },
    ])
    const repos = installRepos()

    await retireMemories(['m-1'], { reason: 'item-delete' })

    expect(repos.findDigestsContainingMembers).toHaveBeenCalledTimes(1)
    expect(ids('consolidatedFrom', 'digest')).toEqual(['m-2'])
  })

  it('a keystone digest outlives its last member', async () => {
    seed([
      { id: 'digest', source: 'CONSOLIDATED', consolidatedFrom: JSON.stringify(['m-1']), keystone: 1 },
      { id: 'm-1', tier: 'cold', supersededById: 'digest' },
    ])
    installRepos()

    const report = await retireMemories(['m-1'], { reason: 'item-delete' })

    expect(report.digestsRetiredWithLastMember).toBe(0)
    expect(read('digest')).toBeDefined()
    expect(ids('consolidatedFrom', 'digest')).toEqual([])
  })

  it('retention never takes the digest its expired members leave behind', async () => {
    seed([
      { id: 'digest', source: 'CONSOLIDATED', consolidatedFrom: JSON.stringify(['m-1']) },
      { id: 'm-1', tier: 'cold', supersededById: 'digest' },
    ])
    installRepos()

    const report = await retireMemories(['m-1'], { reason: 'retention' })

    expect(report.digestsRetiredWithLastMember).toBe(0)
    expect(read('digest')).toBeDefined()
    expect(ids('consolidatedFrom', 'digest')).toEqual([])
  })

  it('keep: manual spares MANUAL rows, cold rows and a digest with a surviving member', async () => {
    seed([
      { id: 'auto', chatId: 'chat-1', relatedMemoryIds: JSON.stringify(['manual']) },
      { id: 'manual', chatId: 'chat-1', source: 'MANUAL', relatedMemoryIds: JSON.stringify(['auto']) },
      { id: 'cold', chatId: 'chat-1', tier: 'cold' },
      { id: 'kept-digest', chatId: 'chat-1', source: 'CONSOLIDATED', consolidatedFrom: JSON.stringify(['member']) },
      { id: 'member', chatId: 'chat-2', tier: 'cold', supersededById: 'kept-digest' },
      { id: 'empty-digest', chatId: 'chat-1', source: 'CONSOLIDATED', consolidatedFrom: JSON.stringify(['long-gone']) },
      { id: 'keystone', chatId: 'chat-1', keystone: 1 },
    ])
    installRepos()

    const report = await retireChatMemories('chat-1')

    expect(report.retiredIds.sort()).toEqual(['auto', 'empty-digest'])
    expect(report.sparedBy).toEqual({ keystone: 1, manual: 1, digest: 1, cold: 1, 'scene-close': 0, unreadable: 0 })
    expect(read('keystone')).toBeDefined()
    expect(read('manual')).toBeDefined()
    expect(read('cold')).toBeDefined()
    expect(read('kept-digest')).toBeDefined()
    // A spared row keeps its own links; it loses only the retired neighbour.
    expect(ids('relatedMemoryIds', 'manual')).toEqual([])
    // Status rows go for exactly the retired ids; the spared keep theirs (#702).
    const statusIds = embeddingStatus.deleteByEntityIds.mock.calls.flatMap(([type, list]) => {
      expect(type).toBe('MEMORY')
      return list
    })
    expect(statusIds.sort()).toEqual(['auto', 'empty-digest'])
    expect(report.statusRowsRemoved).toBe(2)
  })

  it('deletes the retired memories\' embedding status rows, per character (#702)', async () => {
    seed([
      { id: 'a-1' },
      { id: 'a-2' },
      { id: 'b-1', characterId: 'char-2' },
      { id: 'kept' },
    ])
    installRepos()

    const report = await retireMemories(['a-1', 'a-2', 'b-1'], { reason: 'item-delete' })

    expect(embeddingStatus.deleteByEntityIds).toHaveBeenCalledTimes(2)
    expect(embeddingStatus.deleteByEntityIds).toHaveBeenCalledWith('MEMORY', ['a-1', 'a-2'])
    expect(embeddingStatus.deleteByEntityIds).toHaveBeenCalledWith('MEMORY', ['b-1'])
    expect(report.statusRowsRemoved).toBe(3)
  })

  it('is idempotent: an id already gone is scrubbed from links and otherwise ignored', async () => {
    seed([{ id: 'n', relatedMemoryIds: JSON.stringify(['ghost']) }])
    installRepos()

    const report = await retireMemories(['ghost'], { reason: 'item-delete' })

    expect(report.retired).toBe(0)
    expect(ids('relatedMemoryIds', 'n')).toEqual([])
    expect(publishRealtime).not.toHaveBeenCalled()
  })
})

describe('the job child\'s copy of the index (#910)', () => {
  const tellChild = jest.fn()
  const originalRole = process.env.QUILLTAP_JOB_CHILD

  beforeEach(() => setMemoryIndexChildListener(tellChild))
  afterEach(() => {
    setMemoryIndexChildListener(null)
    if (originalRole === undefined) delete process.env.QUILLTAP_JOB_CHILD
    else process.env.QUILLTAP_JOB_CHILD = originalRole
  })

  it('is dropped for each character a retirement took rows from, once the rows are gone', async () => {
    seed([{ id: 'a-1' }, { id: 'a-2' }, { id: 'b-1', characterId: 'char-2' }, { id: 'c-1', characterId: 'char-3' }])
    installRepos()
    const rowsLeft: number[] = []
    tellChild.mockImplementation(() => rowsLeft.push(['a-1', 'a-2', 'b-1'].filter((id) => read(id)).length))

    await retireMemories(['a-1', 'a-2', 'b-1'], { reason: 'item-delete' })

    expect(tellChild.mock.calls).toEqual([[CHAR], ['char-2']])
    expect(rowsLeft).toEqual([0, 0])
  })

  it('is left alone when nothing was retired', async () => {
    installRepos()
    await retireMemories(['ghost'], { reason: 'item-delete' })
    expect(tellChild).not.toHaveBeenCalled()
  })

  it('is dropped when the graph repair rewrites a holder\'s links', async () => {
    seed([{ id: 'm-1', tier: 'cold', supersededById: 'gone' }])
    installRepos()
    await scrubDanglingMemoryLinks({
      related: [],
      consolidatedFrom: [],
      supersededBy: [{ id: 'm-1', characterId: CHAR, tier: 'cold', target: 'gone' }],
    } as never)
    expect(tellChild.mock.calls).toEqual([[CHAR]])
  })

  it('is not announced from the job child, whose batch the dispatcher announces', async () => {
    process.env.QUILLTAP_JOB_CHILD = '1'
    seed([{ id: 'a-1' }])
    installRepos()
    await retireMemories(['a-1'], { reason: 'item-delete' })
    expect(tellChild).not.toHaveBeenCalled()
  })

  /** What the child holds, after a search has loaded it: each vector's id and tier. */
  const held = async () => (await memoryIndex.entries(CHAR)).map((entry) => `${entry.id}:${entry.metadata.tier}`).sort()

  it('L081: a job that retires and then fails leaves the index as the rows are', async () => {
    seed([
      { id: 'digest', source: 'CONSOLIDATED', consolidatedFrom: JSON.stringify(['m-1', 'm-2']), embedding: vec(1, 0) },
      { id: 'm-1', tier: 'cold', supersededById: 'digest', embedding: vec(1, 0.1) },
      { id: 'm-2', tier: 'hot', supersededById: 'digest', embedding: vec(1, 0.2) },
      { id: 'a-1', embedding: vec(0, 1) },
    ])
    const repos = installRepos()
    const asRead = await held()
    expect(asRead).toEqual(['a-1:hot', 'digest:hot', 'm-1:cold', 'm-2:hot'])
    // The proxy buffers a write and answers nothing; a failed job's batch never lands.
    const buffered = [repos.updateTierBulk, repos.bulkDeleteUnsafe, repos.removeConsolidatedMembers, repos.removeRelatedMemoryIdsEverywhere]
    for (const write of buffered) (write as jest.Mock).mockImplementation(async () => undefined)
    process.env.QUILLTAP_JOB_CHILD = '1'

    await retireMemories(['a-1', 'digest'], { reason: 'item-delete' })

    expect(await held()).toEqual(asRead)
    // The rows' own changes still travel with the job.
    expect(repos.bulkDeleteUnsafe).toHaveBeenCalledWith(CHAR, expect.arrayContaining(['a-1', 'digest']))
    expect(repos.updateTierBulk).toHaveBeenCalledWith(CHAR, expect.arrayContaining(['m-1', 'm-2']), 'cold', { supersededById: null })
  })

  it.each([
    ['upsert', () => memoryIndex.upsert(CHAR, [{ id: 'a-1', embedding: vec(0, 1), madeFrom }])],
    ['indexInserted', () => memoryIndex.indexInserted(CHAR, [{ id: 'new', embedding: vec(0, 1) }])],
    ['setTier', () => memoryIndex.setTier(CHAR, ['a-1'], 'cold')],
    ['demote', () => memoryIndex.demote(CHAR, [{ id: 'a-1', reinforcementCount: 1 }])],
    ['remove', () => memoryIndex.remove(CHAR, ['a-1'])],
  ] as const)('L081: %s throws in the job child, and changes neither a row nor the index', async (_name, write) => {
    seed([{ id: 'a-1', embedding: vec(1, 0) }])
    const repos = installRepos()
    const asRead = await held()
    process.env.QUILLTAP_JOB_CHILD = '1'
    await expect(write()).rejects.toThrow(/runs in the parent/)
    expect(await held()).toEqual(asRead)
    expect(repos.updateForCharacter).not.toHaveBeenCalled()
    expect(repos.updateTierBulk).not.toHaveBeenCalled()
  })

  it('takes what the parent sends of the rows it wrote', async () => {
    seed([{ id: 'a-1', embedding: vec(1, 0) }])
    installRepos()
    await held()
    process.env.QUILLTAP_JOB_CHILD = '1'
    await memoryIndex.takeParentPatch(CHAR, [{ id: 'new', embedding: vec(0, 1), tier: 'cold' }])
    expect(await held()).toEqual(['a-1:hot', 'new:cold'])
  })
})

describe('MemoriesRepository.delete', () => {
  it('refuses: memories are deleted through retireMemories', async () => {
    await expect(new MemoriesRepository().delete('m-1')).rejects.toThrow(/retireMemories/)
  })
})

// ---------------------------------------------------------------------------
// Grep-tests (invariant 5)
// ---------------------------------------------------------------------------

const ROOT = process.cwd()
const SOURCE_DIRS = ['lib', 'server', 'web/src', 'migrations', 'packages/quilltap/src', 'scripts']

const sourceFiles = () =>
  readSourceFiles({ roots: SOURCE_DIRS, extensions: ['.ts', '.tsx', '.mjs', '.js'] })

function filesMatching(pattern: RegExp): string[] {
  return sourceFiles()
    .filter(({ text }) => pattern.test(text))
    .map(({ rel }) => rel)
    .sort()
}

describe('chokepoint grep-tests', () => {
  it('only index-store imports the in-process vector cache', () => {
    expect(filesMatching(/from ['"]@\/lib\/embedding\/vector-store['"]|import\(['"]@\/lib\/embedding\/vector-store['"]\)/))
      .toEqual(['lib/memory/index-store/memory-index.ts'])
  })

  it('only index-store moves memories between tiers', () => {
    expect(filesMatching(/memories\.updateTierBulk\(/)).toEqual(['lib/memory/index-store/memory-index.ts'])
    expect(filesMatching(/memories\.updateTierWhereDemotable\(/)).toEqual(['lib/memory/index-store/memory-index.ts'])
  })

  it('only a retirement in the job child buffers a tier move', () => {
    expect(filesMatching(/\bbufferTierMove\(/)).toEqual(['lib/memory/index-store/memory-index.ts', 'lib/memory/retire.ts'])
  })

  it('maintenance demotes and retires by rule, through apply-tiers.ts, and not from the copy it planned from', () => {
    expect(filesMatching(/memoryIndex\.demote\(/)).toEqual(['lib/memory/maintenance/apply-tiers.ts'])
    expect(filesMatching(/retireMemories\([^)]*reason: 'retention'/)).toEqual(['lib/memory/maintenance/apply-tiers.ts'])
    const writers = filesMatching(/memoryIndex\.setTier\(|\bretireMemories\(/).filter((rel) => rel.startsWith('lib/memory/maintenance/'))
    expect(writers).toEqual(['lib/memory/maintenance/apply-tiers.ts', 'lib/memory/maintenance/fold-near-duplicates.ts'])
  })

  it('only index-store writes an embedding through updateForCharacter', () => {
    const offenders = sourceFiles()
      .filter(({ text }) => /updateForCharacter\([^)]*\{[^}]*\bembedding\b/.test(text))
      .map(({ rel }) => rel)
    expect(offenders).toEqual([])
    // The index's own write builds the patch first; it is the one writer.
    const index = fs.readFileSync(path.join(ROOT, 'lib/memory/index-store/memory-index.ts'), 'utf8')
    expect(index).toMatch(/embedding: entry\.embedding/)
  })

  it('only a digest revision writes a vector without saying which text it was made from', () => {
    // The words anywhere, so a constant or a conditional does not pass. The index defines them.
    expect(filesMatching(/['"`]written-together['"`]/)).toEqual([
      'lib/memory/admission/consolidation-writes.ts',
      'lib/memory/index-store/memory-index.ts',
    ])
  })

  it('no caller of retireMemories deletes MEMORY status rows itself (#702)', () => {
    expect(filesMatching(/embeddingStatus\.deleteByEntit(y|yIds)\(\s*['"]MEMORY['"]/)).toEqual([
      'lib/background-jobs/handlers/embedding-generate.ts',
      'lib/memory/retire.ts',
    ])
  })

  it('only restore-stripped.ts gives stripped rows their fields back, and refreshes their copies', () => {
    expect(filesMatching(/\.restoreStrippedFields\(/)).toEqual(['lib/memory/restore-stripped.ts'])
  })

  it('only retire.ts deletes memory rows', () => {
    expect(filesMatching(/\.bulkDeleteUnsafe\(/)).toEqual(['lib/memory/retire.ts'])
    expect(filesMatching(/memories\.(delete|deleteForCharacter|deleteBySourceMessageId|deleteByChatId|bulkDelete)\(/)).toEqual([])
    // Never by hand in SQL either. Migrations are not the running app's.
    expect(filesMatching(/DELETE\s+FROM\s+["'`\\]*memories\b/i).filter((rel) => !rel.startsWith('migrations/'))).toEqual([])
  })

  it('but for the wipe, which clears whole tables and is run by the delete service alone', () => {
    expect(filesMatching(/from ['"][^'"]*\/wipe-plan['"]/)).toEqual([
      'lib/backup/restore/delete-service.ts', // the names of the kinds and the databases
      'lib/backup/restore/wipe.ts',
    ])
    expect(filesMatching(/\brunWipe\(/)).toEqual([
      'lib/backup/restore/delete-service.ts',
      'lib/backup/restore/wipe.ts',
    ])
  })

  it('admission, import, restore and consolidation are the only inserts (invariant 4)', () => {
    expect(filesMatching(/memories\.create\(/)).toEqual([
      'lib/backup/restore/restore.ts',
      'lib/import/quilltap-import/import-entities.ts',
      'lib/memory/admission/apply.ts',
      'lib/memory/admission/consolidation-writes.ts',
    ])
  })

  it('only admission counts reinforcement and appends footnotes', () => {
    expect(filesMatching(/\.incrementReinforcement\(|\.appendReinforcementFootnotes\(/)).toEqual([
      'lib/memory/admission/admit.ts',
      'lib/memory/admission/apply.ts',
      'lib/memory/admission/consolidation-writes.ts',
    ])
  })

  it('links between memories are added only inside admission', () => {
    expect(filesMatching(/\.addRelatedMemoryIds\(/)).toEqual([
      'lib/memory/admission/apply.ts',
      'lib/memory/admission/links.ts',
      'lib/memory/admission/update-memory.ts',
    ])
  })

  it('the old gate, merge and direct-create paths are gone', () => {
    expect(fs.existsSync(path.join(ROOT, 'lib/memory/memory-gate.ts'))).toBe(false)
    expect(fs.existsSync(path.join(ROOT, 'lib/memory/memory-merge.ts'))).toBe(false)
    expect(filesMatching(/\b(createMemoryWithGate|createMemoryDirect|patchMemory|countReinforcement|absorbNearDuplicate|reinforceMemory|linkRelatedMemories|planMemoryMerge|applyMemoryMerge)\b/)).toEqual([])
  })

  it('only recall delivery stamps lastAccessedAt (what was shown)', () => {
    expect(filesMatching(/memories\.updateAccessTimeBulk\(/)).toEqual(['lib/memory/recall/deliver.ts'])
  })

  it('the memory search runs on the recall stages; the old service and injector are gone', () => {
    expect(fs.existsSync(path.join(ROOT, 'lib/memory/memory-service.ts'))).toBe(false)
    expect(fs.existsSync(path.join(ROOT, 'lib/chat/context/memory-injector.ts'))).toBe(false)
    expect(filesMatching(/\b(searchMemoriesSemantic|markMemoriesAccessed|formatDynamicMemoryHead|formatFrozenMemoryArchive|formatMemoryMetadataTag)\b/)).toEqual([])
  })

  it('the ring is appended only by recall delivery', () => {
    // history.ts defines it (its doc comment names it); deliver.ts is the one caller.
    expect(filesMatching(/\bappendRecallTurn\(/)).toEqual(['lib/memory/recall/deliver.ts', 'lib/memory/recall/history.ts'])
  })
})
