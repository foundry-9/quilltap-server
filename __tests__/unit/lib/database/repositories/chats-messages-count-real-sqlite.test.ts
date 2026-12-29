/**
 * A chat's stored counters follow its lines, and only what was read (refactor
 * 5.1, S13.P3).
 *
 * Posting a line used to read the whole transcript back to count it, and a
 * transcript that could not be read stored a count of zero. The real chats
 * repository runs here on an in-memory SQLite database. The tests look at the
 * statements it prepares, never at a time, and a failure is the driver's own
 * error from a statement, as a damaged page of the table gives it.
 */

import path from 'path';
import type { Database as DatabaseType } from 'better-sqlite3';
import type { z } from 'zod';

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  logger.child = jest.fn(() => logger);
  return { logger };
});

let mockDb: DatabaseType;
const mockSchemas = new Map<string, z.ZodType>();

jest.mock('@/lib/database/manager', () => {
  const { generateDDL, classifySchemaColumns } = jest.requireActual('@/lib/database/schema-translator');
  const { SQLiteCollection } = jest.requireActual('@/lib/database/backends/sqlite/backend');
  const collection = (name: string) => {
    const { jsonColumns, arrayColumns, booleanColumns } = classifySchemaColumns(name, mockSchemas.get(name));
    return new SQLiteCollection(mockDb, name, jsonColumns, arrayColumns, booleanColumns, [], []);
  };
  return {
    ensureCollection: jest.fn(async (name: string, schema: z.ZodType) => {
      if (mockSchemas.has(name)) return;
      mockSchemas.set(name, schema);
      for (const sql of generateDDL(name, schema)) mockDb.exec(sql);
    }),
    rawQuery: jest.fn(async (sql: string, params: unknown[] = []) => mockDb.prepare(sql).all(...params)),
    getCollection: jest.fn(async (name: string) => collection(name)),
    getDatabaseAsync: jest.fn(async () => ({ getCollection: collection })),
  };
});

jest.mock('@/lib/database/backends/sqlite/client', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/client'),
  getRawDatabase: () => mockDb,
}));

jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }));

import { countsAsVisibleMessage, VISIBLE_MESSAGE_FILTER } from '@/lib/chat/chat-activity';
import { translateFilter } from '@/lib/database/backends/sqlite/query-translator';
import { ensureCollection } from '@/lib/database/manager';
import { ChatsRepository } from '@/lib/database/repositories/chats.repository';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { logger } from '@/lib/logger';
import { publishRealtime } from '@/lib/realtime/bus';
import { ChatMessageRowSchema } from '@/lib/schemas/chat-message-row.types';
import { RoleEnum } from '@/lib/schemas/common.types';
import { ChatEventSchema, type ChatEvent } from '@/lib/schemas/types';
import { sqliteError } from '../../../../helpers/sqlite-fault';

// The jest moduleNameMapper mocks bare `better-sqlite3`; the real binding by absolute path.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const lineId = (n: number) => `00000001-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString();

let chats: ChatsRepository;
let chatId: string;
/** Every statement prepared since the last `watch()`. */
let statements: string[] = [];

/**
 * Record what is prepared. With `failing`, a matching SELECT on the messages
 * fails once the line has been written or deleted, and everything else works.
 */
function watch(failing?: RegExp) {
  statements = [];
  let written = false;
  const prepare = mockDb.prepare.bind(mockDb);
  jest.spyOn(mockDb, 'prepare').mockImplementation(((sql: string) => {
    statements.push(sql);
    if (/^\s*(INSERT INTO|DELETE FROM) "chat_messages"/.test(sql)) written = true;
    if (failing && written && /^\s*SELECT[\s\S]*"?chat_messages"?/.test(sql) && failing.test(sql)) {
      throw sqliteError('SQLITE_CORRUPT');
    }
    return prepare(sql);
  }) as never);
}

const ANY_READ = /./;
const readsOfLines = () => statements.filter((sql) => /^\s*SELECT[\s\S]*chat_messages/.test(sql));

const line = (n: number, row: Record<string, unknown> = {}) =>
  ({ type: 'message', id: lineId(n), role: n % 2 ? 'USER' : 'ASSISTANT', content: `Line ${n}`, attachments: [], createdAt: at(n), ...row }) as unknown as ChatEvent;

/** The counters as the row holds them. */
const stored = () =>
  mockDb.prepare('SELECT messageCount, lastMessageAt, transcriptVersion FROM chats WHERE id = ?').get(chatId) as
    { messageCount: number; lastMessageAt: string | null; transcriptVersion: number };
const lines = () => (mockDb.prepare('SELECT COUNT(*) AS n FROM chat_messages').get() as { n: number }).n;

beforeEach(async () => {
  jest.clearAllMocks();
  mockSchemas.clear();
  mockDb = new Database(':memory:');
  chats = new ChatsRepository();
  // The migrations make this one; no repository does.
  await ensureCollection('chat_messages', ChatMessageRowSchema);
  const chat = await chats.create({ title: 'The regatta', tags: [], participants: [], contextSummary: null } as never);
  chatId = chat.id;
  // Not in the schema, so that no update can rewind it.
  mockDb.exec('ALTER TABLE chats ADD COLUMN transcriptVersion INTEGER DEFAULT 0');
});

afterEach(() => {
  jest.restoreAllMocks();
  mockDb.close();
});

/** Lines 1 to `count`, written past the repository, and the counters that go with them. */
async function seed(count: number) {
  await chats.getMessages(chatId); // makes the table
  const insert = mockDb.prepare(
    `INSERT INTO chat_messages (id, chatId, type, role, content, attachments, createdAt) VALUES (?, ?, 'message', ?, ?, '[]', ?)`,
  );
  for (let n = 1; n <= count; n++) insert.run(lineId(n), chatId, n % 2 ? 'USER' : 'ASSISTANT', `Line ${n}`, at(n));
  mockDb.prepare('UPDATE chats SET messageCount = ?, lastMessageAt = ? WHERE id = ?').run(count, at(count), chatId);
}

describe('posting a line', () => {
  it('reads no line of a chat of 200 to count them', async () => {
    await seed(200);
    watch();

    await chats.addMessage(chatId, line(201));

    expect(stored().messageCount).toBe(201);
    expect(readsOfLines()).toHaveLength(1);
    expect(readsOfLines().filter((sql) => /\*(?!\))|content/.test(sql))).toEqual([]);
  });

  it('counts the first line, and the bubbles only', async () => {
    await chats.addMessage(chatId, line(1));
    await chats.addMessage(chatId, line(2, { systemSender: 'host' }));
    await chats.addMessage(chatId, line(3, { role: 'TOOL' }));
    await chats.addMessage(chatId, line(4, { role: 'SYSTEM' }));

    expect(stored().messageCount).toBe(2);
  });

  it('counts a line that does not validate: it is still a line of the chat', async () => {
    await seed(3);
    mockDb.prepare(`UPDATE chat_messages SET attachments = '"none"', createdAt = 'last Tuesday' WHERE id = ?`).run(lineId(2));

    await chats.addMessage(chatId, line(4));

    expect(stored().messageCount).toBe(4);
  });

  it.each([
    ['as every caller does', <T,>(work: () => Promise<T>) => work()],
    ['inside an import, where failures are strict', withStrictRepositoryFailures],
  ])('saves the line and leaves the count alone when the lines cannot be counted, %s', async (_how, scope) => {
    await seed(5);
    const before = stored();
    watch(ANY_READ);

    await expect(scope(() => chats.addMessage(chatId, line(6)))).resolves.toMatchObject({ id: lineId(6) });

    jest.restoreAllMocks();
    expect(lines()).toBe(6);
    expect(stored().messageCount).toBe(before.messageCount);
    // What does not come from the failed read still moves: the line was said now.
    expect(stored().lastMessageAt).not.toBe(before.lastMessageAt);
    expect(stored().transcriptVersion).toBe(before.transcriptVersion + 1);
    expect(publishRealtime).toHaveBeenCalledWith('chats', chatId);
    expect(logger.error).toHaveBeenCalledWith('Failed to count the visible messages of a chat', expect.objectContaining({ chatId }));

    // The next line that can be counted puts the count right.
    await chats.addMessage(chatId, line(7));
    expect(stored().messageCount).toBe(7);
  });
});

describe('deleting lines', () => {
  it('counts what is left and walks the last activity back, with one line read', async () => {
    await seed(6);
    watch();

    expect(await chats.deleteMessagesByIds(chatId, [lineId(5), lineId(6)])).toBe(2);

    expect(stored()).toMatchObject({ messageCount: 4, lastMessageAt: at(4) });
    const whole = readsOfLines().filter((sql) => /SELECT \*/.test(sql));
    expect(whole).toHaveLength(1);
    expect(whole[0]).toMatch(/LIMIT/);
  });

  it('leaves a chat with no lines at zero, with no last activity', async () => {
    await seed(1);

    await chats.deleteMessagesByIds(chatId, [lineId(1)]);

    expect(stored()).toMatchObject({ messageCount: 0, lastMessageAt: null });
  });

  it('leaves both counters alone when the lines cannot be read', async () => {
    await seed(6);
    const before = stored();
    watch(ANY_READ);

    expect(await chats.deleteMessagesByIds(chatId, [lineId(6)])).toBe(1);

    jest.restoreAllMocks();
    expect(lines()).toBe(5);
    expect(stored()).toEqual({ ...before, transcriptVersion: before.transcriptVersion + 1 });
    expect(publishRealtime).toHaveBeenCalledWith('chats', chatId);
  });

  it.each([
    ['the last activity', /ORDER BY[\s\S]*DESC/, { messageCount: 5, lastMessageAt: at(6) }],
    ['the count', /COUNT\(/, { messageCount: 6, lastMessageAt: at(5) }],
  ])('leaves only %s alone when only that cannot be read', async (_what, sql, after) => {
    await seed(6);
    watch(sql);

    await chats.deleteMessagesByIds(chatId, [lineId(6)]);

    expect(stored()).toMatchObject(after);
  });
});

/** What the driver answers for one statement; every other one works. */
function refuse(sql: RegExp) {
  const prepare = mockDb.prepare.bind(mockDb);
  jest.spyOn(mockDb, 'prepare').mockImplementation(((text: string) => {
    if (sql.test(text)) throw sqliteError('SQLITE_FULL');
    return prepare(text);
  }) as never);
}

const SCOPES: Array<[string, <T>(work: () => Promise<T>) => Promise<T>]> = [
  ['as every caller does', (work) => work()],
  ['inside an import, where failures are strict', withStrictRepositoryFailures],
];

describe('a write of lines that fails (refactor 5.1, S1.P12)', () => {
  it('is an error for an edit, and changes nothing', async () => {
    await seed(2);
    const before = stored();
    refuse(/^\s*UPDATE "chat_messages"/);

    await expect(chats.updateMessage(chatId, lineId(1), { content: 'Anew' })).rejects.toMatchObject({ code: 'SQLITE_FULL' });

    expect(stored()).toEqual(before);
    expect(publishRealtime).not.toHaveBeenCalledWith('chats', chatId);
  });

  it('is an error for a delete, and changes nothing', async () => {
    await seed(2);
    const before = stored();
    refuse(/^\s*DELETE FROM "chat_messages"/);

    await expect(chats.deleteMessagesByIds(chatId, [lineId(1)])).rejects.toMatchObject({ code: 'SQLITE_FULL' });

    expect(lines()).toBe(2);
    expect(stored()).toEqual(before);
    expect(publishRealtime).not.toHaveBeenCalledWith('chats', chatId);
  });

  it('answers null and 0 for a line that is not there', async () => {
    await seed(1);

    await expect(chats.updateMessage(chatId, lineId(9), { content: 'Anew' })).resolves.toBeNull();
    await expect(chats.deleteMessagesByIds(chatId, [lineId(9)])).resolves.toBe(0);
  });

  it.each(SCOPES)('is not said of a delete that stands when the counters after it cannot be stored, %s', async (_how, scope) => {
    await seed(3);
    const before = stored();
    refuse(/^\s*UPDATE "chats" SET(?![\s\S]*transcriptVersion)/);

    await expect(scope(() => chats.deleteMessagesByIds(chatId, [lineId(3)]))).resolves.toBe(1);

    expect(lines()).toBe(2);
    expect(stored()).toEqual({ ...before, transcriptVersion: before.transcriptVersion + 1 });
    expect(publishRealtime).toHaveBeenCalledWith('chats', chatId);
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('counters'), expect.objectContaining({ chatId }));
  });

  it.each(SCOPES)('is not said of an edit that stands when the change after it cannot be announced, %s', async (_how, scope) => {
    await seed(1);
    refuse(/^\s*UPDATE "chats"/);

    await expect(scope(() => chats.updateMessage(chatId, lineId(1), { content: 'Anew' }))).resolves.toMatchObject({ content: 'Anew' });
  });
});

describe('VISIBLE_MESSAGE_FILTER', () => {
  // `context-summary` is a retired type that old rows still have.
  const types = [...ChatEventSchema.options.map((option) => option.shape.type.value), 'context-summary'];
  const cases = types.flatMap((type) => [...RoleEnum.options, null].map((role) => ({ type, role })));

  it.each(cases)('agrees with countsAsVisibleMessage on $type / $role', async ({ type, role }) => {
    await seed(0);
    mockDb.prepare('INSERT INTO chat_messages (id, chatId, type, role, createdAt) VALUES (?, ?, ?, ?, ?)')
      .run(lineId(1), chatId, type, role, at(1));
    const { sql, params } = translateFilter(VISIBLE_MESSAGE_FILTER, new Set(), new Set());

    const { n } = mockDb.prepare(`SELECT COUNT(*) AS n FROM chat_messages WHERE ${sql}`).get(...params) as { n: number };

    expect(n === 1).toBe(countsAsVisibleMessage({ type, role } as unknown as ChatEvent));
  });
});
