/**
 * How many chats a character is in, counted and not loaded (S13.P1).
 *
 * The character list, a character's page and its stats, an imported character
 * and the help Guide's chat count each show a number. They run here over the
 * real repositories on an in-memory SQLite database. The tests count the
 * statements on `chats` and look at what they select; they never assert a time.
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
  createContextHandler: (handler: (req: unknown, ctx: unknown) => unknown) => handler,
  enrichWithDefaultImage: jest.fn(async () => null),
  exists: (entity: unknown) => entity != null,
  resolveEditorTags: jest.fn(async () => []),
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
    registerBlobColumns: jest.fn(),
    rawQuery: jest.fn(async (sql: string, params: unknown[] = []) => mockDb.prepare(sql).all(...params)),
    getDatabaseAsync: jest.fn(async () => ({
      getCollection: (name: string) => {
        const { jsonColumns, arrayColumns, booleanColumns } = classifySchemaColumns(name, mockSchemas.get(name));
        return new SQLiteCollection(mockDb, name, jsonColumns, arrayColumns, booleanColumns, [], []);
      },
    })),
  };
});

import { handleGet } from '@/server/routes/v1/characters/handlers/get';
import { handleGet as handleGetOne } from '@/server/routes/v1/characters/[id]/handlers/get';
import { handlePost } from '@/server/routes/v1/characters/handlers/post';
import { GET as helpDocsGET } from '@/server/routes/v1/help-docs/route';
import { ensureCollection } from '@/lib/database/manager';
import { ChatsRepository } from '@/lib/database/repositories/chats.repository';
import { ChatMetadataBaseSchema } from '@/lib/schemas/types';
import type { RequestContext } from '@/lib/api/middleware';

// The jest moduleNameMapper mocks bare `better-sqlite3`; the real binding by absolute path.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const uuid = (kind: number, n: number) => `0000000${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const characterId = (n: number) => uuid(1, n);
const AT = '2026-01-01T00:00:00.000Z';

/** Every statement prepared since the last `watch()`. */
let statements: string[] = [];
const onChats = () => statements.filter((sql) => /"?\bchats\b"?/.test(sql));

function watch() {
  statements = [];
  const prepare = mockDb.prepare.bind(mockDb);
  jest.spyOn(mockDb, 'prepare').mockImplementation(((sql: string) => {
    statements.push(sql);
    return prepare(sql);
  }) as never);
}

const seat = (n: number, holder: number, status = 'active') => ({
  id: uuid(4, n), type: 'CHARACTER', characterId: characterId(holder), status, createdAt: AT, updatedAt: AT,
});

function addChat(n: number, participants: unknown, row: Record<string, unknown> = {}) {
  const full: Record<string, unknown> = {
    id: uuid(3, n), title: `Chat ${n}`, chatType: 'salon', tags: '[]', messageCount: 0, createdAt: AT, updatedAt: AT,
    participants: typeof participants === 'string' ? participants : JSON.stringify(participants),
    ...row,
  };
  const names = Object.keys(full);
  mockDb
    .prepare(`INSERT INTO "chats" (${names.map((n) => `"${n}"`).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`)
    .run(...Object.values(full));
}

const character = (n: number) => ({
  id: characterId(n), name: `Keeper ${n}`, createdAt: AT, updatedAt: AT,
  tags: [], systemPrompts: [], scenarios: [], archivedAt: null, characterDocumentMountPointId: null,
});

function realCtx(count: number) {
  const characters = Array.from({ length: count }, (_, i) => character(i + 1));
  const find = async (id: string) => characters.find((c) => c.id === id) ?? null;
  const chats = new ChatsRepository();
  const create = jest.fn(async (data: Record<string, unknown>) => ({ ...character(900), ...data, id: characterId(900) }));
  const repos = {
    chats,
    characters: {
      findAll: async () => characters, findNamesByIds: async () => new Map(),
      findById: find, findByIdRaw: find, create,
    },
    memories: { countByCharacterId: async () => 0 },
    wardrobe: { findByCharacterId: async () => [] },
    groupCharacterMembers: { findByCharacterId: async () => [] },
    docMountFileLinks: { findByMountPointId: async () => [] },
  };
  return { ctx: { user: { id: 'user-1' }, repos } as unknown as RequestContext, chats, create };
}

const url = (rest: string) => new Request(`http://localhost:3000/api/v1/${rest}`);

async function listCounts(ctx: RequestContext): Promise<Map<string, number>> {
  const res = await handleGet(url('characters'), ctx);
  expect(res.status).toBe(200);
  const body = (await res.json()) as { characters: Array<{ id: string; _count: { chats: number } }> };
  return new Map(body.characters.map((c) => [c.id, c._count.chats]));
}

beforeEach(async () => {
  mockDb = new Database(':memory:');
  mockSchemas.clear();
  await ensureCollection('chats', ChatMetadataBaseSchema);
});

afterEach(() => {
  jest.restoreAllMocks();
  mockDb.close();
});

describe('the character list', () => {
  it('counts 40 chats for 30 characters in one statement that reads no whole chat', async () => {
    // Chat n seats characters n and n + 7, round the thirty.
    const expected = new Map(Array.from({ length: 30 }, (_, i) => [characterId(i + 1), 0]));
    for (let n = 1; n <= 40; n++) {
      const seated = [((n - 1) % 30) + 1, ((n + 6) % 30) + 1];
      addChat(n, seated.map((holder, i) => seat(n * 10 + i, holder)));
      for (const holder of seated) expected.set(characterId(holder), expected.get(characterId(holder))! + 1);
    }
    const { ctx, chats } = realCtx(30);
    watch();

    const counts = await listCounts(ctx);

    const read = onChats();
    expect(counts).toEqual(expected);
    // The same numbers as the chats themselves give.
    for (const [id, count] of counts) expect((await chats.findByCharacterId(id)).length).toBe(count);
    expect(read).toHaveLength(1);
    expect(read[0]).not.toMatch(/SELECT\s+\*/i);
  });

  it('counts a chat once for a character with two seats in it, a removed one included', async () => {
    addChat(1, [seat(1, 1), seat(2, 1), seat(3, 2, 'removed')]);
    addChat(2, [seat(4, 1, 'removed'), seat(5, 1)]);
    const { ctx } = realCtx(3);

    expect(await listCounts(ctx)).toEqual(new Map([[characterId(1), 2], [characterId(2), 1], [characterId(3), 0]]));
  });

  it('counts the other chats when the seats of one cannot be parsed', async () => {
    addChat(1, [seat(1, 1)]);
    addChat(2, '[{"characterId":');
    addChat(3, ['not a seat', 7, null, seat(2, 1)]);
    const { ctx } = realCtx(1);

    expect(await listCounts(ctx)).toEqual(new Map([[characterId(1), 2]]));
  });

  it('reads no chat when there is no character', async () => {
    const { ctx } = realCtx(0);
    watch();

    expect(await listCounts(ctx)).toEqual(new Map());
    expect(onChats()).toEqual([]);
  });

  it('counts for more characters than one statement takes as separate values', async () => {
    addChat(1, [seat(1, 1), seat(2, 1200)]);
    const { chats } = realCtx(0);

    const counts = await chats.countByCharacterIds(Array.from({ length: 1200 }, (_, i) => characterId(i + 1)));

    expect(counts).toEqual(new Map([[characterId(1), 1], [characterId(1200), 1]]));
  });

  it('fails when the chats cannot be read, and does not answer "none"', async () => {
    const { ctx } = realCtx(2);
    mockDb.exec('DROP TABLE "chats"');

    const res = await handleGet(url('characters'), ctx);

    expect(res.status).toBe(500);
  });
});

describe('one character', () => {
  beforeEach(() => {
    addChat(1, [seat(1, 1), seat(2, 1), seat(3, 2)]);
    addChat(2, [seat(4, 1)]);
  });

  it('shows the count on its page without loading a chat', async () => {
    const { ctx } = realCtx(2);
    watch();

    const res = await handleGetOne(url(`characters/${characterId(1)}`), ctx, characterId(1));

    expect(((await res.json()) as { character: { _count: { chats: number } } }).character._count.chats).toBe(2);
    expect(onChats()).toHaveLength(1);
    expect(onChats()[0]).not.toMatch(/SELECT\s+\*/i);
  });

  it('shows the count in its stats without loading a chat', async () => {
    const { ctx } = realCtx(2);
    watch();

    const res = await handleGetOne(url(`characters/${characterId(1)}?action=stats`), ctx, characterId(1));

    expect(((await res.json()) as { stats: { conversations: number } }).stats.conversations).toBe(2);
    expect(onChats()).toHaveLength(1);
    expect(onChats()[0]).not.toMatch(/SELECT\s+\*/i);
  });
});

describe('a character that was just imported', () => {
  it('is in no chat, and no chat is read to find that out', async () => {
    addChat(1, [seat(1, 1)]);
    const { ctx, create } = realCtx(1);
    watch();

    const res = await handlePost(
      new Request('http://localhost:3000/api/v1/characters?action=import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ characterData: { name: 'Ottoline Reeve', description: 'Keeps the tide tables.' } }),
      }),
      ctx,
    );

    expect(res.status).toBe(201);
    expect(create).toHaveBeenCalledTimes(1);
    expect(((await res.json()) as { character: { _count: { chats: number } } }).character._count.chats).toBe(0);
    expect(onChats()).toEqual([]);
  });
});

describe('the chat count of the help Guide', () => {
  const GET = helpDocsGET as unknown as (req: Request, ctx: RequestContext) => Promise<Response>;

  it('counts Salon chats, an old one with no type included, and loads none', async () => {
    addChat(1, []);
    addChat(2, []);
    addChat(3, [], { chatType: null });
    for (const [i, chatType] of ['help', 'autonomous', 'brahma', 'calliope'].entries()) addChat(10 + i, [], { chatType });
    const { ctx } = realCtx(0);
    watch();

    const res = await GET(url('help-docs?action=chat-count'), ctx);

    expect(((await res.json()) as { count: number }).count).toBe(3);
    expect(onChats()).toHaveLength(1);
    expect(onChats()[0]).not.toMatch(/SELECT\s+\*/i);
  });

  it('fails when the chats cannot be read, and does not answer 0', async () => {
    const { ctx } = realCtx(0);
    mockDb.exec('DROP TABLE "chats"');

    expect((await GET(url('help-docs?action=chat-count'), ctx)).status).toBe(500);
  });
});
