/**
 * `findNamedAttachmentIds` (#1055): which files any message names. The sweep
 * of unsent console uploads deletes what this leaves out, so it covers every
 * chat, survives a malformed list, and throws rather than answer "none" when
 * the read fails.
 */

jest.mock('@/lib/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn(() => ({})) },
}))
jest.mock('@/lib/database/manager', () => ({ rawQuery: jest.fn() }))
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }))

import path from 'path'
import { ChatMessagesOps } from '@/lib/database/repositories/chats-messages.ops'
import type { ChatOpsContext } from '@/lib/database/repositories/chats-ops-context'

const { rawQuery } = jest.requireMock('@/lib/database/manager') as { rawQuery: jest.Mock }

// Real binding by absolute root path — a bare require resolves to the mock.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'))

const SENT = '00000000-0000-4000-8000-000000000001'
const ALSO_SENT = '00000000-0000-4000-8000-000000000002'
const IN_BROKEN_ROW = '00000000-0000-4000-8000-000000000003'
const UNSENT = '00000000-0000-4000-8000-0000000000ff'

describe('findNamedAttachmentIds', () => {
  let db: any
  let ops: ChatMessagesOps

  beforeEach(() => {
    jest.clearAllMocks()
    db = new Database(':memory:')
    db.exec('CREATE TABLE "chat_messages" ("id" TEXT PRIMARY KEY, "chatId" TEXT NOT NULL, "attachments" TEXT)')
    const insert = db.prepare('INSERT INTO "chat_messages" VALUES (?, ?, ?)')
    insert.run('m1', 'chat-a', JSON.stringify([SENT, ALSO_SENT]))
    insert.run('m2', 'chat-b', JSON.stringify([SENT]))
    insert.run('m3', 'chat-b', '[]')
    insert.run('m4', 'chat-b', null)
    insert.run('m5', 'chat-c', `["${IN_BROKEN_ROW}"`)
    rawQuery.mockImplementation(async (sql: string, params: unknown[] = []) => db.prepare(sql).all(...params))
    ops = new ChatMessagesOps({} as ChatOpsContext)
  })

  afterEach(() => db?.close())

  it('answers the ids any chat names, a malformed list included', async () => {
    await expect(ops.findNamedAttachmentIds([SENT, ALSO_SENT, IN_BROKEN_ROW, UNSENT, UNSENT]))
      .resolves.toEqual(new Set([SENT, ALSO_SENT, IN_BROKEN_ROW]))
    expect(rawQuery).toHaveBeenCalledTimes(1)
  })

  it('asks nothing for an empty list', async () => {
    await expect(ops.findNamedAttachmentIds([])).resolves.toEqual(new Set())
    expect(rawQuery).not.toHaveBeenCalled()
  })

  it('throws when the messages cannot be read', async () => {
    db.exec('DROP TABLE "chat_messages"')
    await expect(ops.findNamedAttachmentIds([UNSENT])).rejects.toThrow(/no such table/)
  })
})
