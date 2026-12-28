/**
 * The memory counts of the export picker and the export preview (S13.P1).
 *
 * Both run here over the real repositories on an in-memory SQLite database.
 * The tests count the statements on `memories` and look at what they select;
 * they never assert a time.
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
let mockRepos: Record<string, unknown>;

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
        return new SQLiteCollection(mockDb, name, jsonColumns, arrayColumns, booleanColumns, ['embedding'], []);
      },
    })),
  };
});
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: () => mockRepos }));

import { handleExportEntities } from '@/lib/system-tools/export';
import { previewExport } from '@/lib/export/quilltap-export-service';
import { ensureCollection } from '@/lib/database/manager';
import { ChatsRepository } from '@/lib/database/repositories/chats.repository';
import { MemoriesRepository } from '@/lib/database/repositories/memories.repository';
import { ChatMetadataBaseSchema, MemorySchema } from '@/lib/schemas/types';
import type { RequestContext } from '@/lib/api/middleware';

// The jest moduleNameMapper mocks bare `better-sqlite3`; the real binding by absolute path.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const uuid = (kind: number, n: number) => `0000000${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const characterId = (n: number) => uuid(1, n);
const chatId = (n: number) => uuid(3, n);
const AT = '2026-01-01T00:00:00.000Z';

/** Every statement prepared since the last `watch()`. */
let statements: string[] = [];
const onMemories = () => statements.filter((sql) => /"?\bmemories\b"?/.test(sql));
const readingVectors = () => onMemories().filter((sql) => /embedding|SELECT\s+\*/i.test(sql));

function watch() {
  statements = [];
  const prepare = mockDb.prepare.bind(mockDb);
  jest.spyOn(mockDb, 'prepare').mockImplementation(((sql: string) => {
    statements.push(sql);
    return prepare(sql);
  }) as never);
}

function insert(table: string, row: Record<string, unknown>) {
  const names = Object.keys(row);
  mockDb
    .prepare(`INSERT INTO "${table}" (${names.map((n) => `"${n}"`).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`)
    .run(...Object.values(row));
}

let memories = 0;
const addMemory = (holder: number, chat: number | null) =>
  insert('memories', {
    id: uuid(2, ++memories), characterId: characterId(holder), chatId: chat === null ? null : chatId(chat),
    summary: 'The lamp was lit', content: 'The lamp was lit at dusk', importance: 0.5, source: 'AUTO',
    embedding: Buffer.from(new Float32Array(8).buffer), createdAt: AT, updatedAt: AT,
  });

/** `chats` chats and four characters, the last archived. Chat n holds n % 3 memories of each of the first two. */
function seed(chats: number) {
  for (let n = 1; n <= chats; n++) {
    insert('chats', {
      id: chatId(n), title: `Chat ${n}`, chatType: 'salon', participants: '[]', tags: '[]', messageCount: 0,
      createdAt: AT, updatedAt: AT,
    });
    for (let i = 0; i < n % 3; i++) {
      addMemory(1, n);
      addMemory(2, n);
    }
  }
  addMemory(1, null);
  addMemory(4, null);
}

async function entities(type: string) {
  const res = await handleExportEntities(
    new Request(`http://localhost:3000/api/v1/system/tools?action=export-entities&type=${type}`),
    { user: { id: 'user-1' } } as unknown as RequestContext,
  );
  const body = (await res.json()) as {
    entities: Array<{ id: string; name: string; memoryCount: number }>;
    memoryCount: number;
  };
  return { status: res.status, ...body };
}

const characters = [1, 2, 3, 4].map((n) => ({
  id: characterId(n), name: `Keeper ${n}`, archivedAt: n === 4 ? AT : null, characterDocumentMountPointId: null,
}));

beforeEach(async () => {
  mockDb = new Database(':memory:');
  mockSchemas.clear();
  memories = 0;
  await ensureCollection('chats', ChatMetadataBaseSchema);
  await ensureCollection('memories', MemorySchema);
  mockRepos = {
    chats: new ChatsRepository(),
    memories: new MemoriesRepository(),
    characters: {
      findAll: jest.fn(async () => characters),
      findById: jest.fn(async (id: string) => characters.find((c) => c.id === id) ?? null),
    },
  };
});

afterEach(() => {
  jest.restoreAllMocks();
  mockDb.close();
});

describe('the export picker', () => {
  it.each([6, 60])('counts the memories of each of %i chats in one statement, and reads no vector', async (chats) => {
    seed(chats);
    watch();

    const body = await entities('chats');

    expect(body.status).toBe(200);
    expect(new Map(body.entities.map((e) => [e.id, e.memoryCount]))).toEqual(
      new Map(Array.from({ length: chats }, (_, i) => [chatId(i + 1), ((i + 1) % 3) * 2])),
    );
    expect(body.memoryCount).toBe(chats * 2);
    expect(readingVectors()).toEqual([]);
    expect(onMemories()).toHaveLength(1);
  });

  it('opens no character to list chats', async () => {
    seed(3);

    await entities('chats');

    expect((mockRepos.characters as { findAll: jest.Mock }).findAll).not.toHaveBeenCalled();
  });

  it('counts the memories of every character in one statement, and leaves out an archived one', async () => {
    seed(6);
    watch();

    const body = await entities('characters');

    expect(body.entities).toEqual([
      { id: characterId(1), name: 'Keeper 1', memoryCount: 7 },
      { id: characterId(2), name: 'Keeper 2', memoryCount: 6 },
      { id: characterId(3), name: 'Keeper 3', memoryCount: 0 },
    ]);
    expect(body.memoryCount).toBe(13);
    expect(readingVectors()).toEqual([]);
    expect(onMemories()).toHaveLength(1);
  });

  it('lists nothing without a query on memories when there is nothing to list', async () => {
    watch();

    expect(await entities('chats')).toMatchObject({ entities: [], memoryCount: 0 });
    expect(onMemories()).toEqual([]);
  });

  it.each(['characters', 'chats'])('fails when the memories of the %s cannot be read, and does not answer 0', async (type) => {
    seed(3);
    mockDb.exec('DROP TABLE "memories"');

    expect((await entities(type)).status).toBe(500);
  });
});

describe('the export preview', () => {
  it.each([
    ['characters', 13 + 1],
    ['chats', 12],
  ] as const)('counts the memories that go with all %s in one statement, and reads no vector', async (type, expected) => {
    seed(6);
    watch();

    const preview = await previewExport({ type, scope: 'all', includeMemories: true });

    expect(preview.memoryCount).toBe(expected);
    expect(readingVectors()).toEqual([]);
    expect(onMemories()).toHaveLength(1);
  });

  it('counts only for what was selected and still exists', async () => {
    seed(6);

    const preview = await previewExport({
      type: 'chats', scope: 'selected', selectedIds: [chatId(2), chatId(999)], includeMemories: true,
    });

    expect(preview.entities.map((e) => e.id)).toEqual([chatId(2)]);
    expect(preview.memoryCount).toBe(4);
  });

  it('does not touch the memories when they are not wanted', async () => {
    seed(3);
    watch();

    await previewExport({ type: 'characters', scope: 'all' });

    expect(onMemories()).toEqual([]);
  });

  it('fails when the memories cannot be read, and does not answer 0', async () => {
    seed(3);
    mockDb.exec('DROP TABLE "memories"');

    await expect(previewExport({ type: 'chats', scope: 'all', includeMemories: true })).rejects.toThrow();
  });
});
