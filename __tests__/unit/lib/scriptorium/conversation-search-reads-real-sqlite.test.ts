/**
 * What a conversation search reads (S13.P8, L255).
 *
 * The search scored every chunk of every chat in scope and had read each one's
 * text to do it, to return about ten. It runs here over the real chats and
 * chunks repositories on an in-memory SQLite database, with the message index
 * and its triggers. The tests count the rows that came back with their text;
 * they never assert a time.
 */

import path from 'path'
import type { Database as DatabaseType } from 'better-sqlite3'
import type { z } from 'zod'

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})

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
        return new SQLiteCollection(mockDb, name, jsonColumns, arrayColumns, booleanColumns, ['embedding'], ['content'])
      },
    })),
  }
})

jest.mock('@/lib/database/backends/sqlite/client', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/client'),
  getRawDatabase: () => mockDb,
}))
/** Set: the names are read as they are outside a test. */
let mockRealSpeakerNames = false
jest.mock('@/lib/chat/speaker-names', () => {
  const actual = jest.requireActual('@/lib/chat/speaker-names')
  return {
    ...actual,
    loadSpeakerNames: async (...args: unknown[]) =>
      mockRealSpeakerNames ? actual.loadSpeakerNames(...args) : new Map([['00000003-0000-4000-8000-000000000001', 'Ada']]),
  }
})

import { heardBySeat } from '@/lib/chat/context/seat-reach'
import { ensureChatMessageFtsSchema } from '@/lib/database/backends/sqlite/chat-message-fts'
import { registerTextCodecFunction } from '@/lib/database/backends/sqlite/text-codec-function'
import { ensureCollection } from '@/lib/database/manager'
import { ChatsRepository } from '@/lib/database/repositories/chats.repository'
import { ConversationChunksRepository } from '@/lib/database/repositories/conversation-chunks.repository'
import { textToBlob } from '@/lib/database/text-compression'
import { float32ToBlobRaw } from '@/lib/embedding/float32-conversion'
import { ChatMessageRowSchema } from '@/lib/schemas/chat-message-row.types'
import { ConversationChunkSchema } from '@/lib/schemas/scriptorium.types'
import { ChatMetadataBaseSchema, type ChatEvent } from '@/lib/schemas/types'
import { searchConversationChunks, type ConversationSearchOptions } from '@/lib/scriptorium/conversation-search'
import { useFakeRepositories, type FakeRepositories } from '../../../helpers/fake-repositories'
import { sqliteError } from '../../../helpers/sqlite-fault'
import { slowRowsInEachTest } from '../../../helpers/slow-rows'

// The jest moduleNameMapper mocks bare `better-sqlite3`; the real binding by absolute path.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'))

const uuid = (kind: number, n: number) => `0000000${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`
const CHAT = uuid(1, 1)
const ADA = uuid(2, 1)
const BASIL = uuid(2, 2)
const ADA_SEAT = uuid(3, 1)
const BASIL_SEAT = uuid(3, 2)
const messageId = (n: number) => uuid(4, n)
const chunkId = (n: number) => uuid(5, n)
const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString()

/** The query points along the first axis, so a chunk's score is about its first component. */
const QUERY = new Float32Array([1, 0])
const vectorOf = (score: number) => new Float32Array([score, Math.sqrt(1 - score * score)])

/** Rows of `conversation_chunks` that came back with their text since `watch()`. */
let textsRead: string[] = []
let statements: string[] = []

/**
 * @param broken statements that fail, as on a drive that has gone bad
 * @param healthy how many of them still work before the first one fails
 */
function watch(broken?: RegExp, healthy = 0) {
  textsRead = []
  statements = []
  let left = healthy
  const prepare = mockDb.prepare.bind(mockDb)
  jest.spyOn(mockDb, 'prepare').mockImplementation(((sql: string) => {
    statements.push(sql)
    if (broken?.test(sql) && left-- <= 0) throw sqliteError('SQLITE_IOERR')
    const statement = prepare(sql)
    const all = statement.all.bind(statement)
    statement.all = ((...params: unknown[]) => {
      const rows = all(...params) as Array<Record<string, unknown>>
      if (/conversation_chunks/.test(sql)) {
        for (const row of rows) if (row.content !== undefined) textsRead.push(String(row.id))
      }
      return rows
    }) as never
    return statement
  }) as never)
}

function insert(table: string, row: Record<string, unknown>) {
  const names = Object.keys(row)
  mockDb
    .prepare(`INSERT INTO "${table}" (${names.map((n) => `"${n}"`).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`)
    .run(...Object.values(row))
}

function addMessage(n: number, content: string, row: Record<string, unknown> = {}) {
  insert('chat_messages', {
    id: messageId(n), chatId: CHAT, type: 'message', role: 'ASSISTANT', content: textToBlob(content),
    participantId: ADA_SEAT, attachments: '[]', createdAt: at(n), ...row,
  })
}

/** One chunk of one message, both numbered `n`. */
function addChunk(n: number, score: number, said = `Line ${n}.`, row: Record<string, unknown> = {}, message: Record<string, unknown> = {}) {
  addMessage(n, said, message)
  insert('conversation_chunks', {
    id: chunkId(n), chatId: CHAT, interchangeIndex: n,
    content: textToBlob(`## Interchange ${n}\n\n### Message ${n} (Ada)\n\n${said}\n`),
    participantNames: '["Ada"]', messageIds: JSON.stringify([messageId(n)]),
    embedding: float32ToBlobRaw(vectorOf(score)), createdAt: at(n), updatedAt: at(n), ...row,
  })
}

/** Said by Basil to himself: Ada did not hear it. */
const WHISPER = { participantId: BASIL_SEAT, targetParticipantIds: JSON.stringify([BASIL_SEAT]) }

/** Chunk `n`: a line everybody heard (message `n`) and Basil's whisper (message `n` + 100). */
function addMixedChunk(n: number, score: number) {
  addMessage(n + 100, 'SECRET-TO-BASIL', WHISPER)
  addChunk(n, score, `Line ${n}.`, {
    messageIds: JSON.stringify([messageId(n), messageId(n + 100)]),
    content: textToBlob(`## Interchange ${n}\n\n### Message 0 (Ada)\n\nLine ${n}.\n\n### Message 1 (Basil)\n\nSECRET-TO-BASIL\n`),
  })
}

/** 200 chunks, the first the nearest to the query. The last scores 0.35, and 0.675 with the boost: above them all. */
function addTwoHundred(said: (n: number) => string | undefined = () => undefined) {
  for (let n = 1; n <= 200; n++) addChunk(n, 0.65 - n * 0.0015, said(n))
}

const asAda = (options: Partial<ConversationSearchOptions> = {}) =>
  searchConversationChunks(QUERY, { characterId: ADA, seatHears: heardBySeat, limit: 5, ...options })
const forPhrase = (query: string) => ({ query, applyLiteralPhraseBoost: true })
const indexes = (results: Array<{ interchangeIndex: number }>) => results.map((r) => r.interchangeIndex)

let repos: FakeRepositories
let readMessages: (chatId: string) => Promise<ChatEvent[]>

beforeEach(async () => {
  mockRealSpeakerNames = false
  mockSchemas.clear()
  mockDb = new Database(':memory:')
  registerTextCodecFunction(mockDb)
  const chats = new ChatsRepository()
  const conversationChunks = new ConversationChunksRepository()
  await ensureCollection('chats', ChatMetadataBaseSchema)
  await ensureCollection('chat_messages', ChatMessageRowSchema)
  await ensureCollection('conversation_chunks', ConversationChunkSchema)
  ensureChatMessageFtsSchema(mockDb)
  repos = useFakeRepositories({
    disguiseTimeline: { findByChatId: async () => [] },
    chats: {
      findByCharacterId: (id) => chats.findByCharacterId(id),
      findAll: () => chats.findAll(),
      getMessages: (id) => chats.getMessages(id),
      findMessageIdsByPhrase: (chatIds, phrase) => chats.findMessageIdsByPhrase(chatIds, phrase),
    },
    conversationChunks: {
      readVectorsForChats: (chatIds, batchSize) => conversationChunks.readVectorsForChats(chatIds, batchSize),
      findIdsMadeFromMessages: (chatIds, messageIds) => conversationChunks.findIdsMadeFromMessages(chatIds, messageIds),
      findByIds: (ids) => conversationChunks.findByIds(ids),
    },
  })
  readMessages = (id) => chats.getMessages(id)
  const seat = (id: string, characterId: string, displayOrder: number) =>
    ({ id, type: 'CHARACTER', characterId, controlledBy: 'llm', displayOrder, createdAt: at(0), updatedAt: at(0) })
  insert('chats', {
    id: CHAT, title: 'The Tidewater Regatta', tags: '[]', chatType: 'salon', createdAt: at(0), updatedAt: at(0),
    participants: JSON.stringify([seat(ADA_SEAT, ADA, 0), seat(BASIL_SEAT, BASIL, 1)]),
  })
})

afterEach(() => {
  jest.restoreAllMocks()
  mockDb.close()
})

describe('the text of a chunk is read for the hits only', () => {
  it.each([
    ['a character', { characterId: ADA, seatHears: heardBySeat }],
    ['the operator', { userId: 'u' }],
  ])('for %s: 200 chunks and a limit of 5', async (_who, scope) => {
    addTwoHundred()
    watch()

    const results = await searchConversationChunks(QUERY, { ...scope, limit: 5 })

    expect(indexes(results)).toEqual([1, 2, 3, 4, 5])
    expect(results[0]).toMatchObject({ chunkId: chunkId(1), chatId: CHAT, conversationTitle: 'The Tidewater Regatta', participantNames: ['Ada'] })
    expect(results[0].content).toContain('Line 1.')
    expect(textsRead.length).toBeLessThanOrEqual(20)
  })

  it('and a phrase said once, in a chunk that scores low, still comes first', async () => {
    addTwoHundred((n) => (n === 200 ? 'She hid the Vermilion Teapot.' : undefined))
    watch()

    const results = await asAda({ limit: 1, ...forPhrase('the vermilion teapot') })

    expect(indexes(results)).toEqual([200])
    expect(results[0].score).toBeCloseTo(0.35 + 0.65 / 2, 1)
    expect(textsRead.length).toBeLessThanOrEqual(20)
  })

  it('and words that are near the phrase and are not it earn nothing', async () => {
    // The index takes both for the phrase: it folds accents and does not see the comma.
    addTwoHundred((n) => (n === 199 ? 'the vermilion, teapot' : n === 200 ? 'the vermilión teapot' : undefined))
    watch()

    const results = await asAda(forPhrase('the vermilion teapot'))

    expect(indexes(results)).toEqual([1, 2, 3, 4, 5])
    expect(textsRead.length).toBeLessThanOrEqual(20)
  })
})

describe('what the search finds by its words', () => {
  it('finds a phrase the index cannot serve by reading the texts', async () => {
    addTwoHundred((n) => (n === 200 ? 'x = a+b-c*d/e' : undefined))
    const results = await asAda({ limit: 1, ...forPhrase('a+b-c*d/e') })
    expect(indexes(results)).toEqual([200])
  })

  it('finds a phrase inside a run of a script written without spaces', async () => {
    addTwoHundred((n) => (n === 200 ? '昨日は港で赤い急須を見つけました。' : undefined))
    const results = await asAda({ limit: 1, ...forPhrase('港で赤い急須を見つけ') })
    expect(indexes(results)).toEqual([200])
  })

  it('finds a phrase when the message index is gone', async () => {
    addTwoHundred((n) => (n === 200 ? 'She hid the Vermilion Teapot.' : undefined))
    mockDb.exec('DROP TABLE "chat_messages_fts"')
    const results = await asAda({ limit: 1, ...forPhrase('the vermilion teapot') })
    expect(indexes(results)).toEqual([200])
  })

  it('finds a speaker by name, and a chat by the title its first chunk carries', async () => {
    addTwoHundred()
    mockDb.prepare('UPDATE conversation_chunks SET "participantNames" = ?, "content" = ? WHERE id = ?')
      .run('["Cordelia Finch"]', textToBlob('## Interchange 150\n\n### Message 150 (Cordelia Finch)\n\nHm.\n'), chunkId(150))
    mockDb.prepare('UPDATE conversation_chunks SET "interchangeIndex" = 0, "content" = ? WHERE id = ?')
      .run(textToBlob('# Conversation: The Tidewater Regatta\n\nHm.\n'), chunkId(160))

    expect((await asAda({ limit: 1, ...forPhrase('cordelia finch') }))[0].chunkId).toBe(chunkId(150))
    expect((await asAda({ limit: 1, ...forPhrase('tidewater regatta') }))[0].chunkId).toBe(chunkId(160))
  })

  it('finds a phrase in an old chunk that names no messages', async () => {
    addTwoHundred((n) => (n === 200 ? 'She hid the Vermilion Teapot.' : undefined))
    mockDb.prepare('UPDATE conversation_chunks SET "messageIds" = ? WHERE id = ?').run('[]', chunkId(200))
    const results = await asAda({ limit: 1, ...forPhrase('the vermilion teapot') })
    expect(indexes(results)).toEqual([200])
  })
})

describe('the search shares the thread', () => {
  slowRowsInEachTest()
  it('gives the event loop a turn while it scores and while it walks the texts', async () => {
    for (let n = 1; n <= 700; n++) addChunk(n, 0.9)
    // The turns there had been as each group of texts was read. All the vectors
    // are scored before the first group, so the two walks are told apart by it.
    const turnsAtEachGroup = async (work: () => Promise<unknown>) => {
      const atGroup: number[] = []
      const readTexts = repos.mocks.conversationChunks.findByIds.getMockImplementation()!
      repos.mocks.conversationChunks.findByIds.mockImplementation((ids) => {
        atGroup.push(turns)
        return readTexts(ids)
      })
      let turns = 0
      let done = false
      const tick = () => { if (!done) { turns++; setImmediate(tick) } }
      setImmediate(tick)
      await work()
      done = true
      repos.mocks.conversationChunks.findByIds.mockImplementation(readTexts)
      return atGroup
    }
    const [whileScoring] = await turnsAtEachGroup(() => asAda())
    expect(whileScoring).toBeGreaterThanOrEqual(3)
    const groups = await turnsAtEachGroup(() => asAda(forPhrase('a+b-c*d/e')))
    expect(groups.length).toBeGreaterThan(2)
    expect(groups.at(-1)! - groups[0]).toBeGreaterThanOrEqual(10)
  })

  it('passes over a chunk deleted while it was scoring', async () => {
    addTwoHundred()
    const search = asAda()
    const deleted = new Promise<void>((resolve) => setImmediate(() => {
      mockDb.prepare('DELETE FROM conversation_chunks WHERE id = ?').run(chunkId(1))
      resolve()
    }))
    const [results] = await Promise.all([search, deleted])
    expect(indexes(results)).toEqual([2, 3, 4, 5, 6])
  })

  it('does not show a whisper that joined a chunk after the seat\'s view was taken', async () => {
    // Basil's whispers fill the first group of texts, so Ada's search loads a second one.
    for (let n = 1; n <= 5; n++) addChunk(n, 0.9 - n * 0.01, `Aside ${n}.`, {}, WHISPER)
    for (let n = 6; n <= 20; n++) addChunk(n, 0.8 - n * 0.01)
    let views = 0
    repos.mocks.chats.getMessages.mockImplementation(async (id) => {
      const events = await readMessages(id)
      if (views++ === 0) {
        addMessage(99, 'SECRET-TO-BASIL', WHISPER)
        mockDb.prepare('UPDATE conversation_chunks SET "messageIds" = ?, "content" = ? WHERE id = ?')
          .run(JSON.stringify([messageId(6), messageId(99)]), textToBlob('## Interchange 6\n\nLine 6.\n\nSECRET-TO-BASIL\n'), chunkId(6))
      }
      return events
    })

    const results = await asAda()

    expect(indexes(results)).toEqual([6, 7, 8, 9, 10])
    expect(results[0].content).toContain('Line 6.')
    expect(results.map((r) => r.content).join('\n')).not.toContain('SECRET-TO-BASIL')
  })
})

describe('readVectorsForChats', () => {
  const read = async (chatIds: string[], batchSize?: number) => {
    const batches: string[][] = []
    for await (const batch of repos.container.conversationChunks.readVectorsForChats(chatIds, batchSize)) {
      batches.push(batch.map((chunk) => chunk.id))
    }
    return batches
  }

  it('reads the embedded chunks of the given chats alone, a batch at a time', async () => {
    for (let n = 1; n <= 5; n++) addChunk(n, 0.9)
    addChunk(6, 0.9, 'Line 6.', { chatId: uuid(1, 2) })
    addChunk(7, 0.9, 'Line 7.', { embedding: null })
    // An empty vector is not searchable.
    addChunk(8, 0.9, 'Line 8.', { embedding: Buffer.alloc(0) })
    watch()

    const batches = await read([CHAT], 2)

    expect(batches.map((batch) => batch.length)).toEqual([2, 2, 1])
    expect(batches.flat().sort()).toEqual([1, 2, 3, 4, 5].map(chunkId))
    expect(textsRead).toEqual([])
  })

  it('asks the database nothing for no chats', async () => {
    watch()
    expect(await read([])).toEqual([])
    expect(statements).toEqual([])
  })
})

describe('what cannot be read', () => {
  it.each([
    ['the chunks cannot be listed or scored', /SELECT[\s\S]*conversation_chunks/],
    ['the text of the hits cannot be read', /SELECT \*[\s\S]*conversation_chunks/],
  ])('fails when %s, and does not answer that nothing matches', async (_what, broken) => {
    addTwoHundred()
    watch(broken)
    await expect(asAda()).rejects.toMatchObject({ code: 'READ_FAILED' })
  })

  it('fails when a chat\'s messages cannot be read, and shows no whisper unjudged', async () => {
    addChunk(1, 0.9, 'SECRET-TO-BASIL', {}, WHISPER)
    watch(/SELECT[\s\S]*"chat_messages"/)
    await expect(asAda()).rejects.toMatchObject({ code: 'READ_FAILED' })
  })

  it('fails when the messages can be read once and not again for the rebuild of a partly hidden chunk', async () => {
    addMixedChunk(1, 0.9)
    const [healthy] = await asAda()
    expect(healthy.content).toContain('Line 1.')
    expect(healthy.content).not.toContain('SECRET-TO-BASIL')

    watch(/SELECT[\s\S]*"chat_messages"/, 1)
    await expect(asAda()).rejects.toMatchObject({ code: 'READ_FAILED' })
  })

  it('still rebuilds a chunk when the names of its speakers cannot be read', async () => {
    addMixedChunk(1, 0.9)
    mockRealSpeakerNames = true
    repos.failReads('characters', 'findByIdRaw')

    const [result] = await asAda()

    expect(result.content).toContain('Line 1.')
    expect(result.content).toContain('(Assistant)')
    expect(result.content).not.toContain('SECRET-TO-BASIL')
  })

  it('does not rebuild one under the real names when the disguises cannot be read (S1.P8)', async () => {
    addMixedChunk(1, 0.9)
    mockRealSpeakerNames = true
    repos.failReads('disguiseTimeline', 'findByChatId')
    await expect(asAda()).rejects.toMatchObject({ code: 'READ_FAILED' })
  })

  it.each([
    ['deleted while the chunk is still stored', () => mockDb.prepare('DELETE FROM chat_messages WHERE "targetParticipantIds" IS NOT NULL').run()],
    ['damaged', () => mockDb.prepare('UPDATE chat_messages SET "role" = ? WHERE "targetParticipantIds" IS NOT NULL').run('NOBODY')],
  ])('does not show the stored text of a whisper whose row is %s', async (_what, spoil) => {
    addChunk(1, 0.9, 'SECRET-TO-BASIL', {}, WHISPER)
    addMixedChunk(2, 0.8)
    addChunk(3, 0.7)
    spoil()

    const results = await asAda()

    // The first has nothing left; the second is made again from the line that is there.
    expect(indexes(results)).toEqual([2, 3])
    expect(results[0].content).toContain('Line 2.')
    expect(results.map((r) => r.content).join('\n')).not.toContain('SECRET-TO-BASIL')
    // The operator still reads what is stored.
    expect(indexes(await searchConversationChunks(QUERY, { userId: 'u', limit: 5 }))).toEqual([1, 2, 3])
  })

  it('leaves out one damaged vector and scores the rest', async () => {
    addTwoHundred()
    mockDb.prepare('UPDATE conversation_chunks SET "embedding" = ? WHERE id = ?').run(Buffer.from([0xeb, 1, 1, 9, 0, 0, 0]), chunkId(1))
    expect(indexes(await asAda())).toEqual([2, 3, 4, 5, 6])
  })

  it('answers nothing for a chat with no chunk that carries a vector', async () => {
    addChunk(1, 0.9, 'Line 1.', { embedding: null })
    expect(await asAda()).toEqual([])
  })
})
