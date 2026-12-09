/**
 * @jest-environment node
 *
 * #207 — the find-then-create upserts behind `embedding_status` and
 * `chat_settings`, against a real in-memory SQLite database:
 *
 *   - concurrent upserts for one key leave one row and no error, whether or not
 *     the table carries its unique constraint (tables built from the Zod schema
 *     by generateDDL do not);
 *   - a lost race on the constraint resolves to the winning row;
 *   - a failed read throws instead of reading as "no row" and inserting.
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
let failReads = false;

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
    getDatabaseAsync: jest.fn(async () => {
      if (failReads) throw new Error('database is locked');
      return {
        getCollection: (name: string) => {
          const { jsonColumns, arrayColumns, booleanColumns } = classifySchemaColumns(name, mockSchemas.get(name));
          return new SQLiteCollection(mockDb, name, jsonColumns, arrayColumns, booleanColumns, [], []);
        },
      };
    }),
  };
});

import { EmbeddingStatusRepository } from '@/lib/database/repositories/embedding-status.repository';
import { ChatSettingsRepository } from '@/lib/database/repositories/chat-settings.repository';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

// The frozen chat_settings repository looks its row up by owner, and the insert
// fills the legacy owner column with the single user's id (U3).
const USER = SINGLE_USER_ID;
const ENTITY = '22222222-2222-4222-8222-222222222222';
const PROFILE = '33333333-3333-4333-8333-333333333333';

beforeEach(() => {
  mockDb = new Database(':memory:');
  mockSchemas.clear();
  failReads = false;
});

afterEach(() => mockDb.close());

const rowCount = (table: string) =>
  (mockDb.prepare(`SELECT COUNT(*) AS c FROM "${table}"`).get() as { c: number }).c;

describe('embedding_status upserts (#207)', () => {
  it('interleaved marks for one entity leave one row and no error (no constraint)', async () => {
    const repo = new EmbeddingStatusRepository();
    await Promise.all([
      repo.markAsEmbedded('MEMORY', ENTITY, PROFILE),
      repo.markAsEmbedded('MEMORY', ENTITY, PROFILE),
      repo.markAsFailed('MEMORY', ENTITY, PROFILE, 'boom'),
    ]);

    expect(rowCount('embedding_status')).toBe(1);
    const row = mockDb
      .prepare('SELECT status FROM embedding_status WHERE entityType = ? AND entityId = ? AND profileId = ?')
      .get('MEMORY', ENTITY, PROFILE) as { status: string } | undefined;
    expect(row?.status).toBe('FAILED');
  });

  it('a lost race on the unique constraint resolves to the winning row', async () => {
    const repo = new EmbeddingStatusRepository();
    await repo.markAsFailed('MEMORY', ENTITY, PROFILE, 'first');
    mockDb.exec(
      'CREATE UNIQUE INDEX "ux_embedding_status_entity" ON "embedding_status" ("entityType", "entityId", "profileId")'
    );
    // The read misses the row another writer committed a moment ago.
    jest.spyOn(repo as any, 'findByEntityStrict').mockResolvedValueOnce(null);

    const result = await repo.markAsEmbedded('MEMORY', ENTITY, PROFILE);

    expect(result?.status).toBe('EMBEDDED');
    expect(rowCount('embedding_status')).toBe(1);
  });

  it('a failed read throws instead of inserting', async () => {
    const repo = new EmbeddingStatusRepository();
    await repo.markAsFailed('MEMORY', ENTITY, PROFILE, 'first');
    failReads = true;

    await expect(repo.markAsEmbedded('MEMORY', ENTITY, PROFILE)).rejects.toThrow(/database is locked/);

    failReads = false;
    expect(rowCount('embedding_status')).toBe(1);
  });
});

describe('embedding_status stats', () => {
  it('counts a profile\'s rows by status in SQL', async () => {
    const repo = new EmbeddingStatusRepository();
    const OTHER_PROFILE = '44444444-4444-4444-8444-444444444444';
    const entity = (n: number) => `22222222-2222-4222-8222-${String(n).padStart(12, '0')}`;
    await repo.markAsEmbedded('MEMORY', entity(1), PROFILE);
    await repo.markAsEmbedded('MEMORY', entity(2), PROFILE);
    await repo.markAsFailed('MEMORY', entity(3), PROFILE, 'boom');
    await repo.markAsEmbedded('MEMORY', entity(4), OTHER_PROFILE);
    await repo.markAllPendingByProfileId(OTHER_PROFILE);

    expect(await repo.getStatsByProfileId(PROFILE)).toEqual({ total: 3, pending: 0, embedded: 2, failed: 1 });
    expect(await repo.getStatsByProfileId(OTHER_PROFILE)).toEqual({ total: 1, pending: 1, embedded: 0, failed: 0 });
    expect(await repo.getStatsByProfileId('55555555-5555-4555-8555-555555555555')).toEqual({ total: 0, pending: 0, embedded: 0, failed: 0 });
  });
});

describe('chat_settings upserts (#207)', () => {
  it('concurrent first saves on a table without the constraint leave one row', async () => {
    const repo = new ChatSettingsRepository();
    await Promise.all([
      repo.updateForUser(USER, { avatarDisplayMode: 'NEVER' }),
      repo.updateForUser(USER, { avatarDisplayStyle: 'RECTANGULAR' }),
    ]);

    expect(rowCount('chat_settings')).toBe(1);
    const settings = await repo.findByUserId(USER);
    expect(settings?.avatarDisplayMode).toBe('NEVER');
    expect(settings?.avatarDisplayStyle).toBe('RECTANGULAR');
  });

  it('a failed read throws instead of minting a second row', async () => {
    const repo = new ChatSettingsRepository();
    await repo.updateForUser(USER, { avatarDisplayMode: 'NEVER' });
    failReads = true;

    await expect(repo.updateForUser(USER, { avatarDisplayMode: 'ALWAYS' })).rejects.toThrow(/database is locked/);

    failReads = false;
    expect(rowCount('chat_settings')).toBe(1);
  });
});
