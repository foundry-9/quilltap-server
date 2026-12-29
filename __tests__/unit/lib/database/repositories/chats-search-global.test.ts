/**
 * `searchMessagesGlobal` against a real SQLite connection.
 *
 * The unit tests for the translator (`fts-query.test.ts`) prove which plan a
 * query gets; these prove the SQL those plans produce actually parses, binds
 * and returns the right rows in the right order — including the exact-scan
 * fallback, which is the path a `C++` search takes and the one the old
 * regex→LIKE conversion got wrong.
 *
 * Uses the global `jest` (no `@jest/globals` import) and bare mock factories,
 * per repo test conventions.
 */

jest.mock('@/lib/logger', () => {
  const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() }
  logger.child.mockReturnValue(logger)
  return { logger }
})

jest.mock('@/lib/database/manager', () => ({
  rawQuery: jest.fn(),
}))

import path from 'path'
import { ChatSearchReplaceOps } from '@/lib/database/repositories/chats-search.ops'
import {
  ensureChatMessageFtsSchema,
} from '@/lib/database/backends/sqlite/chat-message-fts'
import { registerTextCodecFunction } from '@/lib/database/backends/sqlite/text-codec-function'
import { textToBlob } from '@/lib/database/text-compression'

const { rawQuery } = jest.requireMock('@/lib/database/manager') as { rawQuery: jest.Mock }
const { logger } = jest.requireMock('@/lib/logger') as { logger: Record<string, jest.Mock> }

// Real binding by absolute root path — a bare require resolves to the mock.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'))

const CREATE_CHAT_MESSAGES = `
  CREATE TABLE "chat_messages" (
    "id" TEXT PRIMARY KEY,
    "chatId" TEXT NOT NULL,
    "type" TEXT DEFAULT 'message',
    "role" TEXT,
    "participantId" TEXT DEFAULT NULL,
    "content" TEXT,
    "systemSender" TEXT DEFAULT NULL,
    "customAnnouncer" TEXT DEFAULT NULL,
    "createdAt" TEXT NOT NULL
  )
`

describe('searchMessagesGlobal', () => {
  let db: any
  let ops: ChatSearchReplaceOps

  const insert = (
    id: string,
    content: unknown,
    createdAt: string,
    overrides: {
      chatId?: string
      type?: string
      role?: string
      systemSender?: string
      customAnnouncer?: string
      participantId?: string
    } = {},
  ) =>
    db
      .prepare(
        'INSERT INTO "chat_messages" ("id","chatId","type","role","participantId","content","systemSender","customAnnouncer","createdAt") VALUES (?,?,?,?,?,?,?,?,?)',
      )
      .run(
        id,
        overrides.chatId ?? 'chat-1',
        overrides.type ?? 'message',
        overrides.role ?? 'USER',
        overrides.participantId ?? null,
        content,
        overrides.systemSender ?? null,
        overrides.customAnnouncer ?? null,
        createdAt,
      )

  beforeEach(() => {
    jest.clearAllMocks()
    db = new Database(':memory:')
    registerTextCodecFunction(db)
    db.exec(CREATE_CHAT_MESSAGES)
    ensureChatMessageFtsSchema(db)

    rawQuery.mockImplementation(async (sql: string, params: unknown[] = []) =>
      db.prepare(sql).all(...params),
    )

    ops = new ChatSearchReplaceOps(
      {
        findById: jest.fn(),
        update: jest.fn(),
        getCollection: jest.fn(),
        getMessagesCollection: jest.fn(),
        generateId: jest.fn(),
        getCurrentTimestamp: jest.fn(),
      } as any,
      {} as any,
    )
  })

  afterEach(() => db?.close())

  it('finds word prefixes through the index, newest first', async () => {
    insert('m1', 'she was walking home', '2026-01-01T00:00:01.000Z')
    insert('m2', 'he walked out', '2026-01-01T00:00:02.000Z')
    insert('m3', 'nothing relevant', '2026-01-01T00:00:03.000Z')

    const hits = await ops.searchMessagesGlobal(['chat-1'], 'walk')
    expect(hits.map(h => h.messageId)).toEqual(['m2', 'm1'])
    expect(hits[0]).toMatchObject({ chatId: 'chat-1', role: 'USER', participantId: null })
  })

  it('honours the limit in SQL rather than after the fact', async () => {
    for (let i = 1; i <= 10; i++) {
      insert(`m${i}`, `the estate, entry ${i}`, `2026-01-01T00:00:${String(i).padStart(2, '0')}.000Z`)
    }
    const hits = await ops.searchMessagesGlobal(['chat-1'], 'estate', 3)
    expect(hits).toHaveLength(3)
    expect(hits.map(h => h.messageId)).toEqual(['m10', 'm9', 'm8'])
  })

  it('keeps the oldest matches, oldest first, when asked (#638) on both paths', async () => {
    for (let i = 1; i <= 10; i++) {
      insert(`m${i}`, `the estate in C++, entry ${i}`, `2026-01-01T00:00:${String(i).padStart(2, '0')}.000Z`)
    }
    const viaIndex = await ops.searchMessagesGlobal(['chat-1'], 'estate', 3, { order: 'oldest' })
    const viaScan = await ops.searchMessagesGlobal(['chat-1'], 'C++', 3, { order: 'oldest' })
    const everyWord = await ops.searchMessagesGlobalEveryWord(['chat-1'], ['estate', 'entry'], 3, { order: 'oldest' })
    expect(viaIndex.map(h => h.messageId)).toEqual(['m1', 'm2', 'm3'])
    expect(viaScan.map(h => h.messageId)).toEqual(['m1', 'm2', 'm3'])
    expect(everyWord.map(h => h.messageId)).toEqual(['m1', 'm2', 'm3'])

    // The default is unchanged: newest first.
    const newest = await ops.searchMessagesGlobal(['chat-1'], 'estate', 3, { order: 'newest' })
    expect(newest.map(h => h.messageId)).toEqual(['m10', 'm9', 'm8'])
  })

  it('applies the window before keeping the oldest matches (#638)', async () => {
    for (let i = 1; i <= 10; i++) {
      insert(`m${i}`, `the estate, entry ${i}`, `2026-01-${String(i).padStart(2, '0')}T12:00:00.000Z`)
    }
    const hits = await ops.searchMessagesGlobal(['chat-1'], 'estate', 2, {
      order: 'oldest',
      window: { from: '2026-01-05T00:00:00.000Z', to: '2026-01-31T00:00:00.000Z' },
    })
    expect(hits.map(h => h.messageId)).toEqual(['m5', 'm6'])
  })

  it('restricts to the chats it was given', async () => {
    insert('m1', 'the estate', '2026-01-01T00:00:01.000Z', { chatId: 'chat-1' })
    insert('m2', 'the estate', '2026-01-01T00:00:02.000Z', { chatId: 'chat-2' })

    const hits = await ops.searchMessagesGlobal(['chat-2'], 'estate')
    expect(hits.map(h => h.messageId)).toEqual(['m2'])
  })

  it('takes a chat list longer than SQLite\'s bound-variable cap on both paths', async () => {
    insert('m1', 'the estate in C++', '2026-01-01T00:00:01.000Z', { chatId: 'chat-40000' })
    insert('m2', 'the estate in C++', '2026-01-01T00:00:02.000Z', { chatId: 'chat-elsewhere' })
    const chatIds = Array.from({ length: 40_000 }, (_, i) => `chat-${i + 1}`)

    const viaIndex = await ops.searchMessagesGlobal(chatIds, 'estate')
    const viaScan = await ops.searchMessagesGlobal(chatIds, 'C++')

    expect(viaIndex.map(h => h.messageId)).toEqual(['m1'])
    expect(viaScan.map(h => h.messageId)).toEqual(['m1'])
    // One JSON parameter for the list, not one placeholder per chat.
    for (const [, params] of rawQuery.mock.calls) {
      expect((params as unknown[]).length).toBeLessThan(5)
    }
  })

  it('decodes a compressed row on the way out', async () => {
    const long = 'a lengthy remark about the estate, repeated at length. '.repeat(20)
    insert('m1', textToBlob(long), '2026-01-01T00:00:01.000Z')

    const hits = await ops.searchMessagesGlobal(['chat-1'], 'estate')
    expect(hits).toHaveLength(1)
    expect(hits[0].content).toBe(long)
  })

  it('falls back to an exact scan for a query FTS cannot answer', async () => {
    insert('m1', 'I write C++ for a living', '2026-01-01T00:00:01.000Z')
    insert('m2', 'a café is not C plus plus', '2026-01-01T00:00:02.000Z')

    const hits = await ops.searchMessagesGlobal(['chat-1'], 'C++')
    expect(hits.map(h => h.messageId)).toEqual(['m1'])
  })

  it('finds a query containing a dot, which the old regex→LIKE path could not', async () => {
    insert('m1', 'Mr. Smith arrived', '2026-01-01T00:00:01.000Z')
    insert('m2', 'Mrs Smith arrived', '2026-01-01T00:00:02.000Z')

    const hits = await ops.searchMessagesGlobal(['chat-1'], 'Mr. Smith')
    expect(hits.map(h => h.messageId)).toEqual(['m1'])
  })

  it('treats a user-typed % or _ as a literal on the fallback path', async () => {
    insert('m1', 'a 5% discount', '2026-01-01T00:00:01.000Z')
    insert('m2', 'no discount at all', '2026-01-01T00:00:02.000Z')

    const hits = await ops.searchMessagesGlobal(['chat-1'], '%')
    expect(hits.map(h => h.messageId)).toEqual(['m1'])
  })

  it('skips system events and non-conversational roles', async () => {
    insert('m1', 'the estate', '2026-01-01T00:00:01.000Z')
    insert('m2', 'the estate', '2026-01-01T00:00:02.000Z', { type: 'system' })
    insert('m3', 'the estate', '2026-01-01T00:00:03.000Z', { role: 'SYSTEM' })

    const hits = await ops.searchMessagesGlobal(['chat-1'], 'estate')
    expect(hits.map(h => h.messageId)).toEqual(['m1'])
  })

  describe('Staff messages and announcement bubbles (#121)', () => {
    const seed = (word: string) => {
      insert('m1', `the character says ${word}`, '2026-01-01T00:00:01.000Z', { role: 'ASSISTANT' })
      insert('m2', `recall: ${word}`, '2026-01-01T00:00:02.000Z', {
        role: 'ASSISTANT',
        systemSender: 'commonplaceBook',
      })
      insert('m3', `hear ye, ${word}`, '2026-01-01T00:00:03.000Z', {
        role: 'ASSISTANT',
        customAnnouncer: '{"kind":"custom","displayName":"Town Crier"}',
      })
    }

    it('are not returned through the index', async () => {
      seed('tabby')
      const hits = await ops.searchMessagesGlobal(['chat-1'], 'tabby')
      expect(hits.map(h => h.messageId)).toEqual(['m1'])
    })

    it('are not returned through the exact-scan fallback', async () => {
      seed('C++')
      const hits = await ops.searchMessagesGlobal(['chat-1'], 'C++')
      expect(hits.map(h => h.messageId)).toEqual(['m1'])
    })

    it('are not returned even when an older index still holds them', async () => {
      seed('tabby')
      // Index the Staff row by hand, as the pre-#121 trigger did.
      const ftsId = db
        .prepare('INSERT INTO "chat_messages_fts_map"("messageId") VALUES (?)')
        .run('m2').lastInsertRowid
      db.prepare('INSERT INTO "chat_messages_fts"(rowid, content) VALUES (?, ?)').run(
        ftsId,
        'recall: tabby',
      )

      const hits = await ops.searchMessagesGlobal(['chat-1'], 'tabby')
      expect(hits.map(h => h.messageId)).toEqual(['m1'])
    })
  })

  it('decodes the message text only AFTER the limit', async () => {
    // SQLite puts the output columns in the sorter, so a qt_text() in the outer
    // SELECT list would decompress every match before the limit applied — 1.2 s
    // instead of 86 ms for a common word across 142k rows. The decode must sit
    // outside the subquery that does the ORDER BY / LIMIT.
    insert('m1', 'the estate', '2026-01-01T00:00:01.000Z')
    await ops.searchMessagesGlobal(['chat-1'], 'estate')

    const sql = (rawQuery.mock.calls[0][0] as string).replace(/\s+/g, ' ')
    const inner = sql.slice(sql.indexOf('FROM (') + 'FROM ('.length, sql.lastIndexOf(') s'))
    expect(inner).toContain('LIMIT ?')
    expect(inner).not.toContain('qt_text')
    expect(sql).toContain('qt_text')
  })

  it('returns nothing when given no chats', async () => {
    await expect(ops.searchMessagesGlobal([], 'estate')).resolves.toEqual([])
    expect(rawQuery).not.toHaveBeenCalled()
  })

  it('falls back to the exact scan when the index is missing entirely', async () => {
    insert('m1', 'the estate', '2026-01-01T00:00:01.000Z')
    db.exec('DROP TABLE "chat_messages_fts"')

    const hits = await ops.searchMessagesGlobal(['chat-1'], 'estate')
    expect(hits.map(h => h.messageId)).toEqual(['m1'])
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('falling back'),
      expect.any(Object),
    )
  })

  describe('a time window and a set of seats, applied before the limit (#596)', () => {
    /** `n` minutes after 2026-03-01T00:00Z, as a stored ISO timestamp. */
    const at = (n: number) => new Date(Date.UTC(2026, 2, 1) + n * 60_000).toISOString()
    const WINDOW = { from: '2026-01-10T00:00:00.000Z', to: '2026-01-20T23:59:59.999Z' }

    /**
     * 250 matches newer than the window (more than any cap a caller uses),
     * four inside it, two older than it.
     */
    const seedAroundWindow = (text: string) => {
      for (let i = 0; i < 250; i++) insert(`new-${i}`, `${text} ${i}`, at(i))
      insert('in-1', `${text} a`, '2026-01-11T08:00:00.000Z')
      insert('in-2', `${text} b`, '2026-01-12T08:00:00.000Z')
      insert('in-3', `${text} c`, '2026-01-15T08:00:00.000Z')
      insert('in-4', `${text} d`, '2026-01-19T08:00:00.000Z')
      insert('old-1', `${text} e`, '2026-01-02T08:00:00.000Z')
      insert('old-2', `${text} f`, '2026-01-05T08:00:00.000Z')
    }

    it('finds the matches inside a window under 200 newer ones, through the index', async () => {
      seedAroundWindow('the ring')
      const hits = await ops.searchMessagesGlobal(['chat-1'], 'ring', 200, { window: WINDOW })
      expect(hits.map(h => h.messageId)).toEqual(['in-4', 'in-3', 'in-2', 'in-1'])
    })

    it('finds the matches inside a window under 200 newer ones, through the exact scan', async () => {
      seedAroundWindow('I write C++')
      const hits = await ops.searchMessagesGlobal(['chat-1'], 'C++', 200, { window: WINDOW })
      expect(hits.map(h => h.messageId)).toEqual(['in-4', 'in-3', 'in-2', 'in-1'])
    })

    it('counts its limit inside the window', async () => {
      seedAroundWindow('the ring')
      const hits = await ops.searchMessagesGlobal(['chat-1'], 'ring', 2, { window: WINDOW })
      expect(hits.map(h => h.messageId)).toEqual(['in-4', 'in-3'])
    })

    it('includes both ends of the window and nothing a millisecond outside', async () => {
      insert('before', 'the ring', '2026-01-09T23:59:59.999Z')
      insert('at-from', 'the ring', WINDOW.from)
      insert('at-to', 'the ring', WINDOW.to)
      insert('after', 'the ring', '2026-01-21T00:00:00.000Z')
      for (const q of ['ring', '%']) {
        if (q === '%') {
          db.exec(`UPDATE "chat_messages" SET "content" = 'a 5% ring'`)
        }
        const hits = await ops.searchMessagesGlobal(['chat-1'], q, 200, { window: WINDOW })
        expect(hits.map(h => h.messageId)).toEqual(['at-to', 'at-from'])
      }
    })

    it('keeps only the given seats, under 200 newer lines from another seat, on both paths', async () => {
      for (let i = 0; i < 250; i++) insert(`other-${i}`, `the ring and C++ ${i}`, at(i), { participantId: 'seat-other' })
      insert('mine-1', 'the ring and C++', '2026-01-11T08:00:00.000Z', { participantId: 'seat-mine' })
      insert('mine-2', 'the ring and C++', '2026-01-12T08:00:00.000Z', { participantId: 'seat-mine-elsewhere' })
      insert('nobody', 'the ring and C++', '2026-01-13T08:00:00.000Z')

      for (const q of ['ring', 'C++']) {
        const hits = await ops.searchMessagesGlobal(['chat-1'], q, 200, {
          participantIds: ['seat-mine', 'seat-mine-elsewhere'],
        })
        expect(hits.map(h => h.messageId)).toEqual(['mine-2', 'mine-1'])
      }
    })

    it('combines the window and the seats', async () => {
      insert('mine-in', 'the ring', '2026-01-11T08:00:00.000Z', { participantId: 'seat-mine' })
      insert('mine-out', 'the ring', '2026-02-11T08:00:00.000Z', { participantId: 'seat-mine' })
      insert('other-in', 'the ring', '2026-01-12T08:00:00.000Z', { participantId: 'seat-other' })
      const hits = await ops.searchMessagesGlobal(['chat-1'], 'ring', 200, {
        window: WINDOW,
        participantIds: ['seat-mine'],
      })
      expect(hits.map(h => h.messageId)).toEqual(['mine-in'])
    })

    it('matches nothing for an empty set of seats, without a query', async () => {
      insert('m1', 'the ring', '2026-01-11T08:00:00.000Z', { participantId: 'seat-mine' })
      await expect(ops.searchMessagesGlobal(['chat-1'], 'ring', 200, { participantIds: [] })).resolves.toEqual([])
      expect(rawQuery).not.toHaveBeenCalled()
    })

    it('binds the window and the seats as parameters, a long seat list as one', async () => {
      insert('m1', 'the ring', '2026-01-11T08:00:00.000Z', { participantId: 'seat-1000' })
      const seats = Array.from({ length: 1_000 }, (_, i) => `seat-${i + 1}`)
      const hits = await ops.searchMessagesGlobal(['chat-1'], 'ring', 200, { window: WINDOW, participantIds: seats })
      expect(hits.map(h => h.messageId)).toEqual(['m1'])

      const [sql, params] = rawQuery.mock.calls[0] as [string, unknown[]]
      expect(sql).not.toContain('2026-01')
      expect(sql).not.toContain('seat-')
      expect(params).toEqual(['"ring"*', 'chat-1', WINDOW.from, WINDOW.to, JSON.stringify(seats), 200])
    })

    it('sends the same query as before when no filter is given', async () => {
      insert('m1', 'the ring', '2026-01-11T08:00:00.000Z')
      await ops.searchMessagesGlobal(['chat-1'], 'ring', 200)
      await ops.searchMessagesGlobal(['chat-1'], 'C++', 200)
      for (const [sql, params] of rawQuery.mock.calls as Array<[string, unknown[]]>) {
        expect(sql).not.toContain('"createdAt" >=')
        expect(sql).not.toContain('"participantId" IN')
        expect(params).toHaveLength(3)
      }
    })

    it('leaves the query plan as it was on both paths', async () => {
      db.exec('CREATE INDEX "idx_chat_messages_chatId" ON "chat_messages" ("chatId")')
      db.exec('CREATE INDEX "idx_chat_messages_createdAt" ON "chat_messages" ("createdAt" DESC)')
      const plan = (sql: string, params: unknown[]) =>
        db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params).map((row: { detail: string }) => row.detail)
      const filters = { window: WINDOW, participantIds: ['seat-a', 'seat-b'] }

      for (const q of ['ring', 'C++']) {
        rawQuery.mockClear()
        await ops.searchMessagesGlobal(['chat-1', 'chat-2'], q, 200)
        await ops.searchMessagesGlobal(['chat-1', 'chat-2'], q, 200, filters)
        const [[plainSql, plainParams], [filteredSql, filteredParams]] = rawQuery.mock.calls as Array<[string, unknown[]]>
        const before = plan(plainSql, plainParams)
        const after = plan(filteredSql, filteredParams)
        expect(after).toEqual(before)
        expect(before.join('\n')).toContain(q === 'ring' ? 'VIRTUAL TABLE' : 'idx_chat_messages_chatId')
      }
    })
  })
})
