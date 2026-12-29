/**
 * `findChatIdsWithMessageText` against a real SQLite connection, with and
 * without the `chatIds` scope a character's Conversations tab passes (#523).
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
import { registerTextCodecFunction } from '@/lib/database/backends/sqlite/text-codec-function'
import { textToBlob } from '@/lib/database/text-compression'

const { rawQuery } = jest.requireMock('@/lib/database/manager') as { rawQuery: jest.Mock }

// Real binding by absolute root path — a bare require resolves to the mock.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'))

describe('findChatIdsWithMessageText', () => {
  let db: any
  let ops: ChatSearchReplaceOps

  const insert = (id: string, chatId: string, content: unknown, role = 'USER', type = 'message', opaque: unknown = null) =>
    db
      .prepare('INSERT INTO "chat_messages" ("id","chatId","type","role","content","opaqueContent") VALUES (?,?,?,?,?,?)')
      .run(id, chatId, type, role, content, opaque)

  beforeEach(() => {
    jest.clearAllMocks()
    db = new Database(':memory:')
    registerTextCodecFunction(db)
    db.exec(`
      CREATE TABLE "chat_messages" (
        "id" TEXT PRIMARY KEY,
        "chatId" TEXT NOT NULL,
        "type" TEXT DEFAULT 'message',
        "role" TEXT,
        "content" TEXT,
        "opaqueContent" TEXT
      )
    `)
    rawQuery.mockImplementation(async (sql: string, params: unknown[] = []) => db.prepare(sql).all(...params))
    ops = new ChatSearchReplaceOps({} as any, {} as any)

    insert('m1', 'chat-a', 'The Lantern was lit')
    insert('m2', 'chat-b', textToBlob('a lantern in the window'), 'ASSISTANT')
    insert('m3', 'chat-c', 'the lantern again')
    insert('m4', 'chat-d', 'a lantern note', 'SYSTEM')
    insert('m5', 'chat-e', '{"lantern":1}', 'TOOL')
    insert('m6', 'chat-f', 'Staff line', 'ASSISTANT', 'message', 'a neutral lantern line')
    insert('m7', 'chat-g', 'Éclair for tea')
  })

  afterEach(() => db?.close())

  it('scans every chat when no scope is given', async () => {
    const ids = await ops.findChatIdsWithMessageText('LANTERN')
    expect(ids.sort()).toEqual(['chat-a', 'chat-b', 'chat-c', 'chat-f'])
  })

  it('scans only the chats it is given', async () => {
    const ids = await ops.findChatIdsWithMessageText('lantern', { chatIds: ['chat-a', 'chat-b', 'chat-d', 'chat-x'] })
    expect(ids.sort()).toEqual(['chat-a', 'chat-b'])
  })

  it('takes a scope longer than SQLite\'s bound-variable cap', async () => {
    const chatIds = [...Array.from({ length: 40_000 }, (_, i) => `chat-${i}`), 'chat-c']
    expect(await ops.findChatIdsWithMessageText('lantern', { chatIds })).toEqual(['chat-c'])
  })

  it('answers an empty scope without a query', async () => {
    expect(await ops.findChatIdsWithMessageText('lantern', { chatIds: [] })).toEqual([])
    expect(rawQuery).not.toHaveBeenCalled()
  })

  it('folds ASCII case only', async () => {
    expect(await ops.findChatIdsWithMessageText('ÉCLAIR')).toEqual(['chat-g'])
    expect(await ops.findChatIdsWithMessageText('éclair')).toEqual([])
  })
})
