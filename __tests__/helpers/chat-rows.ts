/**
 * The real chats repository, its messages included, over an in-memory
 * database, for a suite that asks what a message's row says. The rest of the
 * container stays with `fakeRepositories`:
 *
 *     const chats = chatRows()
 *     const repos = useFakeRepositories({ chats: chats.stubs, … })
 *     const chat = chats.addChat('The Orangery')
 *     chats.addMessage(chat, { attachments: [LINK] })
 *
 * A suite that also uses `characterRows` gives this its database, because the
 * raw queries can be pointed at one only: `chatRows(characters.db)`.
 *
 * The suite must leave `@/lib/database/manager` mocked (`jest.setup.ts` mocks
 * it). Call `close()` after each test, unless the database is another's.
 */

import path from 'path'
import { randomUUID } from 'crypto'
import type { Database as DatabaseType } from 'better-sqlite3'
import { getDatabaseAsync, rawQuery } from '@/lib/database/manager'
import { SQLiteCollection } from '@/lib/database/backends/sqlite/backend'
import { ChatsRepository } from '@/lib/database/repositories/chats.repository'
import { ChatMessageRowSchema } from '@/lib/database/repositories/chats-messages.ops'
import { classifySchemaColumns, generateDDL } from '@/lib/database/schema-translator'
import { ChatMetadataBaseSchema } from '@/lib/schemas/types'
import type { Stubs } from './fake-repositories'

// `better-sqlite3` is mocked by name; the real driver loads by path.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'))

const THEN = '2026-11-01T00:00:00.000Z'
const TABLES = { chats: ChatMetadataBaseSchema, chat_messages: ChatMessageRowSchema }

export interface MessageRowInput {
  id?: string
  content?: string
  /** The ids the message holds, or the column's own text (`null`: none at all). */
  attachments?: string[] | string | null
  /** The Staff member who posted it. */
  systemSender?: string | null
}

export function chatRows(db: DatabaseType = new Database(':memory:')) {
  const collections = new Map(Object.entries(TABLES).map(([name, schema]) => {
    for (const sql of generateDDL(name, schema)) db.exec(sql)
    const { jsonColumns, arrayColumns, booleanColumns } = classifySchemaColumns(name, schema)
    return [name, new SQLiteCollection(db, name, jsonColumns, arrayColumns, booleanColumns, [], [])] as const
  }))
  // Kept out of the schema on purpose (`announceTranscriptChange`).
  db.exec('ALTER TABLE chats ADD COLUMN transcriptVersion INTEGER DEFAULT 0')
  jest.mocked(getDatabaseAsync).mockResolvedValue({ getCollection: (name: string) => collections.get(name) } as never)
  jest.mocked(rawQuery).mockImplementation((async (sql: string, params: unknown[] = []) => db.prepare(sql).all(...params)) as never)

  const repository = new ChatsRepository()
  const stubs: Record<string, unknown> = {}
  for (let proto = Object.getPrototypeOf(repository); proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
    for (const name of Object.getOwnPropertyNames(proto)) {
      if (!(name in stubs) && (/^(?:find|get)[A-Z]/.test(name) || name === 'updateMessage') && !/^get(?:Messages)?Collection$/.test(name)) {
        stubs[name] = (...args: unknown[]) => (repository as unknown as Record<string, (...a: unknown[]) => unknown>)[name](...args)
      }
    }
  }

  return {
    db,
    repository,
    stubs: stubs as Stubs['chats'],
    /** Insert a chat; answers its id. */
    addChat(title: string): string {
      const id = randomUUID()
      db.prepare('INSERT INTO chats (id, title, createdAt, updatedAt) VALUES (?, ?, ?, ?)').run(id, title, THEN, THEN)
      return id
    },
    /** Insert a message; answers its id. Each is a second later than the one before. */
    addMessage(chatId: string, { id = randomUUID(), content = 'Here it is.', attachments = [], systemSender = null }: MessageRowInput = {}): string {
      const { total } = db.prepare('SELECT COUNT(*) AS total FROM chat_messages').get() as { total: number }
      db.prepare(
        `INSERT INTO chat_messages (id, chatId, type, role, content, attachments, systemSender, createdAt)
         VALUES (?, ?, 'message', 'ASSISTANT', ?, ?, ?, ?)`,
      ).run(
        id, chatId, content, Array.isArray(attachments) ? JSON.stringify(attachments) : attachments, systemSender,
        new Date(Date.parse(THEN) + total * 1000).toISOString(),
      )
      return id
    },
    /** What a message's row holds now. */
    message(id: string): { content: string; attachments: string } {
      return db.prepare('SELECT content, attachments FROM chat_messages WHERE id = ?').get(id) as never
    },
    /** From here on every read of the messages fails, as it does on a damaged database. */
    breakReads(): void {
      db.exec('DROP TABLE chat_messages')
    },
    close: () => { db.close() },
  }
}
