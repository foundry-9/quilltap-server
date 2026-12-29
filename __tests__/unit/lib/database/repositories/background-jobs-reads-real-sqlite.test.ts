/**
 * BackgroundJobsRepository reads against a real in-memory SQLite database:
 *
 *   - `findAbsorbers` is the enqueue dedupe's read, and documents "no
 *     fallback": a failed read must throw, not read as "nothing queued".
 *   - The newest-first user read is capped, so nothing that needs the whole
 *     set may use it: counts come from SQL (`countByTypes`, uncapped), and the
 *     Tasks Queue reads each status in claim order, so the jobs that run next
 *     are the ones it lists however long the backlog.
 */

import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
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
    rawQuery: jest.fn(),
    getDatabaseAsync: jest.fn(async () => {
      if (failReads) throw jest.requireActual('../../../../helpers/sqlite-fault').sqliteError('SQLITE_BUSY');
      return {
        getCollection: (name: string) => {
          const { jsonColumns, arrayColumns, booleanColumns } = classifySchemaColumns(name, mockSchemas.get(name));
          return new SQLiteCollection(mockDb, name, jsonColumns, arrayColumns, booleanColumns, [], []);
        },
      };
    }),
  };
});

jest.mock('@/lib/background-jobs/processor', () => ({
  startProcessor: jest.fn(),
  stopProcessor: jest.fn(),
  getProcessorStatus: jest.fn(() => ({ running: true })),
  wakeProcessor: jest.fn(),
}));

jest.mock('@/lib/instance-settings', () => ({
  getMaxConcurrentJobs: jest.fn(async () => 4),
  setMaxConcurrentJobs: jest.fn(),
}));

import { BackgroundJobsRepository } from '@/lib/database/repositories/background-jobs.repository';
import { handleTasksQueue } from '@/lib/system-tools/tasks-queue';
import type { RequestContext } from '@/lib/api/middleware';
import type { BackgroundJob } from '@/lib/schemas/types';

// The jest moduleNameMapper mocks bare `better-sqlite3`; require the real
// binding by absolute path so this suite runs actual SQL.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

// The single user's id, for the request context the Tasks Queue handler reads.
const USER = SINGLE_USER_ID;
const PAST = '2026-01-01T00:00:00.000Z';

beforeEach(() => {
  mockDb = new Database(':memory:');
  mockSchemas.clear();
  failReads = false;
});

afterEach(() => mockDb.close());

let seq = 0;
function newJob(repo: BackgroundJobsRepository, overrides: Partial<BackgroundJob> = {}) {
  seq++;
  const createdAt = new Date(Date.UTC(2026, 0, 1, 0, 0, seq)).toISOString();
  return repo.create(
    {
      type: 'EMBEDDING_GENERATE',
      status: 'PENDING',
      payload: { entityType: 'MEMORY', entityId: `e${seq}`, profileId: 'p' },
      priority: 100,
      attempts: 0,
      maxAttempts: 3,
      lastError: null,
      scheduledAt: PAST,
      startedAt: null,
      completedAt: null,
      ...overrides,
    } as Parameters<BackgroundJobsRepository['create']>[0],
    { createdAt },
  );
}

describe('findAbsorbers', () => {
  it('throws when the read fails, so the dedupe cannot mistake it for an empty queue', async () => {
    const repo = new BackgroundJobsRepository();
    await newJob(repo);
    failReads = true;

    await expect(repo.findAbsorbers('EMBEDDING_GENERATE', ['PENDING'])).rejects.toThrow(/database is locked/);
  });

  it('findActiveByType is the active absorbers, oldest first', async () => {
    const repo = new BackgroundJobsRepository();
    const first = await newJob(repo, { type: 'EMBEDDING_REFIT', payload: {} });
    const second = await newJob(repo, { type: 'EMBEDDING_REFIT', payload: {}, status: 'PROCESSING' });
    await newJob(repo, { type: 'EMBEDDING_REFIT', payload: {}, status: 'COMPLETED' });

    expect((await repo.findActiveByType('EMBEDDING_REFIT')).map((j) => j.id)).toEqual([first.id, second.id]);
  });
});

describe('a stored job that does not fit its schema', () => {
  it.each<[string, (repo: BackgroundJobsRepository, id: string) => Promise<unknown>]>([
    ['markCompleted', (repo, id) => repo.markCompleted(id, 1)],
    ['markFailed', (repo, id) => repo.markFailed(id, 'The kettle boiled over', 1)],
    ['returnToQueue', (repo, id) => repo.returnToQueue(id, 1)],
  ])('%s throws an error that names the row', async (_name, act) => {
    const repo = new BackgroundJobsRepository();
    const job = await newJob(repo, { status: 'PROCESSING', attempts: 1 });
    mockDb.prepare('UPDATE background_jobs SET type = ? WHERE id = ?').run('NO_SUCH_JOB', job.id);

    await expect(act(repo, job.id)).rejects.toMatchObject({ code: 'INVALID_ROW', collection: 'background_jobs', id: job.id });
  });
});

describe('the capped user read and the counts that replace it', () => {
  it('countByTypes counts every matching row, past the old 100-row window', async () => {
    const repo = new BackgroundJobsRepository();
    for (let i = 0; i < 130; i++) await newJob(repo);
    await newJob(repo, { status: 'PROCESSING' });
    await newJob(repo, { payload: { entityType: 'MOUNT_CHUNK', entityId: 'c', profileId: 'p' } });
    await newJob(repo, { type: 'MEMORY_REGENERATE_CHAT', payload: { chatId: 'c1' } });
    await newJob(repo, { type: 'MEMORY_REGENERATE_CHAT', payload: { chatId: 'c2' }, status: 'COMPLETED' });

    expect(
      await repo.countByTypes(['EMBEDDING_GENERATE'], ['PENDING', 'PROCESSING'], {
        payloadField: 'entityType',
        payloadValue: 'MEMORY',
      }),
    ).toEqual({ EMBEDDING_GENERATE: 131 });
    expect(
      await repo.countByTypes(['MEMORY_REGENERATE_ALL', 'MEMORY_REGENERATE_CHAT'], ['PENDING', 'PROCESSING']),
    ).toEqual({ MEMORY_REGENERATE_ALL: 0, MEMORY_REGENERATE_CHAT: 1 });
  });

  it('findWindow takes its cap as a parameter, newest first', async () => {
    const repo = new BackgroundJobsRepository();
    const jobs = [];
    for (let i = 0; i < 5; i++) jobs.push(await newJob(repo));

    expect((await repo.findWindow('PENDING', { limit: 2 })).map((j) => j.id)).toEqual(
      [jobs[4].id, jobs[3].id],
    );
  });

  it('the Tasks Queue lists the jobs that run next, however long the backlog', async () => {
    const repo = new BackgroundJobsRepository();
    const oldest = await newJob(repo);
    for (let i = 0; i < 150; i++) await newJob(repo);
    await newJob(repo, { status: 'FAILED', attempts: 1 });
    await newJob(repo, { status: 'FAILED', attempts: 3 });

    const context = {
      user: { id: USER },
      repos: { backgroundJobs: repo, characters: { findById: jest.fn() } },
    } as unknown as RequestContext;
    const body = await (await handleTasksQueue({} as Request, context)).json();

    expect(body.jobs[0].id).toBe(oldest.id);
    // 151 pending + one failure that will be retried.
    expect(body.stats.activeTotal).toBe(152);
  });
});

describe('the toolbar chips\' counts by kind', () => {
  it('getFailedCountsByKind counts FAILED jobs with attempts left, by kind; DEAD, HELD and active jobs are not failures', async () => {
    const repo = new BackgroundJobsRepository();
    // Memory: two failures that will be retried, one out of attempts.
    await newJob(repo, { type: 'MEMORY_EXTRACTION', payload: { chatId: 'c1' }, status: 'FAILED', attempts: 1 });
    await newJob(repo, { type: 'MEMORY_MAINTENANCE', payload: {}, status: 'FAILED', attempts: 2 });
    await newJob(repo, { type: 'MEMORY_EXTRACTION', payload: { chatId: 'c2' }, status: 'FAILED', attempts: 3 });
    // Indexing: a DEAD job (out of attempts, unlisted) and one running.
    await newJob(repo, { status: 'DEAD', attempts: 3 });
    await newJob(repo, { status: 'PROCESSING', attempts: 1 });
    // Images: a job held for its chat's next turn, and a failed one.
    await newJob(repo, { type: 'CHARACTER_AVATAR_GENERATION', payload: { chatId: 'c1', characterId: 'x' }, status: 'HELD' });
    await newJob(repo, { type: 'STORY_BACKGROUND_GENERATION', payload: { chatId: 'c1' }, status: 'FAILED', attempts: 1 });
    // A failed job of a type no chip counts.
    await newJob(repo, { type: 'LLM_LOG_CLEANUP', payload: {}, status: 'FAILED', attempts: 1 });

    expect(await repo.getFailedCountsByKind()).toEqual({ memory: 2, embedding: 0, summary: 0, danger: 0, image: 1 });
  });

  it('getActiveCountsByKind counts PENDING and PROCESSING only: a FAILED, DEAD or HELD job is not running', async () => {
    const repo = new BackgroundJobsRepository();
    await newJob(repo);
    await newJob(repo, { status: 'PROCESSING' });
    await newJob(repo, { status: 'FAILED', attempts: 1 });
    await newJob(repo, { status: 'DEAD', attempts: 3 });
    await newJob(repo, { type: 'CHARACTER_AVATAR_GENERATION', payload: { chatId: 'c1', characterId: 'x' }, status: 'HELD' });

    expect(await repo.getActiveCountsByKind()).toEqual({ memory: 0, embedding: 2, summary: 0, danger: 0, image: 0 });
  });

  it('a failed read is no failures, not an error the poll would surface', async () => {
    const repo = new BackgroundJobsRepository();
    await newJob(repo, { status: 'FAILED', attempts: 1 });
    failReads = true;

    expect(await repo.getFailedCountsByKind()).toEqual({ memory: 0, embedding: 0, summary: 0, danger: 0, image: 0 });
  });
});
