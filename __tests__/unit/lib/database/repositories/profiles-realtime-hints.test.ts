/**
 * #1064: another window's profile lists follow a profile created, edited,
 * deleted or made the default, and its text-replacement rules follow theirs.
 * Every such write ends in the repository, an import's included, so that is
 * where the hints are published. The usage counters, raised on every model
 * call, publish nothing. Against a real in-memory SQLite database.
 */

import path from 'path';
import type { Database as DatabaseType } from 'better-sqlite3';
import type { z } from 'zod';

const mockPublishRealtime = jest.fn();
jest.mock('@/lib/realtime/bus', () => ({
  publishRealtime: (...args: unknown[]) => mockPublishRealtime(...args),
}));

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
        return new SQLiteCollection(mockDb, name, jsonColumns, arrayColumns, booleanColumns, [], []);
      },
    })),
  };
});

jest.mock('@/lib/database/backends/sqlite/client', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/client'),
  getRawDatabase: () => mockDb,
}));

import { ConnectionProfilesRepository } from '@/lib/database/repositories/connection-profiles.repository';
import { EmbeddingProfilesRepository } from '@/lib/database/repositories/embedding-profiles.repository';
import { ImageProfilesRepository } from '@/lib/database/repositories/image-profiles.repository';
import { TextReplacementRulesRepository } from '@/lib/database/repositories/text-replacement-rules.repository';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const MISSING = '99999999-9999-4999-8999-999999999999';

beforeEach(() => {
  mockDb = new Database(':memory:');
  mockSchemas.clear();
  mockPublishRealtime.mockReset();
});

afterEach(() => mockDb.close());

/** What `write` published. */
async function hintsOf(write: () => Promise<unknown>): Promise<unknown[][]> {
  mockPublishRealtime.mockClear();
  await write();
  return mockPublishRealtime.mock.calls;
}

describe('profile realtime hints (#1064)', () => {
  const base = { userId: SINGLE_USER_ID, isDefault: false, tags: [] };
  const kinds: Array<[string, () => any, Record<string, unknown>]> = [
    ['connection', () => new ConnectionProfilesRepository(), { ...base, provider: 'OPENAI', modelName: 'gpt-x' }],
    ['image', () => new ImageProfilesRepository(), { ...base, provider: 'OPENAI', modelName: 'picture-x' }],
    ['embedding', () => new EmbeddingProfilesRepository(), { ...base, provider: 'OPENAI', modelName: 'vector-x' }],
  ];

  it.each(kinds)('publishes for every write to a %s profile, and not for one that changed nothing', async (_kind, make, data) => {
    const repo = make();
    let id = '';

    expect(await hintsOf(async () => { id = (await repo.create({ ...data, name: 'Parlour' })).id; })).toEqual([['profiles']]);
    expect(await hintsOf(() => repo.update(id, { name: 'Conservatory' }))).toEqual([['profiles']]);
    expect(await hintsOf(() => repo.makeDefault(id))).toEqual([['profiles']]);
    expect(await hintsOf(() => repo.makeDefault(id))).toEqual([]);
    expect(await hintsOf(() => repo.update(MISSING, { name: 'Nobody' }))).toEqual([]);
    expect(await hintsOf(() => repo.delete(MISSING))).toEqual([]);
    expect(await hintsOf(() => repo.delete(id))).toEqual([['profiles']]);
  });

  it('publishes nothing for a usage count', async () => {
    const repo = new ConnectionProfilesRepository();
    const { id } = await repo.create({ ...kinds[0][2], name: 'Parlour' } as never);

    const hints = await hintsOf(() =>
      repo.incrementUsage(id, 'chat', { requests: 1, promptTokens: 10, completionTokens: 5, totalTokens: 15 } as never),
    );

    expect(hints).toEqual([]);
  });
});

describe('text-replacement rule realtime hints (#1064)', () => {
  const rule = { fromText: 'teh', toText: 'the', caseSensitive: false, enabled: true, sortOrder: 0 };

  it('publishes for every write that changed the rules', async () => {
    const repo = new TextReplacementRulesRepository();
    let id = '';

    expect(await hintsOf(async () => { id = (await repo.create(rule)).id; })).toEqual([['settings']]);
    expect(await hintsOf(() => repo.create(rule).catch(() => null))).toEqual([]);
    expect(await hintsOf(() => repo.update(id, { toText: 'thee' }))).toEqual([['settings']]);
    expect(await hintsOf(() => repo.update(MISSING, { toText: 'thee' }))).toEqual([]);
    expect(await hintsOf(() => repo.bulkReplace([rule]))).toEqual([['settings']]);
    expect(await hintsOf(() => repo.delete(MISSING))).toEqual([]);
    expect(await hintsOf(() => repo.bulkReplace([]))).toEqual([['settings']]);
    expect(await hintsOf(() => repo.bulkReplace([]))).toEqual([]);
  });
});
