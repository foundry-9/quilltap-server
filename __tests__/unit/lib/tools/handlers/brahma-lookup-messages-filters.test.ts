/**
 * `lookup_messages` with a date window and a speaker, against a real SQLite
 * message table (#596).
 *
 * The handler's own unit test mocks `searchMessagesGlobal` with a handful of
 * rows, so the search's cap never applies there. Here the search is the real
 * `ChatSearchReplaceOps.searchMessagesGlobal` over an in-memory database with
 * the real full-text index, and the fixtures hold more matches than the cap.
 *
 * Uses the global `jest` and bare mock factories, per repo test conventions.
 */

import path from 'path'
import { ChatSearchReplaceOps } from '@/lib/database/repositories/chats-search.ops'
import { ensureChatMessageFtsSchema } from '@/lib/database/backends/sqlite/chat-message-fts'
import { registerTextCodecFunction } from '@/lib/database/backends/sqlite/text-codec-function'
import { getRepositories } from '@/lib/repositories/factory'
import { executeLookupMessagesTool } from '@/lib/tools/handlers/brahma-lookup-handler'

jest.mock('@/lib/database/manager', () => ({
  rawQuery: jest.fn(),
}))
jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}))
jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: () => ({ warn: jest.fn(), debug: jest.fn(), info: jest.fn(), error: jest.fn() }),
}))
jest.mock('@/lib/memory/time/calendar-refresh', () => ({
  refreshMemoryTimeZone: async () => 'UTC',
}))

const { rawQuery } = jest.requireMock('@/lib/database/manager') as { rawQuery: jest.Mock }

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

// Invented cast. Wren is an LLM character in the drawing room and the
// player's own character on the terrace (a user-driven seat); in the study the
// player impersonates her seat for a turn. Odile is played by the player.
const WREN = { id: 'char-wren', name: 'Wren', aliases: [], controlledBy: 'llm' }
const ODILE = { id: 'char-odile', name: 'Odile', aliases: [], controlledBy: 'user' }
const BASTIEN = { id: 'char-bastien', name: 'Bastien', aliases: [], controlledBy: 'llm' }
const CAST = [WREN, ODILE, BASTIEN]

const DRAWING_ROOM = {
  id: 'chat-drawing-room',
  title: 'The Drawing Room',
  chatType: 'salon',
  createdAt: '2026-01-01T00:00:00.000Z',
  participants: [
    { id: 'seat-dr-wren', characterId: 'char-wren', controlledBy: 'llm' },
    { id: 'seat-dr-odile', characterId: 'char-odile', controlledBy: 'user' },
  ],
  impersonatingParticipantIds: [],
}
const TERRACE = {
  id: 'chat-terrace',
  title: 'The Terrace',
  chatType: 'salon',
  createdAt: '2026-01-02T00:00:00.000Z',
  participants: [
    { id: 'seat-te-wren', characterId: 'char-wren', controlledBy: 'user' },
    { id: 'seat-te-bastien', characterId: 'char-bastien', controlledBy: 'llm' },
  ],
  impersonatingParticipantIds: [],
}
const STUDY = {
  id: 'chat-study',
  title: 'The Study',
  chatType: 'salon',
  createdAt: '2026-01-03T00:00:00.000Z',
  participants: [
    { id: 'seat-st-wren', characterId: 'char-wren', controlledBy: 'llm' },
    { id: 'seat-st-odile', characterId: 'char-odile', controlledBy: 'user' },
    { id: 'seat-st-bastien', characterId: 'char-bastien', controlledBy: 'llm' },
  ],
  impersonatingParticipantIds: ['seat-st-wren'],
}
const LIBRARY = {
  id: 'chat-library',
  title: 'The Library',
  chatType: 'salon',
  createdAt: '2026-01-04T00:00:00.000Z',
  participants: [{ id: 'seat-li-bastien', characterId: 'char-bastien', controlledBy: 'llm' }],
  impersonatingParticipantIds: [],
}
const CHATS = [DRAWING_ROOM, TERRACE, STUDY, LIBRARY]

/** The message ids of a plain (ungrouped) answer, newest first. */
const hitIds = (result: unknown) => (result as { hits: Array<{ messageId: string }> }).hits.map(h => h.messageId)

/** `n` minutes after 2026-03-01T00:00Z, as a stored ISO timestamp. */
const at = (n: number) => new Date(Date.UTC(2026, 2, 1) + n * 60_000).toISOString()

describe('lookup_messages filters in the query (#596)', () => {
  let db: any
  let ops: ChatSearchReplaceOps

  const insert = (id: string, chatId: string, participantId: string | null, role: string, content: string, createdAt: string) =>
    db
      .prepare('INSERT INTO "chat_messages" ("id","chatId","role","participantId","content","createdAt") VALUES (?,?,?,?,?,?)')
      .run(id, chatId, role, participantId, content, createdAt)

  beforeEach(() => {
    jest.clearAllMocks()
    db = new Database(':memory:')
    registerTextCodecFunction(db)
    db.exec(CREATE_CHAT_MESSAGES)
    ensureChatMessageFtsSchema(db)
    rawQuery.mockImplementation(async (sql: string, params: unknown[] = []) => db.prepare(sql).all(...params))

    ops = new ChatSearchReplaceOps({} as any, {} as any)
    jest.mocked(getRepositories).mockReturnValue({
      disguiseTimeline: { findByChatId: async () => [] },
      characters: {
        findById: jest.fn(async (id: string) => CAST.find(c => c.id === id) ?? null),
        findByIdRaw: jest.fn(async (id: string) => CAST.find(c => c.id === id) ?? null),
        findAllRaw: jest.fn(async () => CAST),
        findAll: jest.fn(async () => CAST),
        findByIds: jest.fn(async (ids: string[]) => CAST.filter(c => ids.includes(c.id))),
      },
      chats: {
        findAll: jest.fn(async () => CHATS),
        findById: jest.fn(async (id: string) => CHATS.find(c => c.id === id) ?? null),
        findByCharacterId: jest.fn(async (id: string) => CHATS.filter(c => c.participants.some(p => p.characterId === id))),
        searchMessagesGlobal: jest.fn((...args: Parameters<ChatSearchReplaceOps['searchMessagesGlobal']>) =>
          ops.searchMessagesGlobal(...args)),
        searchMessagesGlobalEveryWord: jest.fn((...args: Parameters<ChatSearchReplaceOps['searchMessagesGlobalEveryWord']>) =>
          ops.searchMessagesGlobalEveryWord(...args)),
      },
    } as any)
  })

  afterEach(() => db?.close())

  it('finds matches inside a window that has more than 200 newer matches after it', async () => {
    for (let i = 0; i < 250; i++) insert(`new-${i}`, 'chat-drawing-room', 'seat-dr-wren', 'ASSISTANT', `the ring, again ${i}`, at(i))
    insert('in-1', 'chat-drawing-room', 'seat-dr-wren', 'ASSISTANT', 'She turned the ring over.', '2026-01-12T09:00:00.000Z')
    insert('in-2', 'chat-terrace', 'seat-te-bastien', 'ASSISTANT', 'A ring of keys.', '2026-01-14T09:00:00.000Z')
    insert('old-1', 'chat-terrace', 'seat-te-bastien', 'ASSISTANT', 'The ring was lost.', '2026-01-02T09:00:00.000Z')

    const result = await executeLookupMessagesTool({ query: 'ring', since: '2026-01-10', until: '2026-01-20' }, { userId: 'u' })
    expect(result).toMatchObject({ success: true, count: 2, totalHits: '2' })
    expect(hitIds(result)).toEqual(['in-2', 'in-1'])

    const grouped = await executeLookupMessagesTool(
      { query: 'ring', since: '2026-01-10', until: '2026-01-20', group_by: 'conversation' },
      { userId: 'u' },
    )
    expect(grouped).toMatchObject({ success: true, totalHits: '2', conversationCount: 2 })
  })

  it('says "at least" only when 200 matches inside the window were read', async () => {
    for (let i = 0; i < 250; i++) insert(`in-${i}`, 'chat-drawing-room', 'seat-dr-wren', 'ASSISTANT', `the ring ${i}`, at(i))
    const result = await executeLookupMessagesTool({ query: 'ring', since: '2026-03-01' }, { userId: 'u' })
    expect(result).toMatchObject({ success: true, totalHits: 'at least 200' })
  })

  it('finds a speaker\'s lines under more than 200 newer lines from someone else', async () => {
    for (let i = 0; i < 250; i++) insert(`bastien-${i}`, 'chat-terrace', 'seat-te-bastien', 'ASSISTANT', `the ring ${i}`, at(i))
    insert('wren-1', 'chat-terrace', 'seat-te-wren', 'USER', 'My ring, if you please.', '2026-01-12T09:00:00.000Z')

    const result = await executeLookupMessagesTool({ query: 'ring', speaker: 'Wren' }, { userId: 'u' })
    expect(result).toMatchObject({ success: true, count: 1, totalHits: '1' })
    expect(hitIds(result)).toEqual(['wren-1'])
  })

  it('applies the window and the every-word search together', async () => {
    for (let i = 0; i < 250; i++) insert(`new-${i}`, 'chat-drawing-room', 'seat-dr-wren', 'ASSISTANT', `the finger ${i}`, at(i))
    insert('in-1', 'chat-drawing-room', 'seat-dr-wren', 'ASSISTANT', 'Slip it onto her finger, the ring.', '2026-01-12T09:00:00.000Z')

    const result = await executeLookupMessagesTool({ query: 'ring finger', since: '2026-01-10', until: '2026-01-20' }, { userId: 'u' })
    expect(result).toMatchObject({ success: true, count: 1, totalHits: '1', matchedAs: expect.stringContaining('every word') })
  })

  it('finds an older message holding every word under more than 200 newer hits for one word (#637)', async () => {
    for (let i = 0; i < 250; i++) insert(`new-${i}`, 'chat-drawing-room', 'seat-dr-wren', 'ASSISTANT', `the finger ${i}`, at(i))
    insert('old-1', 'chat-drawing-room', 'seat-dr-wren', 'ASSISTANT', 'Slip it onto her finger, the ring.', '2026-01-12T09:00:00.000Z')

    const result = await executeLookupMessagesTool({ query: 'ring finger' }, { userId: 'u' })
    expect(result).toMatchObject({ success: true, count: 1, totalHits: '1', matchedAs: expect.stringContaining('every word') })
    expect(hitIds(result)).toEqual(['old-1'])

    const grouped = await executeLookupMessagesTool({ query: 'ring finger', group_by: 'conversation' }, { userId: 'u' })
    expect(grouped).toMatchObject({ success: true, totalHits: '1', conversationCount: 1 })
  })

  it('says "at least" when 200 messages holding every word were read', async () => {
    for (let i = 0; i < 250; i++) insert(`both-${i}`, 'chat-drawing-room', 'seat-dr-wren', 'ASSISTANT', `her finger and the ring ${i}`, at(i))
    const result = await executeLookupMessagesTool({ query: 'ring, finger' }, { userId: 'u' })
    expect(result).toMatchObject({ success: true, totalHits: 'at least 200', matchedAs: expect.stringContaining('every word') })
  })

  it('finds the first time something was said under more than 200 newer matches (#638)', async () => {
    for (let i = 0; i < 250; i++) insert(`new-${i}`, 'chat-drawing-room', 'seat-dr-wren', 'ASSISTANT', `the ring, again ${i}`, at(i))
    insert('first', 'chat-terrace', 'seat-te-bastien', 'ASSISTANT', 'A ring of keys.', '2026-01-02T09:00:00.000Z')
    insert('second', 'chat-drawing-room', 'seat-dr-wren', 'ASSISTANT', 'She turned the ring over.', '2026-01-12T09:00:00.000Z')

    const result = await executeLookupMessagesTool({ query: 'ring', order: 'oldest', limit: 3 }, { userId: 'u' })
    expect(result).toMatchObject({ success: true, order: 'oldest', count: 3, totalHits: 'at least 200' })
    expect(hitIds(result)).toEqual(['first', 'second', 'new-0'])
    expect((result as { note?: string }).note).toContain('these are the oldest 3')

    // Grouped: the terrace and the drawing room both hold the oldest hits; the
    // terrace holds one, the drawing room the rest of the 200 read.
    const grouped = await executeLookupMessagesTool({ query: 'ring', order: 'oldest', group_by: 'conversation' }, { userId: 'u' })
    expect(grouped).toMatchObject({ success: true, order: 'oldest', totalHits: 'at least 200', conversationCount: 2 })
    const conversations = (grouped as unknown as { conversations: Array<{ conversation: { id: string }; hits: number; firstHitAt: string }> }).conversations
    expect(conversations.map(c => [c.conversation.id, c.hits])).toEqual([['chat-drawing-room', 199], ['chat-terrace', 1]])
    expect(conversations[0].firstHitAt).toBe('2026-01-12T09:00:00.000Z')
  })

  it('applies the speaker before keeping the oldest matches (#638)', async () => {
    insert('bastien-old', 'chat-terrace', 'seat-te-bastien', 'ASSISTANT', 'The ring, first.', '2026-01-01T09:00:00.000Z')
    insert('wren-1', 'chat-terrace', 'seat-te-wren', 'USER', 'My ring, if you please.', '2026-01-12T09:00:00.000Z')
    insert('wren-2', 'chat-terrace', 'seat-te-wren', 'USER', 'The ring again.', '2026-01-13T09:00:00.000Z')

    const result = await executeLookupMessagesTool({ query: 'ring', speaker: 'Wren', order: 'oldest', limit: 1 }, { userId: 'u' })
    expect(hitIds(result)).toEqual(['wren-1'])
  })

  it('leaves the answer as before when no order is given', async () => {
    insert('a', 'chat-terrace', 'seat-te-bastien', 'ASSISTANT', 'The ring, first.', '2026-01-01T09:00:00.000Z')
    insert('b', 'chat-terrace', 'seat-te-bastien', 'ASSISTANT', 'The ring, second.', '2026-01-02T09:00:00.000Z')
    const result = await executeLookupMessagesTool({ query: 'ring' }, { userId: 'u' })
    expect(hitIds(result)).toEqual(['b', 'a'])
    expect(result).not.toHaveProperty('order')
  })

  it('matches every word as a substring when a word is too short for the index', async () => {
    insert('short-1', 'chat-drawing-room', 'seat-dr-wren', 'ASSISTANT', 'Plan B is the ring.', '2026-01-12T09:00:00.000Z')
    insert('short-2', 'chat-drawing-room', 'seat-dr-wren', 'ASSISTANT', 'Only the ring.', '2026-01-13T09:00:00.000Z')
    const hits = await ops.searchMessagesGlobalEveryWord(['chat-drawing-room'], ['B', 'ring'], 200)
    expect(hits.map(h => h.messageId)).toEqual(['short-1'])
  })

  describe('the speaker rule agrees with the filter it replaced', () => {
    /** The rule as the handler applied it to fetched rows before #596. */
    function oldSpeakerFilter(
      hit: { chatId: string; participantId: string | null },
      speakerCharacterId: string,
      chats: typeof CHATS,
    ): boolean {
      const seat = chats.find(c => c.id === hit.chatId)?.participants.find(p => p.id === hit.participantId)
      return seat?.characterId === speakerCharacterId
    }

    beforeEach(() => {
      let n = 0
      const line = (chatId: string, participantId: string | null, role: string) =>
        insert(`line-${++n}`, chatId, participantId, role, `the lantern, line ${n}`, at(n))
      // The drawing room: Wren as an LLM seat, Odile as the player's seat.
      line('chat-drawing-room', 'seat-dr-wren', 'ASSISTANT')
      line('chat-drawing-room', 'seat-dr-odile', 'USER')
      line('chat-drawing-room', 'seat-dr-wren', 'ASSISTANT')
      // The terrace: Wren is the player's own (user-driven) seat.
      line('chat-terrace', 'seat-te-wren', 'USER')
      line('chat-terrace', 'seat-te-bastien', 'ASSISTANT')
      line('chat-terrace', 'seat-te-wren', 'USER')
      // The study: the player impersonates Wren's seat for a turn (the row
      // keeps the seat's id), and Odile and Bastien speak too.
      line('chat-study', 'seat-st-wren', 'USER')
      line('chat-study', 'seat-st-wren', 'ASSISTANT')
      line('chat-study', 'seat-st-odile', 'USER')
      line('chat-study', 'seat-st-bastien', 'ASSISTANT')
      // A line with no seat, and one from a seat that has left the chat.
      line('chat-study', null, 'USER')
      line('chat-study', 'seat-gone', 'ASSISTANT')
      // The library: Bastien alone.
      line('chat-library', 'seat-li-bastien', 'ASSISTANT')
    })

    it.each([WREN, ODILE, BASTIEN])('picks the same lines for $name', async (speaker) => {
      const result = await executeLookupMessagesTool({ query: 'lantern', speaker: speaker.name, limit: 30 }, { userId: 'u' })
      const viaQuery = hitIds(result)

      // The old rule over every matching row (no cap), in the speaker's chats.
      const speakerChats = CHATS.filter(c => c.participants.some(p => p.characterId === speaker.id))
      const every = await ops.searchMessagesGlobal(speakerChats.map(c => c.id), 'lantern', 10_000)
      const viaOldRule = every.filter(hit => oldSpeakerFilter(hit, speaker.id, CHATS)).map(h => h.messageId)

      expect(viaOldRule.length).toBeGreaterThan(0)
      expect(viaQuery).toEqual(viaOldRule)
    })

    it('counts the impersonated turn and the user-driven seat as Wren\'s', async () => {
      const result = await executeLookupMessagesTool({ query: 'lantern', speaker: 'Wren', limit: 30 }, { userId: 'u' })
      expect(hitIds(result)).toEqual([
        'line-8', 'line-7', 'line-6', 'line-4', 'line-3', 'line-1',
      ])
    })
  })
})
