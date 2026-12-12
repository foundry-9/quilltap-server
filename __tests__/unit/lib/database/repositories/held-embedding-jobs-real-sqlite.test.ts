/**
 * @jest-environment node
 *
 * Embedding jobs held for an API key (#648) against a real in-memory SQLite
 * database. Same harness as held-avatar-jobs-real-sqlite.test.ts.
 *
 * A held embedding job is never claimed; `markHeldReleasedForPayload` moves
 * the held jobs of one profile to PENDING in one statement, leaves another
 * profile's held jobs and every job in another status alone, and the claimer
 * then takes them.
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
    rawQuery: jest.fn(),
    getDatabaseAsync: jest.fn(async () => ({
      getCollection: (name: string) => {
        const { jsonColumns, arrayColumns, booleanColumns } = classifySchemaColumns(name, mockSchemas.get(name));
        return new SQLiteCollection(mockDb, name, jsonColumns, arrayColumns, booleanColumns, [], []);
      },
    })),
  };
});

import { BackgroundJobsRepository } from '@/lib/database/repositories/background-jobs.repository';
import { newJobRow } from '@/lib/background-jobs/queue-service';
import { isHeldForApiKey } from '@/lib/schemas/job.types';

// The jest moduleNameMapper mocks bare `better-sqlite3`; require the real
// binding by absolute path so this suite runs actual SQL.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const RESTORED = '33333333-3333-4333-8333-333333333333';
const OTHER = '44444444-4444-4444-8444-444444444444';

let repo: BackgroundJobsRepository;

beforeEach(() => {
  mockDb = new Database(':memory:');
  mockSchemas.clear();
  repo = new BackgroundJobsRepository();
});

afterEach(() => mockDb.close());

async function embedJob(entityId: string, profileId: string, held: boolean): Promise<string> {
  const row = newJobRow('EMBEDDING_GENERATE', { entityType: 'MOUNT_CHUNK', entityId, profileId }, held ? { held: true } : undefined);
  return (await repo.create(row)).id;
}

const statusOf = async (id: string) => (await repo.findById(id))?.status;

describe('embedding jobs held for an API key', () => {
  it('are written HELD, read as waiting for a key, and never claimed', async () => {
    const id = await embedJob('chunk-1', RESTORED, true);
    const row = await repo.findById(id);

    expect(row?.status).toBe('HELD');
    expect(isHeldForApiKey(row!)).toBe(true);
    expect(await repo.claimNextJob()).toBeNull();
  });

  it('are released for one profile in one statement, and then claimed', async () => {
    const a = await embedJob('chunk-1', RESTORED, true);
    const b = await embedJob('chunk-2', RESTORED, true);
    const other = await embedJob('chunk-3', OTHER, true);
    const pending = await embedJob('chunk-4', RESTORED, false);

    expect(await repo.markHeldReleasedForPayload('EMBEDDING_GENERATE', 'profileId', RESTORED)).toBe(2);

    expect(await statusOf(a)).toBe('PENDING');
    expect(await statusOf(b)).toBe('PENDING');
    expect(await statusOf(other)).toBe('HELD');
    expect(await statusOf(pending)).toBe('PENDING');

    const claimed: string[] = [];
    for (let job = await repo.claimNextJob(); job; job = await repo.claimNextJob()) claimed.push(job.id);
    expect(claimed.sort()).toEqual([a, b, pending].sort());
    expect(await statusOf(other)).toBe('HELD');
  });

  it('release nothing when no job is held for the profile', async () => {
    await embedJob('chunk-1', OTHER, true);
    expect(await repo.markHeldReleasedForPayload('EMBEDDING_GENERATE', 'profileId', RESTORED)).toBe(0);
  });
});
