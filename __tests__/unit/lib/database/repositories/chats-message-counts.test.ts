/**
 * Message counts are COUNTs, not transcript reads.
 *
 * The chat list and the home page show a message count per chat. Reading
 * every message (decode, hydrate, Zod) to return `.length` cost a whole
 * transcript per chat; the counts now come from SQL — one COUNT for one chat,
 * one grouped query for the list — against a real SQLite connection here.
 */

jest.mock('@/lib/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn(() => ({})) },
}))

jest.mock('@/lib/database/manager', () => ({
  rawQuery: jest.fn(),
}))

jest.mock('@/lib/realtime/bus', () => ({
  publishRealtime: jest.fn(),
}))

import path from 'path'
import { ChatMessagesOps } from '@/lib/database/repositories/chats-messages.ops'
import { sqliteError } from '@/__tests__/helpers/sqlite-fault'
import type { ChatOpsContext } from '@/lib/database/repositories/chats-ops-context'

const { rawQuery } = jest.requireMock('@/lib/database/manager') as { rawQuery: jest.Mock }

// Real binding by absolute root path — a bare require resolves to the mock.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'))

describe('message counts', () => {
  let db: any
  let ops: ChatMessagesOps
  let find: jest.Mock
  let countDocuments: jest.Mock

  beforeEach(() => {
    jest.clearAllMocks()
    db = new Database(':memory:')
    db.exec('CREATE TABLE "chat_messages" ("id" TEXT PRIMARY KEY, "chatId" TEXT NOT NULL, "type" TEXT, "createdAt" TEXT NOT NULL, "attachments" TEXT)')
    const insert = db.prepare('INSERT INTO "chat_messages" ("id", "chatId", "type", "createdAt") VALUES (?, ?, ?, ?)')
    for (let i = 0; i < 3; i++) insert.run(`a${i}`, 'chat-a', 'message', `2026-01-01T00:00:0${i}.000Z`)
    insert.run('b0', 'chat-b', 'system', '2026-01-01T00:00:00.000Z')

    rawQuery.mockImplementation(async (sql: string, params: unknown[] = []) => db.prepare(sql).all(...params))

    find = jest.fn()
    countDocuments = jest.fn(async (filter: { chatId: string }) =>
      (db.prepare('SELECT COUNT(*) AS n FROM "chat_messages" WHERE "chatId" = ?').get(filter.chatId) as { n: number }).n,
    )
    const ctx = {
      getMessagesCollection: jest.fn(async () => ({ find, countDocuments })),
    } as unknown as ChatOpsContext
    ops = new ChatMessagesOps(ctx)
  })

  afterEach(() => db?.close())

  it('counts one chat without reading its rows', async () => {
    expect(await ops.getMessageCount('chat-a')).toBe(3)
    expect(countDocuments).toHaveBeenCalledWith({ chatId: 'chat-a' })
    expect(find).not.toHaveBeenCalled()
  })

  it('counts many chats in one grouped query; a chat with no rows is absent', async () => {
    const counts = await ops.countByChatIds(['chat-a', 'chat-b', 'chat-empty'])

    expect(counts).toEqual(new Map([['chat-a', 3], ['chat-b', 1]]))
    expect(rawQuery).toHaveBeenCalledTimes(1)
    expect(find).not.toHaveBeenCalled()
  })

  it('binds a long chat list as one parameter', async () => {
    const chatIds = [...Array.from({ length: 40_000 }, (_, i) => `chat-${i}`), 'chat-a']

    const counts = await ops.countByChatIds(chatIds)

    expect(counts.get('chat-a')).toBe(3)
    expect(rawQuery.mock.calls[0][1]).toHaveLength(1)
  })

  it('asks nothing for an empty list', async () => {
    expect(await ops.countByChatIds([])).toEqual(new Map())
    expect(await ops.countAttachmentsByChatIds([])).toEqual(new Map())
    expect(rawQuery).not.toHaveBeenCalled()
  })

  it('counts the different files of a very long list of chats in one query', async () => {
    db.exec(`UPDATE "chat_messages" SET "attachments" = '["f1","f2"]' WHERE "id" = 'a0'`)
    db.exec(`UPDATE "chat_messages" SET "attachments" = '["f2","f3"]' WHERE "id" = 'a1'`)
    db.exec(`UPDATE "chat_messages" SET "attachments" = '["f1' WHERE "id" = 'a2'`)
    const chatIds = [...Array.from({ length: 40_000 }, (_, i) => `chat-${i}`), 'chat-a', 'chat-b']

    expect(await ops.countAttachmentsByChatIds(chatIds)).toEqual(new Map([['chat-a', 3]]))

    expect(rawQuery).toHaveBeenCalledTimes(1)
    expect(rawQuery.mock.calls[0][1]).toHaveLength(1)
  })

  it('does not say that a chat has no files when they cannot be read', async () => {
    rawQuery.mockRejectedValue(sqliteError('SQLITE_IOERR'))
    await expect(ops.countAttachmentsByChatIds(['chat-a'])).rejects.toThrow()
  })
})
