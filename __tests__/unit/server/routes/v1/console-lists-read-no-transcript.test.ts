/**
 * What the lists of the Brahma Console's, the help chat's and Calliope's
 * conversations read (S13.P5, L256).
 *
 * Each shows a number of messages beside each conversation, and the two
 * consoles a number of attached files. The routes run here over the real chats
 * repository on an in-memory SQLite database. The tests look at the statements
 * and the rows they give; they never assert a time.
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
  ...jest.requireActual('@/lib/api/middleware/actions'),
  exists: (entity: unknown) => entity !== null && entity !== undefined,
  createContextHandler: (handler: (...args: unknown[]) => Promise<Response>) =>
    async (req: Request, ctx: unknown) => handler(req, ctx),
  createContextParamsHandler: (handler: (...args: unknown[]) => Promise<Response>) =>
    async (req: Request, ctx: unknown, id: string) => handler(req, ctx, { id }),
}));
jest.mock('@/lib/markdown/render-plain-markdown.ts', () => ({}));
jest.mock('@/lib/library/render-markdown-document.ts', () => ({}));
jest.mock('@/lib/services/markdown-render-html', () => ({}));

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

import { GET as brahmaList } from '@/server/routes/v1/brahma-console/route';
import { GET as brahmaItem } from '@/server/routes/v1/brahma-console/[id]/route';
import { GET as helpList } from '@/server/routes/v1/help-chats/route';
import { GET as helpItem } from '@/server/routes/v1/help-chats/[id]/route';
import { GET as calliopeList } from '@/server/routes/v1/calliope/route';
import { GET as calliopeItem } from '@/server/routes/v1/calliope/[id]/route';
import { GET as salonList } from '@/server/routes/v1/chats/route';
import { handleListChats } from '@/server/routes/v1/projects/[id]/actions/chats';
import { GET as characterItem } from '@/server/routes/v1/characters/[id]/route';
import { fakeRepositories } from '@/__tests__/helpers/fake-repositories';
import { ensureCollection } from '@/lib/database/manager';
import { ChatsRepository } from '@/lib/database/repositories/chats.repository';
import { ChatMessageRowSchema } from '@/lib/schemas/chat-message-row.types';
import { ChatMetadataBaseSchema } from '@/lib/schemas/types';
import { sqliteError } from '@/__tests__/helpers/sqlite-fault';

// The jest moduleNameMapper mocks bare `better-sqlite3`; the real binding by absolute path.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const uuid = (kind: number, n: number) => `0000000${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const chatId = (n: number) => uuid(1, n);
const salonId = (n: number) => uuid(2, n);
const fileId = (n: number) => uuid(4, n);
const at = (second: number) => new Date(Date.UTC(2026, 0, 1) + second * 1000).toISOString();
const DRAFT = 'seaside-draft';
const PROJECT = uuid(5, 1);
const CHARACTER = uuid(6, 1);

type Handler = (req: Request, ctx: unknown, id?: string) => Promise<Response>;
interface Row { id: string; title: string; messageCount: number; attachmentCount?: number }

const LISTS = [
  { kind: 'brahma', list: brahmaList as unknown as Handler, item: brahmaItem as unknown as Handler, query: '', showsAttachments: true },
  { kind: 'help', list: helpList as unknown as Handler, item: helpItem as unknown as Handler, query: '', showsAttachments: false },
  { kind: 'calliope', list: calliopeList as unknown as Handler, item: calliopeItem as unknown as Handler, query: `?draftId=${DRAFT}`, showsAttachments: true },
] as const;

/** Every statement prepared, and every row given back, since the last `watch()`. */
let statements: string[] = [];
let rowsRead: Array<Record<string, unknown>> = [];
const onMessages = () => statements.filter((sql) => sql.includes('chat_messages'));

/** @param broken a table every statement on which fails, as on a drive that has gone bad */
function watch(broken?: string) {
  statements = [];
  rowsRead = [];
  const prepare = mockDb.prepare.bind(mockDb);
  jest.spyOn(mockDb, 'prepare').mockImplementation(((sql: string) => {
    statements.push(sql);
    if (broken && new RegExp(`"${broken}"`).test(sql)) throw sqliteError('SQLITE_IOERR');
    const statement = prepare(sql);
    const all = statement.all.bind(statement);
    statement.all = ((...params: unknown[]) => {
      const rows = all(...params) as Array<Record<string, unknown>>;
      rowsRead.push(...rows);
      return rows;
    }) as never;
    return statement;
  }) as never);
}

function insert(table: string, row: Record<string, unknown>) {
  const names = Object.keys(row);
  mockDb
    .prepare(`INSERT INTO "${table}" (${names.map((n) => `"${n}"`).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`)
    .run(...Object.values(row));
}

function addChat(id: string, chatType: string, n: number, row: Record<string, unknown> = {}) {
  insert('chats', {
    id, chatType, title: `Conversation ${n}`, participants: '[]', tags: '[]', messageCount: 0,
    themeDraftId: chatType === 'calliope' ? DRAFT : null, createdAt: at(n), updatedAt: at(n), ...row,
  });
}

let lines = 0;
function addLine(chat: string, attachments: string[] | string = [], row: Record<string, unknown> = {}) {
  lines += 1;
  insert('chat_messages', {
    id: uuid(3, lines), chatId: chat, type: 'message', role: 'USER', content: `Line ${lines}`,
    attachments: typeof attachments === 'string' ? attachments : JSON.stringify(attachments), createdAt: at(lines), ...row,
  });
}

/** Ten conversations: number n has n lines, a system event, and files in the first lines, one of them sent twice. */
function addTen(chatType: string) {
  for (let n = 1; n <= 10; n++) {
    addChat(chatId(n), chatType, n);
    for (let line = 1; line <= n; line++) {
      addLine(chatId(n), line <= 2 ? [fileId(n * 10), fileId(n * 10 + line)] : []);
    }
    addLine(chatId(n), [], { type: 'system', systemEventType: 'TITLE_GENERATION', description: 'Named the conversation', role: null, content: null });
  }
}
const messagesOf = (n: number) => n + 1;
const filesOf = (n: number) => (n === 1 ? 2 : 3);

function context() {
  const chats = new ChatsRepository();
  const getMessages = jest.spyOn(chats, 'getMessages');
  return { ctx: { user: { id: 'user-1' }, repos: { chats } }, getMessages };
}

const request = (query = '') => new Request(`http://localhost:3000/api/v1/conversations${query}`);

async function listed(res: Response): Promise<Row[]> {
  expect(res.status).toBe(200);
  return ((await res.json()) as { chats: Row[] }).chats;
}

beforeEach(async () => {
  mockDb = new Database(':memory:');
  mockSchemas.clear();
  lines = 0;
  await ensureCollection('chats', ChatMetadataBaseSchema);
  await ensureCollection('chat_messages', ChatMessageRowSchema);
  // Raw columns, which the schema does not name.
  mockDb.exec(`ALTER TABLE "chats" ADD COLUMN "openingState" TEXT NOT NULL DEFAULT 'done'`);
});

afterEach(() => {
  jest.restoreAllMocks();
  mockDb.close();
});

describe.each(LISTS)('the $kind conversations', ({ kind, list, item, query, showsAttachments }) => {
  it('are listed with their counts, and no transcript is read', async () => {
    addTen(kind);
    const { ctx, getMessages } = context();
    watch();

    const rows = await listed(await list(request(query), ctx));

    // Newest first.
    expect(rows.map((r) => r.id)).toEqual(Array.from({ length: 10 }, (_, i) => chatId(10 - i)));
    expect(rows.map((r) => r.messageCount)).toEqual(Array.from({ length: 10 }, (_, i) => messagesOf(10 - i)));
    if (showsAttachments) {
      expect(rows.map((r) => r.attachmentCount)).toEqual(Array.from({ length: 10 }, (_, i) => filesOf(10 - i)));
    }
    expect(getMessages).not.toHaveBeenCalled();
    expect(rowsRead.filter((row) => 'content' in row)).toEqual([]);
    // One for the messages and one for the files, however many conversations.
    expect(onMessages().length).toBeLessThanOrEqual(2);
  });

  it('are found without reading a Salon chat', async () => {
    addTen(kind);
    for (let n = 1; n <= 5; n++) {
      addChat(salonId(n), 'salon', n);
      addLine(salonId(n), [fileId(900 + n)]);
    }
    const { ctx } = context();
    watch();

    expect(await listed(await list(request(query), ctx))).toHaveLength(10);

    expect(rowsRead.filter((row) => row.chatType === 'salon')).toEqual([]);
    expect(rowsRead.filter((row) => String(row.chatId).startsWith(salonId(0).slice(0, 8)))).toEqual([]);
  });

  it('are not shown as empty when their messages cannot be counted', async () => {
    addTen(kind);
    const { ctx } = context();
    watch('chat_messages');

    await expect(list(request(query), ctx)).rejects.toThrow();
  });

  it('are opened with a count, and the transcript is not read for it', async () => {
    addTen(kind);
    const { ctx, getMessages } = context();
    watch();

    const res = await item(request(), ctx, chatId(7));

    expect(res.status).toBe(200);
    expect(((await res.json()) as { chat: Row }).chat).toMatchObject({ id: chatId(7), messageCount: messagesOf(7) });
    expect(getMessages).not.toHaveBeenCalled();
    expect(rowsRead.filter((row) => 'content' in row)).toEqual([]);
  });

  it('are not opened with a count of 0 when their messages cannot be counted', async () => {
    addTen(kind);
    const { ctx } = context();
    watch('chat_messages');

    await expect(item(request(), ctx, chatId(7))).rejects.toThrow();
  });

  it('are none, or have no messages, without a fuss', async () => {
    const { ctx } = context();
    watch();
    expect(await listed(await list(request(query), ctx))).toEqual([]);
    expect(onMessages()).toEqual([]);

    addChat(chatId(1), kind, 1);
    const [only] = await listed(await list(request(query), ctx));
    expect(only.messageCount).toBe(0);
    if (showsAttachments) expect(only.attachmentCount).toBe(0);
  });

  it('are still listed when a message holds a list of files that is damaged', async () => {
    addChat(chatId(1), kind, 1);
    addLine(chatId(1), [fileId(1)]);
    for (const damaged of ['["cut off', '{"a":"b"}', 'null', '']) addLine(chatId(1), damaged);
    const { ctx } = context();

    const [only] = await listed(await list(request(query), ctx));

    if (showsAttachments) expect(only.attachmentCount).toBe(1);
  });
});

describe.each(LISTS)('the $kind conversations, found among the chats', ({ kind, list, query }) => {
  it('are not shown as none when they cannot be read', async () => {
    addTen(kind);
    const { ctx } = context();
    watch('chats');

    await expect(list(request(query), ctx)).rejects.toThrow();
  });

  it('are listed without one that does not validate', async () => {
    addTen(kind);
    addChat('not-a-uuid', kind, 99);
    const { ctx } = context();

    expect(await listed(await list(request(query), ctx))).toHaveLength(10);
  });
});

// The other lists of conversations. Each of these handlers answers a failure with a 500 of its own.
describe.each([
  { list: 'of the Salon', ask: (ctx: object) => (salonList as unknown as Handler)(request(), ctx) },
  { list: 'of a project', ask: (ctx: object) => handleListChats(request(), PROJECT, ctx as never) },
  { list: 'of a character', ask: (ctx: object) => (characterItem as unknown as Handler)(request('?action=chats'), ctx, CHARACTER) },
])('the conversations $list', ({ ask }) => {
  it('are not shown as none when they cannot be read', async () => {
    const { container } = fakeRepositories({
      projects: { findById: async (id: string) => ({ id }) as never },
      characters: { findById: async (id: string) => ({ id }) as never, findByIdRaw: async (id: string) => ({ id }) as never },
      tags: { findAll: async () => [], findByIds: async () => [] },
      conversationChunks: { countByChatIds: async () => new Map() },
    });
    const ctx = { user: { id: 'user-1' }, repos: Object.create(container, { chats: { value: new ChatsRepository() } }) };
    expect(await listed(await ask(ctx))).toEqual([]);

    watch('chats');
    expect((await ask(ctx)).status).toBe(500);
  });
});
