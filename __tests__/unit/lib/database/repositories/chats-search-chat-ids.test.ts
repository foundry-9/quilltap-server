/**
 * The two ways to ask which chats hold some text, on a real SQLite connection
 * with the message index and its triggers:
 *
 * - `findChatIdsMatching`, for a person's search (a character's Conversations
 *   tab). It asks the index, by whole words, and reads no message. Only what
 *   the index cannot serve is looked for in the text: single letters,
 *   punctuation, and a term in a script written without spaces.
 * - `findChatIdsWithMessageText`, for Search & Replace, which must find part of
 *   a word. It reads the text, a group of chats at a time.
 *
 * The tests look at the statements that ran. They never assert a time.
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
import { ensureChatMessageFtsSchema } from '@/lib/database/backends/sqlite/chat-message-fts'
import { registerTextCodecFunction } from '@/lib/database/backends/sqlite/text-codec-function'
import { ChatSearchReplaceOps, MAX_SEARCH_QUERY_LENGTH } from '@/lib/database/repositories/chats-search.ops'
import { generateDDL } from '@/lib/database/schema-translator'
import { textToBlob } from '@/lib/database/text-compression'
import { ChatMessageRowSchema } from '@/lib/schemas/chat-message-row.types'
import { everyRowTakes } from '../../../../helpers/slow-rows'
import { sqliteError } from '../../../../helpers/sqlite-fault'

const { rawQuery } = jest.requireMock('@/lib/database/manager') as { rawQuery: jest.Mock }

// Real binding by absolute root path — a bare require resolves to the mock.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'))

let db: any
let ops: ChatSearchReplaceOps
let stored = 0

/** One line of a chat, compressed as the app stores it. */
function say(chatId: string, content: string, row: Record<string, unknown> = {}): string {
  const line: Record<string, unknown> = {
    id: `m${++stored}`, chatId, type: 'message', role: 'USER', content: textToBlob(content), attachments: '[]',
    createdAt: '2026-01-02T00:00:00.000Z', ...row,
  }
  const names = Object.keys(line)
  db.prepare(`INSERT INTO "chat_messages" (${names.map((n) => `"${n}"`).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`)
    .run(...Object.values(line))
  return line.id as string
}

const run = async (sql: string, params: unknown[] = []) => db.prepare(sql).all(...params)
const statements = () => rawQuery.mock.calls.map(([sql]) => String(sql))
const chatsNamedIn = (params: unknown[]) => params.filter((param) => /^chat-\d+$/.test(String(param)))
/** The second statement that reads fails, as on a drive that has gone bad. */
const failTheSecond = () => {
  let ran = 0
  rawQuery.mockImplementation(async (sql: string, params?: unknown[]) => {
    if (++ran === 2) throw sqliteError('SQLITE_IOERR')
    return run(sql, params)
  })
}
const fifty = Array.from({ length: 50 }, (_, n) => `chat-${n + 1}`)

beforeEach(() => {
  jest.clearAllMocks()
  stored = 0
  db = new Database(':memory:')
  registerTextCodecFunction(db)
  for (const sql of generateDDL('chat_messages', ChatMessageRowSchema)) db.exec(sql)
  ensureChatMessageFtsSchema(db)
  rawQuery.mockImplementation(run)
  ops = new ChatSearchReplaceOps({} as any, {} as any)
})

afterEach(() => {
  jest.restoreAllMocks()
  db?.close()
})

describe('findChatIdsMatching', () => {
  it('finds whole words, the last by its beginning, in one statement that reads no text', async () => {
    say('chat-1', 'They met under the arbour.')
    say('chat-2', 'The harbour was empty.', { role: 'ASSISTANT' })
    say('chat-3', 'An ARBORIST came by.', { role: 'ASSISTANT' })
    say('chat-4', 'Under the old arbour.')

    expect((await ops.findChatIdsMatching('arb', ['chat-1', 'chat-2', 'chat-3'])).sort()).toEqual(['chat-1', 'chat-3'])

    expect(statements()).toHaveLength(1)
    expect(statements()[0]).toContain('MATCH ?')
    expect(statements()[0]).not.toMatch(/LIKE|qt_text/)
  })

  it('takes words together and in order, and ignores accents and punctuation', async () => {
    say('chat-1', 'The old café, at noon.')
    say('chat-2', 'A café that is old.')

    expect(await ops.findChatIdsMatching('OLD Cafe at no', ['chat-1', 'chat-2'])).toEqual(['chat-1'])
  })

  it('names a chat once, however many of its lines match', async () => {
    say('chat-1', 'A lantern.')
    say('chat-1', 'The lantern again.')

    expect(await ops.findChatIdsMatching('lantern', ['chat-1'])).toEqual(['chat-1'])
  })

  it('goes by the term and not by the message: a word is not found inside another beside Japanese', async () => {
    say('chat-1', 'The harbour, 昨日は庭園で会いました。')
    say('chat-2', 'The arbour, 昨日は庭園で会いました。')

    expect(await ops.findChatIdsMatching('arb', ['chat-1', 'chat-2'])).toEqual(['chat-2'])
    expect(statements()).toHaveLength(1)
    expect(statements()[0]).not.toMatch(/LIKE|qt_text/)
  })

  it.each(['lantern', '%', '庭園'])('leaves out what nobody in the chat said, searching for %s', async (text) => {
    const line = 'A lantern at 5%, 昨日は庭園で会いました。'
    say('chat-1', line)
    const staff = say('chat-2', line, { role: 'ASSISTANT', systemSender: 'host' })
    say('chat-3', line, { role: 'ASSISTANT', customAnnouncer: '{"kind":"custom","displayName":"Town Crier"}' })
    say('chat-4', line, { role: 'TOOL' })
    say('chat-5', line, { role: 'SYSTEM' })
    say('chat-6', 'Nothing here.', { role: 'ASSISTANT', opaqueContent: textToBlob(line) })
    // An index from before the staff were left out still holds their line.
    const { lastInsertRowid } = db.prepare('INSERT INTO "chat_messages_fts_map"("messageId") VALUES (?)').run(staff)
    db.prepare('INSERT INTO "chat_messages_fts"(rowid, content) VALUES (?, ?)').run(lastInsertRowid, line)

    expect(await ops.findChatIdsMatching(text, fifty)).toEqual(['chat-1'])
  })

  it('looks at the text itself for single letters and punctuation, a group of chats at a time', async () => {
    say('chat-1', 'I write C++ for a living.')
    say('chat-2', 'I write C for a living.')
    say('chat-50', 'So c++ it is.')

    expect((await ops.findChatIdsMatching('C++', fifty)).sort()).toEqual(['chat-1', 'chat-50'])
    expect((await ops.findChatIdsMatching('v', fifty)).sort()).toEqual(['chat-1', 'chat-2'])

    expect(statements()).toHaveLength(6)
    for (const [, params] of rawQuery.mock.calls) expect(chatsNamedIn(params as unknown[]).length).toBeLessThanOrEqual(20)
  })

  it.each([
    ['Japanese', '庭園', ['chat-1', 'chat-3', 'chat-50']],
    ['Thai', 'สวน', ['chat-2']],
    ['a name and Japanese together', 'tolineと庭園', ['chat-50']],
    ['a wildcard beside Japanese, as it is written', 'は5%の庭', ['chat-4']],
  ])('finds any part of the text for a script without spaces: %s', async (_what, text, expected) => {
    say('chat-1', '昨日は庭園で会いました。')
    say('chat-2', 'เราเดินในสวนหลังบ้าน')
    say('chat-3', '庭園でOttolineと話した。')
    say('chat-4', '割引は5%の庭です。')
    say('chat-5', '割引は5割の庭です。')
    say('chat-50', '昨日Ottolineと庭園で話した。')

    expect((await ops.findChatIdsMatching(text, fifty)).sort()).toEqual(expected)

    expect(statements()).toHaveLength(3)
    for (const [, params] of rawQuery.mock.calls) expect(chatsNamedIn(params as unknown[]).length).toBeLessThanOrEqual(20)
  })

  it('takes more chats than SQLite has variables for', async () => {
    say('chat-40000', 'A lantern.')
    const chatIds = Array.from({ length: 40_000 }, (_, n) => `chat-${n + 1}`)

    expect(await ops.findChatIdsMatching('lantern', chatIds)).toEqual(['chat-40000'])
    expect(rawQuery).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['no chats', 'lantern', []],
    ['no text', '', ['chat-1']],
    ['blank text', '  \t', ['chat-1']],
    ['text over the limit', 'lantern '.repeat(MAX_SEARCH_QUERY_LENGTH), ['chat-1']],
  ])('answers none, without a query, for %s', async (_what, text, chatIds) => {
    say('chat-1', 'A lantern in the window.')

    expect(await ops.findChatIdsMatching(text, chatIds)).toEqual([])
    expect(rawQuery).not.toHaveBeenCalled()
  })

  it('throws when the index cannot be read, and does not read the messages instead', async () => {
    rawQuery.mockRejectedValue(sqliteError('SQLITE_IOERR'))

    await expect(ops.findChatIdsMatching('lantern', ['chat-1'])).rejects.toMatchObject({ code: 'READ_FAILED' })
    expect(rawQuery).toHaveBeenCalledTimes(1)
  })

  it('throws when a later group of chats cannot be read', async () => {
    say('chat-1', 'I write C++ for a living.')
    failTheSecond()

    await expect(ops.findChatIdsMatching('C++', fifty)).rejects.toMatchObject({ code: 'READ_FAILED' })
  })
})

describe('findChatIdsWithMessageText', () => {
  it('finds part of a word, in what was said and in both texts of a staff line', async () => {
    say('chat-1', 'The harbour was empty.')
    say('chat-2', 'Under the ARBOUR.', { role: 'ASSISTANT', systemSender: 'host' })
    say('chat-3', 'Staff line.', { role: 'ASSISTANT', systemSender: 'host', opaqueContent: textToBlob('a neutral arbour line') })
    say('chat-4', 'An arbour note.', { role: 'SYSTEM' })
    say('chat-5', '{"arbour":1}', { role: 'TOOL' })
    say('chat-6', 'The arbour, in a chat that was not asked about.')

    const ids = await ops.findChatIdsWithMessageText('rbou', ['chat-1', 'chat-2', 'chat-3', 'chat-4', 'chat-5'])
    expect(ids.sort()).toEqual(['chat-1', 'chat-2', 'chat-3'])
  })

  it('folds the letters A to Z only, and takes a wildcard as it is written', async () => {
    say('chat-1', 'Éclair for tea')
    say('chat-2', 'a 5% share')

    expect(await ops.findChatIdsWithMessageText('ÉCLAIR', fifty)).toEqual(['chat-1'])
    expect(await ops.findChatIdsWithMessageText('éclair', fifty)).toEqual([])
    expect(await ops.findChatIdsWithMessageText('%', fifty)).toEqual(['chat-2'])
  })

  it('reads fifty chats in more than one statement, none of them over more than twenty', async () => {
    say('chat-1', 'The harbour.')
    say('chat-50', 'The harbour again.')

    expect((await ops.findChatIdsWithMessageText('arbou', fifty)).sort()).toEqual(['chat-1', 'chat-50'])

    expect(statements()).toHaveLength(3)
    for (const [, params] of rawQuery.mock.calls) expect(chatsNamedIn(params as unknown[]).length).toBeLessThanOrEqual(20)
  })

  it('lets waiting work in between two groups', async () => {
    everyRowTakes()
    let readWhenServed = -1
    setImmediate(() => { readWhenServed = rawQuery.mock.calls.length })

    await ops.findChatIdsWithMessageText('arbou', fifty)

    expect(readWhenServed).toBe(1)
  })

  it('throws when the second group cannot be read', async () => {
    say('chat-1', 'The harbour.')
    failTheSecond()

    await expect(ops.findChatIdsWithMessageText('arbou', fifty)).rejects.toMatchObject({ code: 'READ_FAILED' })
  })

  it('answers no chats without a query', async () => {
    expect(await ops.findChatIdsWithMessageText('arbou', [])).toEqual([])
    expect(rawQuery).not.toHaveBeenCalled()
  })
})
