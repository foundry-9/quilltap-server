/**
 * The stuck-job sweep and the compare-and-set completion (#412), against a
 * real in-memory SQLite database and the real claim SQL:
 *
 *   - a PROCESSING job the dispatcher still has in flight is never swept, so
 *     it is never claimed a second time;
 *   - a job that is not in flight is swept as before;
 *   - the completion or failure of a stale attempt (the row was swept and
 *     re-claimed meanwhile) changes nothing;
 *   - a completion clears the error an earlier attempt left (#994);
 *   - a job returned to the queue for a development restart of the job child
 *     (`returnToQueue`) is PENDING again on the attempt count it had before
 *     the claim, never FAILED or DEAD.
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
let mockRepo: unknown;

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

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(() => ({ backgroundJobs: mockRepo })),
}));

jest.mock('@/lib/background-jobs/processor', () => ({
  ensureProcessorRunning: jest.fn(),
}));

jest.mock('@/lib/realtime/bus', () => ({
  publishRealtime: jest.fn(),
}));

import { BackgroundJobsRepository } from '@/lib/database/repositories/background-jobs.repository';
import { enqueueTitleUpdate } from '@/lib/background-jobs/queue-service';

// The jest moduleNameMapper mocks bare `better-sqlite3`; require the real
// binding by absolute path so this suite runs actual SQL.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const USER = '11111111-1111-4111-8111-111111111111';
const PROFILE = '22222222-2222-4222-8222-222222222222';

let repo: BackgroundJobsRepository;

beforeEach(() => {
  mockDb = new Database(':memory:');
  mockSchemas.clear();
  repo = new BackgroundJobsRepository();
  mockRepo = repo;
});

afterEach(() => mockDb.close());

async function claimedJob(): Promise<{ id: string; attempts: number }> {
  const id = await enqueueTitleUpdate({ chatId: `chat-${Math.random()}`, connectionProfileId: PROFILE, currentInterchange: 2 });
  const claimed = await repo.claimNextJob();
  expect(claimed?.id).toBe(id);
  return { id, attempts: claimed!.attempts };
}

function backdate(id: string, minutes: number): void {
  const startedAt = new Date(Date.now() - minutes * 60 * 1000).toISOString();
  mockDb.prepare('UPDATE background_jobs SET startedAt = ? WHERE id = ?').run(startedAt, id);
}

const row = async (id: string) => repo.findById(id);

describe('resetStuckJobs and the in-flight set', () => {
  it('leaves a job the dispatcher still has in flight PROCESSING, and unclaimable', async () => {
    const { id } = await claimedJob();
    backdate(id, 11);

    expect(await repo.resetStuckJobs(10, [id])).toBe(0);

    expect((await row(id))?.status).toBe('PROCESSING');
    expect(await repo.claimNextJob()).toBeNull();
  });

  it('sweeps a stuck job that is not in flight, and only that one', async () => {
    const live = await claimedJob();
    const orphan = await claimedJob();
    backdate(live.id, 11);
    backdate(orphan.id, 11);

    expect(await repo.resetStuckJobs(10, [live.id])).toBe(1);

    expect((await row(live.id))?.status).toBe('PROCESSING');
    expect((await row(orphan.id))?.status).toBe('FAILED');
  });

  it('sweeps with no exclusions, as before', async () => {
    const { id } = await claimedJob();
    backdate(id, 11);

    expect(await repo.resetStuckJobs(10)).toBe(1);
    expect((await row(id))?.status).toBe('FAILED');
  });
});

describe('completion compares and sets on the claimed attempt', () => {
  it('a stale attempt cannot complete a re-claimed row', async () => {
    const { id, attempts } = await claimedJob();
    backdate(id, 11);
    await repo.resetStuckJobs(10); // swept: FAILED, retryable
    mockDb.prepare('UPDATE background_jobs SET scheduledAt = ? WHERE id = ?').run(new Date(Date.now() - 1000).toISOString(), id);
    const second = await repo.claimNextJob();
    expect(second?.id).toBe(id);
    expect(second?.attempts).toBe(attempts + 1);

    expect(await repo.markCompleted(id, attempts)).toBeNull();
    expect(await repo.markFailed(id, 'stale', attempts)).toBeNull();

    const after = await row(id);
    expect(after?.status).toBe('PROCESSING');
    expect(after?.attempts).toBe(attempts + 1);
    expect(after?.lastError).toBe('Timed out after 10 minutes');

    expect((await repo.markCompleted(id, attempts + 1))?.status).toBe('COMPLETED');
  });

  it("a retry that succeeds clears the earlier attempt's error (#994)", async () => {
    const { id, attempts } = await claimedJob();
    await repo.markFailed(id, 'Quilltap shut down before the job finished', attempts);
    mockDb.prepare('UPDATE background_jobs SET scheduledAt = ? WHERE id = ?').run(new Date(Date.now() - 1000).toISOString(), id);
    const second = await repo.claimNextJob();
    expect(second?.id).toBe(id);

    // A stale attempt's completion leaves the error where it is.
    expect(await repo.markCompleted(id, attempts)).toBeNull();
    expect((await row(id))?.lastError).toBe('Quilltap shut down before the job finished');

    const completed = await repo.markCompleted(id, second!.attempts);
    expect(completed?.status).toBe('COMPLETED');
    // A null column reads back as an absent field.
    expect(completed?.lastError).toBeUndefined();
    expect((await row(id))?.lastError).toBeUndefined();
  });

  it('refuses to complete or fail a row that is no longer PROCESSING', async () => {
    const { id, attempts } = await claimedJob();
    expect((await repo.markCompleted(id, attempts))?.status).toBe('COMPLETED');

    expect(await repo.markCompleted(id, attempts)).toBeNull();
    expect(await repo.markFailed(id, 'late', attempts)).toBeNull();
    expect((await row(id))?.status).toBe('COMPLETED');
  });

  it('logs a removed row\'s late outcome at debug, and a stale attempt at warn (#459)', async () => {
    const { logger } = jest.requireMock('@/lib/logger') as { logger: { debug: jest.Mock; warn: jest.Mock } };

    // A full re-index deletes running embedding jobs; their late outcome is expected.
    const removed = await claimedJob();
    mockDb.prepare('DELETE FROM background_jobs WHERE id = ?').run(removed.id);
    logger.warn.mockClear();
    expect(await repo.markCompleted(removed.id, removed.attempts)).toBeNull();
    expect(await repo.markFailed(removed.id, 'late', removed.attempts)).toBeNull();
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalledWith(expect.stringContaining('removed while it ran'), expect.objectContaining({ jobId: removed.id }));

    // A row still there on another status is a genuinely stale claim.
    const done = await claimedJob();
    await repo.markCompleted(done.id, done.attempts);
    logger.warn.mockClear();
    expect(await repo.markCompleted(done.id, done.attempts)).toBeNull();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('not PROCESSING on the claimed attempt'),
      expect.objectContaining({ jobId: done.id, status: 'COMPLETED' }),
    );
  });

  it('markFailed on the claimed attempt still schedules a retry', async () => {
    const { id, attempts } = await claimedJob();

    const failed = await repo.markFailed(id, 'boom', attempts);

    expect(failed?.status).toBe('FAILED');
    expect(failed?.lastError).toBe('boom');
  });
});

describe('returnToQueue (a development restart of the job child)', () => {
  it('puts a job in flight back in the queue with its attempt count unchanged and nothing failed', async () => {
    const before = await enqueueTitleUpdate({ chatId: 'chat-return', connectionProfileId: PROFILE, currentInterchange: 2 });
    const queued = await row(before);
    const claimed = await repo.claimNextJob();
    expect(claimed?.attempts).toBe(queued!.attempts + 1);

    const returned = await repo.returnToQueue(claimed!.id, claimed!.attempts);

    expect(returned?.status).toBe('PENDING');
    expect(returned?.attempts).toBe(queued!.attempts);
    expect(returned?.lastError ?? null).toBe(queued!.lastError ?? null);
    const again = await repo.claimNextJob();
    expect(again?.id).toBe(before);
    expect(again?.attempts).toBe(claimed!.attempts);
  });

  it('never marks a job on its last attempt DEAD', async () => {
    const { id, attempts } = await claimedJob();
    mockDb.prepare('UPDATE background_jobs SET maxAttempts = ? WHERE id = ?').run(attempts, id);

    const returned = await repo.returnToQueue(id, attempts);

    expect(returned?.status).toBe('PENDING');
    expect(returned?.attempts).toBe(attempts - 1);
    expect((await repo.claimNextJob())?.id).toBe(id);
  });

  it('refuses a stale attempt or a row that is no longer PROCESSING', async () => {
    const { id, attempts } = await claimedJob();
    expect(await repo.returnToQueue(id, attempts + 1)).toBeNull();
    expect((await repo.markCompleted(id, attempts))?.status).toBe('COMPLETED');
    expect(await repo.returnToQueue(id, attempts)).toBeNull();
    expect((await row(id))?.status).toBe('COMPLETED');
  });
});
