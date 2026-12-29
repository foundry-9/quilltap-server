/**
 * What a recall search reads (refactor 5.1, S13.P7, L257), over the real
 * repository, the real index and an in-memory SQLite database.
 *
 * Names are counted and matched by id, and scored by the index. A memory's row
 * is read only once it is in the pool, and then without its vector. The tests
 * look at the statements and at what they select; none asserts a time.
 */

import path from 'path'
import type { Database as DatabaseType } from 'better-sqlite3'
import type { z } from 'zod'

jest.unmock('@/lib/embedding/vector-store')
jest.mock('@/lib/embedding/embedding-service', () => ({
  ...jest.requireActual<typeof import('@/lib/embedding/embedding-service')>('@/lib/embedding/embedding-service'),
  generateEmbeddingForUser: jest.fn(),
}))

let mockDb: DatabaseType
const mockSchemas = new Map<string, z.ZodType>()

jest.mock('@/lib/database/manager', () => {
  const { generateDDL, classifySchemaColumns } = jest.requireActual('@/lib/database/schema-translator')
  const { SQLiteCollection } = jest.requireActual('@/lib/database/backends/sqlite/backend')
  return {
    ensureCollection: jest.fn(async (name: string, schema: z.ZodType) => {
      if (mockSchemas.has(name)) return
      mockSchemas.set(name, schema)
      for (const sql of generateDDL(name, schema)) mockDb.exec(sql)
    }),
    rawQuery: jest.fn(async (sql: string, params: unknown[] = []) => mockDb.prepare(sql).all(...params)),
    getDatabaseAsync: jest.fn(async () => ({
      getCollection: (name: string) => {
        const { jsonColumns, arrayColumns, booleanColumns } = classifySchemaColumns(name, mockSchemas.get(name))
        return new SQLiteCollection(mockDb, name, jsonColumns, arrayColumns, booleanColumns, ['embedding'], [])
      },
    })),
  }
})

jest.mock('@/lib/database/backends/sqlite/client', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/client'),
  getRawDatabase: () => mockDb,
}))

import { ensureCollection } from '@/lib/database/manager'
import { createRepositories } from '@/lib/database/repositories'
import { getRepositories } from '@/lib/repositories/factory'
import { MemorySchema } from '@/lib/schemas/types'
import { generateEmbeddingForUser } from '@/lib/embedding/embedding-service'
import { float32ToBlob } from '@/lib/embedding/float32-conversion'
import { getVectorStoreManager } from '@/lib/embedding/vector-store'
import { memoryIndex } from '@/lib/memory/index-store'
import { gatherNeighbours } from '@/lib/memory/admission/neighbours'
import { gather, type GatherOptions } from '@/lib/memory/recall/gather'
import { searchRecall } from '@/lib/memory/recall/search'
import { DEFAULT_RECALL_TUNING } from '@/lib/memory/recall/tuning'
import type { RecallQuery } from '@/lib/memory/recall/query'
import { useFakeRepositories } from '../../../../helpers/fake-repositories'

// jest maps the bare name to a stand-in; the absolute path is the real driver.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'))

const HOLDER = '11111111-1111-4111-8111-111111111111'
const SUBJECT = '22222222-2222-4222-8222-222222222222'
const T0 = '2026-04-01T00:00:00.000Z'
const NOW = Date.parse('2026-04-20T00:00:00.000Z')
/** The floor of these searches, given so that no provider's default matters. */
const FLOOR = 0.3

/** Every statement run on `memories`, as the driver saw it. */
let statements: string[] = []
const selectListOf = (sql: string) => /^\s*SELECT([\s\S]*?)\bFROM\b/i.exec(sql)?.[1] ?? ''
const readsText = (sql: string) => /\*|\bcontent\b/.test(selectListOf(sql).replace(/COUNT\(\*\)/i, ''))
const readsVectors = (sql: string) => /\*|\bembedding\b/.test(selectListOf(sql).replace(/COUNT\(\*\)/i, ''))

/** A unit vector whose cosine with the query is `cosine`. */
const vector = (cosine: number) => Float32Array.from([cosine, Math.sqrt(1 - cosine * cosine), 0])
const QUERY_VECTOR = Float32Array.from([1, 0, 0])

const idOf = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

interface Seed {
  n: number
  text: string
  cosine?: number
  vector?: Float32Array | null
  tier?: 'hot' | 'cold'
  importance?: number
  occurredAt?: string
  aboutCharacterId?: string
  source?: 'AUTO' | 'MANUAL'
  keywords?: string | null
}

function seed(rows: Seed[]) {
  const insert = mockDb.prepare(
    `INSERT INTO memories (id, characterId, aboutCharacterId, content, summary, keywords, tags, importance, reinforcedImportance,
       source, kind, tier, occurredAt, entities, relatedMemoryIds, consolidatedFrom, reinforcementCount, keystone, embedding, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, 'semantic', ?, ?, '[]', '[]', '[]', 1, 0, ?, ?, ?)`,
  )
  for (const row of rows) {
    const embedding = row.vector === undefined ? vector(row.cosine ?? 0) : row.vector
    insert.run(
      idOf(row.n), HOLDER, row.aboutCharacterId ?? null, row.text, `Summary ${row.n}`,
      row.keywords === undefined ? '[]' : row.keywords,
      row.importance ?? 0.5, row.importance ?? 0.5, row.source ?? 'AUTO', row.tier ?? 'hot', row.occurredAt ?? null,
      embedding ? float32ToBlob(embedding) : null, T0, T0,
    )
  }
}

const queryOf = (over: Partial<RecallQuery> = {}): RecallQuery => ({
  text: 'what did we say about the lamps',
  embedding: { embedding: QUERY_VECTOR, provider: 'OPENAI', model: 'test', dimensions: 3 } as RecallQuery['embedding'],
  probes: [],
  signals: null,
  anchors: [],
  window: null,
  retrospective: false,
  ...over,
})

const options = (over: Partial<GatherOptions> = {}): GatherOptions => ({ limit: 5, includeCold: false, minScore: FLOOR, ...over })

const ids = (numbers: number[]) => numbers.map(idOf).sort()
const range = (from: number, count: number) => Array.from({ length: count }, (_, i) => from + i)

beforeEach(async () => {
  jest.clearAllMocks()
  mockSchemas.clear()
  mockDb = new Database(':memory:', {
    verbose: (sql?: unknown) => { if (/\bmemories\b/.test(String(sql))) statements.push(String(sql)) },
  })
  await ensureCollection('memories', MemorySchema)
  getVectorStoreManager().unloadAll()
  jest.mocked(getRepositories).mockImplementation(() => createRepositories())
  statements = []
})

afterEach(() => mockDb.close())

/** Load the index first, so that `statements` holds the search's own reads. */
async function warm() {
  await memoryIndex.shape(HOLDER, 3)
  statements = []
}

/** 400 memories that name Marmalade, at cosines from 0 to 0.5, and 20 closer ones that do not. */
function seedMarmalade() {
  seed([
    ...range(0, 400).map((n) => ({ n, text: `Marmalade sat on ledge ${n}`, cosine: (n / 400) * 0.5 })),
    ...range(1000, 20).map((n) => ({ n, text: `The lamps were lit ${n}`, cosine: 0.6 + (n - 1000) * 0.01 })),
  ])
}

describe('names that narrow the search', () => {
  it('are chosen and scored without reading a memory', async () => {
    seedMarmalade()
    await warm()
    const gathered = await gather(HOLDER, queryOf({ anchors: ['Marmalade'] }), options({ tuning: DEFAULT_RECALL_TUNING }))

    expect(gathered.strategy).toBe('vector')
    expect(gathered.hits.some((hit) => hit.via === 'anchor')).toBe(true)
    expect(statements.filter((sql) => readsText(sql) || readsVectors(sql))).toEqual([])
  })

  it('bring in every memory above the floor that has the name', async () => {
    seedMarmalade()
    const gathered = await gather(HOLDER, queryOf({ anchors: ['marmalade'] }), options({ tuning: DEFAULT_RECALL_TUNING }))
    const above = gathered.hits.filter((hit) => hit.score >= FLOOR)

    // What the index says of every row: the stored vectors are not exact, so the floor is asked of them.
    const scored = await memoryIndex.search(HOLDER, QUERY_VECTOR, { limit: 1000, hotOnly: true })
    const named = scored.filter((hit) => hit.id < idOf(400) && hit.score >= FLOOR)
    const nearest = scored.slice(0, 15)
    expect(named.length).toBeGreaterThan(100)
    expect(new Map(above.map((hit) => [hit.id, hit.score])))
      .toEqual(new Map([...nearest, ...named].map((hit) => [hit.id, hit.score])))
  })

  it('leave out what the search leaves out, in the choice as in the pool', async () => {
    seed([
      { n: 1, text: 'Ottoline came to tea', cosine: 0.5 },
      { n: 2, text: 'Ottoline left early', cosine: 0.5, tier: 'cold' },
      { n: 3, text: 'Ottoline wrote', cosine: 0.5 },
      { n: 4, text: 'Peregrine came to tea', cosine: 0.5 },
      { n: 5, text: 'Peregrine wrote', cosine: 0.5 },
      ...range(100, 20).map((n) => ({ n, text: `The lamps ${n}`, cosine: 0.9 })),
    ])
    const trace: Parameters<typeof gather>[3] = []
    const gathered = await gather(
      HOLDER,
      queryOf({ anchors: ['Ottoline', 'Peregrine'] }),
      options({ tuning: { ...DEFAULT_RECALL_TUNING, anchorMinHits: 2 }, excludeIds: new Set([idOf(3)]) }),
      trace,
    )
    expect(trace[0].detail.anchors).toEqual(['Peregrine'])
    expect(gathered.hits.filter((hit) => hit.via === 'anchor').map((hit) => hit.id).sort()).toEqual(ids([4, 5]))
  })

  it('bring in the best 500 of a name that is in more', async () => {
    seed([
      ...range(0, 620).map((n) => ({ n, text: `Marmalade ${n}`, cosine: n < 120 ? 0.35 : 0.5 })),
      ...range(1000, 20).map((n) => ({ n, text: `The lamps ${n}`, cosine: 0.9 })),
    ])
    const gathered = await gather(HOLDER, queryOf({ anchors: ['Marmalade'] }), options())
    const anchors = gathered.hits.filter((hit) => hit.via === 'anchor').map((hit) => hit.id).sort()
    expect(anchors).toEqual(ids(range(120, 500)))
  })
})

describe('the search tool\'s words', () => {
  it('raise a memory that has them, however loosely it matches otherwise', async () => {
    seed([
      { n: 1, text: 'We found the Covenant Wall at dusk', cosine: 0.05 },
      ...range(100, 20).map((n) => ({ n, text: `The lamps ${n}`, cosine: 0.7 })),
    ])
    const result = await searchRecall(HOLDER, queryOf({ text: 'covenant wall' }), { limit: 5, minScore: FLOOR, literalPhrase: true, includeCold: true, nowMs: NOW })
    const found = result.ranked.find((row) => row.memory.id === idOf(1))
    expect(found?.score).toBeCloseTo(0.525, 1)
  })

  it('find every memory of a short period, and those before the ones outside it', async () => {
    const day = { from: '2026-04-10T00:00:00.000Z', to: '2026-04-11T00:00:00.000Z' }
    seed([
      ...range(0, 40).map((n) => ({ n, text: `Covenant Wall ${n}`, cosine: 0.01 + n * 0.001, occurredAt: '2026-04-10T12:00:00.000Z' })),
      ...range(100, 560).map((n) => ({ n, text: `Covenant Wall ${n}`, cosine: 0.6, occurredAt: '2026-01-10T12:00:00.000Z' })),
    ])
    const result = await searchRecall(HOLDER, queryOf({ text: 'covenant wall', window: day }), { limit: 5, minScore: FLOOR, literalPhrase: true, includeCold: true, nowMs: NOW })
    expect(result.ranked.map((row) => row.memory.id).sort()).toEqual(ids(range(0, 40)))
  })
})

describe('a search that asks for a minimum importance', () => {
  it('does not spend the 500 on closer matches that are below it', async () => {
    seed([
      ...range(0, 560).map((n) => ({ n, text: `Covenant Wall ${n}`, cosine: 0.6, importance: 0.1 })),
      ...range(600, 3).map((n) => ({ n, text: `Covenant Wall ${n}`, cosine: 0.4, importance: 0.8 })),
    ])
    const result = await searchRecall(HOLDER, queryOf({ text: 'covenant wall' }), { limit: 5, minScore: FLOOR, minImportance: 0.3, literalPhrase: true, includeCold: true, nowMs: NOW })
    expect(result.strategy).toBe('vector')
    expect(result.ranked.map((row) => row.memory.id).sort()).toEqual(ids(range(600, 3)))
  })
})

describe.each([
  ['about someone', { aboutCharacterId: SUBJECT }],
  ['of one source', { source: 'MANUAL' as const }],
])('a search for the memories %s', (_name, wanted) => {
  /** More than 500 better matches that are not wanted, and three that are. */
  const seedBetterMatches = () => seed([
    ...range(0, 560).map((n) => ({ n, text: `Covenant Wall ${n}`, cosine: 0.6, importance: 0.9 })),
    ...range(600, 3).map((n) => ({ n, text: `Covenant Wall ${n}`, cosine: 0.4, importance: 0.2, ...wanted })),
  ])

  it('does not spend the 500 on closer matches that are not', async () => {
    seedBetterMatches()
    const result = await searchRecall(HOLDER, queryOf({ text: 'covenant wall' }), { limit: 5, minScore: FLOOR, literalPhrase: true, includeCold: true, nowMs: NOW, ...wanted })
    expect(result.strategy).toBe('vector')
    expect(result.ranked.map((row) => row.memory.id).sort()).toEqual(ids(range(600, 3)))
  })

  it('does not spend them on more important matches that are not, without a vector', async () => {
    seedBetterMatches()
    const result = await searchRecall(HOLDER, queryOf({ text: 'covenant wall', embedding: null }), { limit: 5, includeCold: true, nowMs: NOW, ...wanted })
    expect(result.strategy).toBe('text')
    expect(result.ranked.map((row) => row.memory.id).sort()).toEqual(ids(range(600, 3)))
  })
})

describe('the rows of the pool', () => {
  it('are read without their vectors', async () => {
    seedMarmalade()
    await warm()
    const result = await searchRecall(HOLDER, queryOf({ anchors: ['Marmalade'] }), { limit: 5, minScore: FLOOR, nowMs: NOW })
    expect(result.candidates).toHaveLength(5)
    expect(result.candidates[0].memory.content).toMatch(/lamps/)
    expect(statements.filter(readsVectors)).toEqual([])
  })

  it('include one whose list columns are empty in the database', async () => {
    seed([{ n: 1, text: 'The lamps were lit', cosine: 0.8, keywords: null }])
    const result = await searchRecall(HOLDER, queryOf(), { limit: 5, minScore: FLOOR, nowMs: NOW })
    expect(result.candidates.map((row) => row.memory.keywords)).toEqual([[]])
  })

  it('make the search fail when they cannot be read, instead of finding nothing', async () => {
    seed([{ n: 1, text: 'The lamps were lit', cosine: 0.8 }])
    await warm()
    const repos = useFakeRepositories()
    repos.failReads('memories')
    // No names, so the first read to fail with a vector is that of the pool's rows.
    await expect(searchRecall(HOLDER, queryOf(), { limit: 5, minScore: FLOOR, nowMs: NOW }))
      .rejects.toMatchObject({ code: 'READ_FAILED' })
  })

  it('make a vector search fail when only they cannot be read, so that the search by words is tried', async () => {
    seed([{ n: 1, text: 'The lamps were lit', cosine: 0.8 }])
    await warm()
    const real = createRepositories().memories
    const repos = useFakeRepositories({ memories: { findByContent: real.findByContent.bind(real) } })
    repos.failReads('memories', 'findByIdsWithoutVectors')
    const result = await searchRecall(HOLDER, queryOf({ text: 'lamps' }), { limit: 5, minScore: FLOOR, nowMs: NOW })
    expect(result.strategy).toBe('text')
    expect(result.candidates.map((row) => row.memory.id)).toEqual([idOf(1)])
  })
})

describe('the names of a search', () => {
  it('make it fail when their memories cannot be read, instead of matching none', async () => {
    seed([{ n: 1, text: 'The lamps were lit', cosine: 0.8 }])
    await warm()
    const repos = useFakeRepositories()
    repos.failReads('memories', 'findIdsByContent')
    await expect(gather(HOLDER, queryOf({ anchors: ['Marmalade'] }), options())).rejects.toMatchObject({ code: 'READ_FAILED' })
  })
})

describe('a search without a vector', () => {
  const byText = (over: Partial<RecallQuery> = {}) => queryOf({ embedding: null, ...over })

  it('reads at most 500 rows for a word, the most important first, and no vectors', async () => {
    seed(range(0, 620).map((n) => ({ n, text: `Marmalade ${n}`, importance: n < 120 ? 0.2 : 0.7 })))
    const gathered = await gather(HOLDER, byText({ text: 'marmalade' }), options())
    expect(gathered.strategy).toBe('text')
    expect(gathered.hits.map((hit) => hit.id).sort()).toEqual(ids(range(120, 500)))
    expect(statements.filter(readsVectors)).toEqual([])
  })

  it('does not spend those 500 on rows it leaves out', async () => {
    seed([
      ...range(0, 300).map((n) => ({ n, text: `Marmalade ${n}`, importance: 0.9, tier: 'cold' as const })),
      ...range(300, 300).map((n) => ({ n, text: `Marmalade ${n}`, importance: 0.9 })),
      ...range(600, 10).map((n) => ({ n, text: `Marmalade ${n}`, importance: 0.9, aboutCharacterId: SUBJECT })),
      ...range(700, 5).map((n) => ({ n, text: `Marmalade ${n}`, importance: 0.1 })),
    ])
    const gathered = await gather(HOLDER, byText({ text: 'marmalade' }), options({ excludeIds: new Set(range(300, 300).map(idOf)) }))
    expect(gathered.hits.map((hit) => hit.id).sort()).toEqual(ids([...range(600, 10), ...range(700, 5)]))
  })

  it('gives those 500 to the matches of a named period first', async () => {
    const day = { from: '2026-04-10T00:00:00.000Z', to: '2026-04-11T00:00:00.000Z' }
    seed([
      ...range(0, 560).map((n) => ({ n, text: `Covenant Wall ${n}`, importance: 0.9, occurredAt: '2026-01-10T12:00:00.000Z' })),
      // Newer than the match, so that the newest rows of the period do not bring it in.
      ...range(600, 40).map((n) => ({ n, text: `Quiet hour ${n}`, occurredAt: '2026-04-10T12:00:00.000Z' })),
      { n: 700, text: 'Covenant Wall at dawn', importance: 0.1, occurredAt: '2026-04-10T05:00:00.000Z' },
    ])
    const query = byText({ text: 'covenant', window: day })
    const gathered = await gather(HOLDER, query, options())
    expect(gathered.hits.filter((hit) => hit.via === 'text')).toHaveLength(500)
    expect(gathered.hits.map((hit) => hit.id)).toContain(idOf(700))
    const result = await searchRecall(HOLDER, query, { limit: 5, nowMs: NOW })
    expect(result.candidates[0].memory.id).toBe(idOf(700))
  })

  it('reads only the newest rows of a period, not all of them', async () => {
    seed(range(0, 60).map((n) => ({ n, text: `Quiet hour ${n}`, occurredAt: `2026-04-10T12:${String(n).padStart(2, '0')}:00.000Z` })))
    const all = jest.fn()
    const window = { from: '2026-04-10T00:00:00.000Z', to: '2026-04-11T00:00:00.000Z' }
    const { rawQuery } = jest.requireMock('@/lib/database/manager') as { rawQuery: jest.Mock }
    const run = rawQuery.getMockImplementation() as (sql: string, params?: unknown[]) => Promise<unknown[]>
    rawQuery.mockImplementation(async (sql: string, params?: unknown[]) => {
      const rows = await run(sql, params)
      if (readsText(sql)) all(rows.length)
      return rows
    })
    try {
      const gathered = await gather(HOLDER, byText({ text: 'nothing like it', window }), options())
      expect(gathered.hits.map((hit) => hit.id)).toEqual(range(45, 15).reverse().map(idOf))
      expect(all.mock.calls.filter(([count]) => count > 15)).toEqual([])
      expect(statements.filter(readsVectors)).toEqual([])
    } finally {
      rawQuery.mockImplementation(run)
    }
  })
})

describe('the neighbours of a new memory among rows the index cannot compare', () => {
  const probe = { text: 'Marmalade climbed the bookcase again', userId: 'user-1' }

  /** 300 rows with vectors of another length, all with a word of the candidate; one with three. */
  function seedOldVectors() {
    seed([
      ...range(0, 300).map((n) => ({ n, text: `Marmalade ${n}`, vector: Float32Array.from([1, 0]) })),
      { n: 900, text: 'Marmalade climbed the bookcase', vector: Float32Array.from([1, 0]) },
    ])
  }

  it('are found by id, and only the few that are picked are read', async () => {
    seedOldVectors()
    jest.mocked(generateEmbeddingForUser).mockResolvedValue({ embedding: QUERY_VECTOR, provider: 'OPENAI', model: 'test', dimensions: 3 })
    const read: number[] = []
    const { SQLiteCollection } = jest.requireActual<typeof import('@/lib/database/backends/sqlite/backend')>('@/lib/database/backends/sqlite/backend')
    const find = SQLiteCollection.prototype.find
    const spy = jest.spyOn(SQLiteCollection.prototype, 'find').mockImplementation(async function (this: InstanceType<typeof SQLiteCollection>, ...args) {
      const rows = await find.apply(this, args)
      read.push(rows.length)
      return rows
    })
    try {
      const { neighbours, reembedded } = await gatherNeighbours(HOLDER, QUERY_VECTOR, { probe })
      expect(reembedded).toBe(5)
      expect(neighbours.map((n) => n.memory.id)).toContain(idOf(900))
      expect(neighbours[0].memory.embedding).toHaveLength(2)
      expect(read).toEqual([5])
    } finally {
      spy.mockRestore()
    }
  })

  it('make the admission fail when they cannot be read, instead of being none', async () => {
    seedOldVectors()
    await memoryIndex.shape(HOLDER, 3)
    const repos = useFakeRepositories({
      memories: { findIndexRowsByCharacterId: async () => [{ id: idOf(1), embedding: Float32Array.from([1, 0]), tier: 'hot' }] },
    })
    for (const name of Object.keys(repos.mocks.memories)) {
      if (/ByContent$/.test(name)) repos.failReads('memories', name as 'findIdsInEventWindow')
    }
    await expect(gatherNeighbours(HOLDER, QUERY_VECTOR, { probe })).rejects.toMatchObject({ code: 'READ_FAILED' })
  })
})

describe('the few neighbours that are picked', () => {
  it('make the admission fail as well when they cannot be read', async () => {
    const repos = useFakeRepositories({
      memories: {
        findIndexRowsByCharacterId: async () => [{ id: idOf(1), embedding: Float32Array.from([1, 0]), tier: 'hot' }],
        findIdsByContent: async () => [idOf(1)],
      },
    })
    repos.failReads('memories', 'findByIds')
    await expect(gatherNeighbours(HOLDER, QUERY_VECTOR, { probe: { text: 'Marmalade climbed', userId: 'user-1' } }))
      .rejects.toMatchObject({ code: 'READ_FAILED' })
  })
})
