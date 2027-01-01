/**
 * The listing behind the LLM Inspector, a page at a time (S13.P12):
 * `GET /api/v1/llm-logs?chatId=…&includeMessages=true`.
 *
 * It runs here over the real repositories on an in-memory SQLite database. The
 * tests look at the answers and the rows read; they never assert a time.
 */

import path from 'path';
import type { Database as DatabaseType } from 'better-sqlite3';
import type { z } from 'zod';

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  logger.child = jest.fn(() => logger);
  return { logger };
});

jest.mock('@/lib/api/middleware', () => ({
  createContextHandler: (handler: (...args: unknown[]) => Promise<Response>) =>
    async (req: Request, ctx: unknown) => handler(req, ctx),
}));

let mockDb: DatabaseType;
const mockSchemas = new Map<string, z.ZodType>();

jest.mock('@/lib/database/manager', () => {
  const { generateDDL, classifySchemaColumns } = jest.requireActual('@/lib/database/schema-translator');
  const { SQLiteCollection } = jest.requireActual('@/lib/database/backends/sqlite/backend');
  return {
    ensureCollection: jest.fn(async (name: string, schema: z.ZodType) => {
      if (mockSchemas.has(name)) return;
      mockSchemas.set(name, schema);
      for (const sql of generateDDL(name, schema)) mockDb.exec(sql);
    }),
    rawQuery: jest.fn(async (sql: string, params: unknown[] = []) => mockDb.prepare(sql).all(...params)),
    getDatabaseAsync: jest.fn(async () => ({
      getCollection: (name: string) => {
        const { jsonColumns, arrayColumns, booleanColumns } = classifySchemaColumns(name, mockSchemas.get(name));
        return new SQLiteCollection(mockDb, name, jsonColumns, arrayColumns, booleanColumns, [], []);
      },
    })),
  };
});

jest.mock('@/lib/database/backends/sqlite/client', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/client'),
  getRawDatabase: () => mockDb,
}));

jest.mock('@/lib/database/backends/sqlite/llm-logs-guard', () => ({
  requireLLMLogsDb: () => mockDb,
}));

import { GET } from '@/server/routes/v1/llm-logs/route';
import { ensureCollection } from '@/lib/database/manager';
import { ChatsRepository } from '@/lib/database/repositories/chats.repository';
import { LLMLogsRepository } from '@/lib/database/repositories/llm-logs.repository';
import { ChatMessageRowSchema } from '@/lib/schemas/chat-message-row.types';
import { ChatMetadataBaseSchema } from '@/lib/schemas/types';
import { sqliteError } from '@/__tests__/helpers/sqlite-fault';

// The jest moduleNameMapper mocks bare `better-sqlite3`; the real binding by absolute path.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const uuid = (kind: number, n: number) => `0000000${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const CHAT = uuid(1, 1);
const OTHER_CHAT = uuid(1, 2);
const messageId = (n: number) => uuid(3, n);
const logId = (n: number) => uuid(5, n);
const at = (second: number) => new Date(Date.UTC(2026, 0, 1) + second * 1000).toISOString();

interface Listed { logs: Array<{ id: string }>; count: number; total: number; limit: number; offset: number }

let chats: ChatsRepository;
let llmLogs: LLMLogsRepository;

function insert(table: string, row: Record<string, unknown>) {
  const names = Object.keys(row);
  mockDb
    .prepare(`INSERT INTO "${table}" (${names.map((n) => `"${n}"`).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`)
    .run(...Object.values(row));
}

function addChat(id: string) {
  insert('chats', {
    id, chatType: 'salon', title: 'Tea at Four', participants: '[]', tags: '[]', messageCount: 0, createdAt: at(0), updatedAt: at(0),
  });
}

/** A log of its own second, tied as `row` says. */
function addLog(n: number, row: { chatId?: string; messageId?: string }) {
  insert('llm_logs', {
    id: logId(n), type: 'CHAT_MESSAGE', provider: 'STAND_IN', modelName: 'stand-in-chat',
    chatId: row.chatId ?? null, messageId: row.messageId ?? null,
    request: JSON.stringify({ messageCount: 1, messages: [], temperature: null, maxTokens: null, toolCount: 0 }),
    response: JSON.stringify({ content: 'It is not.', contentLength: 10 }),
    createdAt: at(n), updatedAt: at(n),
  });
}

/** Logs 1 to `count` of the chat, every fourth tied to it only by one of its messages. */
function addLogs(count: number) {
  mockDb.transaction(() => {
    for (let n = 1; n <= count; n++) addLog(n, n % 4 === 0 ? { messageId: messageId(1 + (n % 3)) } : { chatId: CHAT });
  })();
}

async function list(query: string): Promise<Response> {
  const handler = GET as unknown as (req: Request, ctx: unknown) => Promise<Response>;
  return handler(new Request(`http://localhost:3000/api/v1/llm-logs?chatId=${CHAT}&${query}`), { repos: { chats, llmLogs } });
}

async function listed(query: string): Promise<Listed> {
  const res = await list(query);
  expect(res.status).toBe(200);
  return (await res.json()) as Listed;
}

/** From here on, every statement that `broken` matches fails as on a drive that has gone bad. */
function breakStatements(broken: RegExp) {
  const prepare = mockDb.prepare.bind(mockDb);
  jest.spyOn(mockDb, 'prepare').mockImplementation(((sql: string) => {
    if (broken.test(sql)) throw sqliteError('SQLITE_IOERR');
    return prepare(sql);
  }) as never);
}

beforeEach(async () => {
  mockDb = new Database(':memory:');
  mockSchemas.clear();
  await ensureCollection('chats', ChatMetadataBaseSchema);
  await ensureCollection('chat_messages', ChatMessageRowSchema);
  // A raw column, which the schema does not name.
  mockDb.exec(`ALTER TABLE "chats" ADD COLUMN "openingState" TEXT NOT NULL DEFAULT 'done'`);
  chats = new ChatsRepository();
  llmLogs = new LLMLogsRepository();
  // Makes the table.
  await llmLogs.countOrThrow();
  addChat(CHAT);
  addChat(OTHER_CHAT);
  for (let n = 1; n <= 3; n++) {
    insert('chat_messages', {
      id: messageId(n), chatId: CHAT, type: 'message', role: 'USER', content: `Line ${n}`, attachments: '[]', createdAt: at(n),
    });
  }
  // A log of another chat, newer than all the others.
  addLog(9_000, { chatId: OTHER_CHAT });
});

afterEach(() => {
  jest.restoreAllMocks();
  mockDb.close();
});

describe('chats.findMessageIds', () => {
  it('gives the id of every row of the chat, in the order of the transcript', async () => {
    insert('chat_messages', { id: messageId(4), chatId: CHAT, type: 'system', systemEventType: 'TITLE_GENERATION', createdAt: at(0) });
    insert('chat_messages', { id: messageId(5), chatId: CHAT, type: 'message', role: 'NOBODY', content: 'Damaged', createdAt: at(9) });
    insert('chat_messages', { id: messageId(6), chatId: OTHER_CHAT, type: 'message', role: 'USER', content: 'Elsewhere', createdAt: at(1) });

    expect(await chats.findMessageIds(CHAT)).toEqual([4, 1, 2, 3, 5].map(messageId));
    expect(await chats.findMessageIds(logId(1))).toEqual([]);
  });
});

describe('GET /api/v1/llm-logs?chatId=…&includeMessages=true', () => {
  it('counts every log of the chat, and gives each on one page', async () => {
    addLogs(1_200);

    const pages = [await listed('includeMessages=true'), await listed('includeMessages=true&limit=500&offset=500'), await listed('includeMessages=true&limit=500&offset=1000')];

    expect(pages.map(({ total, count, limit, offset }) => ({ total, count, limit, offset }))).toEqual([
      { total: 1_200, count: 500, limit: 500, offset: 0 },
      { total: 1_200, count: 500, limit: 500, offset: 500 },
      { total: 1_200, count: 200, limit: 500, offset: 1_000 },
    ]);
    // Newest first, none twice and none left out.
    expect(pages.flatMap((page) => page.logs.map((log) => log.id))).toEqual(Array.from({ length: 1_200 }, (_, i) => logId(1_200 - i)));
  });

  it('answers an offset past the end with no rows and the same total', async () => {
    addLogs(501);

    expect(await listed('includeMessages=true&offset=500')).toMatchObject({ total: 501, count: 1, offset: 500 });
    expect(await listed('includeMessages=true&offset=1000')).toEqual({ logs: [], count: 0, total: 501, limit: 500, offset: 1_000 });
  });

  it('answers a chat with no logs, and one with no messages', async () => {
    expect(await listed('includeMessages=true')).toEqual({ logs: [], count: 0, total: 0, limit: 500, offset: 0 });

    addLog(1, { chatId: CHAT });
    mockDb.exec('DELETE FROM "chat_messages"');
    expect(await listed('includeMessages=true')).toMatchObject({ total: 1, count: 1 });
  });

  it('reads the ids of the messages and none of their text', async () => {
    addLogs(4);
    const getMessages = jest.spyOn(chats, 'getMessages');
    const onMessages: string[] = [];
    const prepare = mockDb.prepare.bind(mockDb);
    jest.spyOn(mockDb, 'prepare').mockImplementation(((sql: string) => {
      if (sql.includes('"chat_messages"')) onMessages.push(sql);
      return prepare(sql);
    }) as never);

    expect((await listed('includeMessages=true')).total).toBe(4);

    expect(getMessages).not.toHaveBeenCalled();
    expect(onMessages).toHaveLength(1);
    expect(onMessages[0]).not.toMatch(/\*|content/i);
  });

  it.each([
    { what: 'the ids of the messages', broken: /"chat_messages"/ },
    { what: 'the page', broken: /^SELECT \* FROM "llm_logs"/ },
    { what: 'the total', broken: /COUNT\(\*\).*"llm_logs"/i },
  ])('is a failure, and not a shorter list, when $what cannot be read', async ({ broken }) => {
    addLogs(8);
    breakStatements(broken);

    const res = await list('includeMessages=true');

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Failed to list LLM logs' });
  });
});
