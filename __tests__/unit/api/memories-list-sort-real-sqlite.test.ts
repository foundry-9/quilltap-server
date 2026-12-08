/**
 * @jest-environment node
 *
 * GET /api/v1/memories?characterId= against a real in-memory SQLite database:
 * the list is sorted by the requested key with and without `limit` (#418). The
 * unpaginated path used to sort four of the seven keys by creation date.
 */

import path from 'path';
import type { Database as DatabaseType } from 'better-sqlite3';
import type { z } from 'zod';

jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() };
  mock.child.mockReturnValue(mock);
  return { logger: mock };
});

let mockDb: DatabaseType;
const mockSchemas = new Map<string, z.ZodType>();

jest.mock('@/lib/database/manager', () => {
  const { generateDDL, classifySchemaColumns } = jest.requireActual('@/lib/database/schema-translator');
  const { SQLiteCollection } = jest.requireActual('@/lib/database/backends/sqlite/backend');
  return {
    ensureCollection: jest.fn(async (name: string, schema: z.ZodType) => {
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

jest.mock('@/lib/database/backends/sqlite/client', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/client'),
  getRawDatabase: () => mockDb,
}));

let mockCtx: unknown;

jest.mock('@/lib/api/middleware', () => ({
  createContextHandler: (handler: (req: unknown, ctx: unknown) => Promise<unknown>) => async (req: unknown) => handler(req, mockCtx),
  dispatchAction: (_req: unknown, _spec: unknown, _handlers: unknown, fallback?: () => Promise<unknown>) => (fallback ? fallback() : { status: 400 }),
}));
jest.mock('@/lib/api/middleware/actions', () => ({
  withCollectionActionDispatch: (_spec: unknown, _handlers: unknown, fallback: unknown) => fallback,
}));

jest.mock('@/lib/memory/recall/search', () => ({}));
jest.mock('@/lib/memory/index-store/backfill', () => ({}));
jest.mock('@/lib/memory/admission', () => ({}));
jest.mock('@/lib/memory/retire', () => ({}));
jest.mock('@/lib/memory/repair', () => ({}));
jest.mock('@/lib/memory/maintenance', () => ({ MAINTENANCE_PHASES: [], withImpliedPhases: jest.fn() }));
jest.mock('@/lib/memory/anchor-gate-probe', () => ({}));
jest.mock('@/lib/embedding/embedding-job-scheduler', () => ({}));
jest.mock('@/lib/embedding/embedding-service', () => ({}));
jest.mock('@/lib/background-jobs/processor', () => ({}));
jest.mock('@/lib/background-jobs/queue-service', () => ({}));
jest.mock('@/lib/instance-settings', () => ({}));
jest.mock('@/lib/services/dangerous-content/resolver.service', () => ({}));

import { GET } from '@/app/api/v1/memories/route';
import { MemoriesRepository } from '@/lib/database/repositories/memories.repository';

// The jest moduleNameMapper mocks bare `better-sqlite3`; require the real
// binding by absolute path so this suite runs actual SQL.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const CHARACTER = '55555555-5555-4555-8555-555555555555';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

let repo: MemoriesRepository;

beforeEach(async () => {
  mockDb = new Database(':memory:');
  mockSchemas.clear();
  repo = new MemoriesRepository();
  mockCtx = {
    user: { id: 'user-1' },
    repos: {
      characters: { findById: jest.fn(async (id: string) => ({ id })) },
      memories: repo,
      tags: { findAll: jest.fn(async () => []) },
    },
  };

  // createdAt order (1..5) is the reverse of reinforcedImportance order.
  for (let i = 1; i <= 5; i++) {
    const at = new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString();
    await repo.create(
      {
        characterId: CHARACTER,
        content: `memory ${i}`,
        summary: `summary ${i}`,
        keywords: [],
        tags: [],
        importance: 0.5,
        reinforcedImportance: i / 10,
        reinforcementCount: 6 - i,
        source: 'AUTO',
      } as unknown as Parameters<MemoriesRepository['create']>[0],
      { id: uuid(i), createdAt: at, updatedAt: at },
    );
  }
});

afterEach(() => mockDb.close());

function req(query: string): never {
  return { nextUrl: { searchParams: new URLSearchParams(query) } } as never;
}

async function ids(query: string): Promise<{ ids: string[]; body: { count: number; totalCount: number } }> {
  const res = (await GET(req(query))) as { json: () => Promise<{ memories: { id: string }[]; count: number; totalCount: number }> };
  const body = await res.json();
  return { ids: body.memories.map((m) => m.id), body };
}

describe('GET /api/v1/memories sort keys with and without limit', () => {
  it.each([
    ['reinforcedImportance', 'desc', [5, 4, 3, 2, 1]],
    ['reinforcedImportance', 'asc', [1, 2, 3, 4, 5]],
    ['reinforcementCount', 'desc', [1, 2, 3, 4, 5]],
    ['createdAt', 'desc', [5, 4, 3, 2, 1]],
  ])('sortBy=%s&sortOrder=%s returns the same order either way', async (sortBy, sortOrder, order) => {
    const expected = order.map(uuid);
    const unpaged = await ids(`characterId=${CHARACTER}&sortBy=${sortBy}&sortOrder=${sortOrder}`);
    const paged = await ids(`characterId=${CHARACTER}&sortBy=${sortBy}&sortOrder=${sortOrder}&limit=50`);

    expect(unpaged.ids).toEqual(expected);
    expect(paged.ids).toEqual(expected);
    expect(unpaged.body.totalCount).toBe(5);
  });

  it('applies the same filters without a limit', async () => {
    const result = await ids(`characterId=${CHARACTER}&sortBy=reinforcedImportance&minImportance=0.3`);

    expect(result.ids).toEqual([uuid(5), uuid(4), uuid(3)]);
    expect(result.body.totalCount).toBe(3);
  });

  it('rejects an unknown sort key', async () => {
    const res = (await GET(req(`characterId=${CHARACTER}&sortBy=bogus`))) as { status: number };
    expect(res.status).toBe(400);
  });
});
