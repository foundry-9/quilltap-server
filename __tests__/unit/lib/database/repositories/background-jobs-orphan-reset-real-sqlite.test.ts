/**
 * Jobs left PROCESSING by a server that ended without its shutdown, against a
 * real in-memory SQLite database, the real claim SQL and the real dispatcher:
 *
 *   - the next start hands each one back to the queue with one attempt used;
 *   - one that was on its last attempt is DEAD, so a job that brings the
 *     server down each time it runs stops being tried;
 *   - the reset is over before the dispatcher claims anything, so it never
 *     takes a job of this run for an orphan of the last.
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

jest.mock('@/lib/background-jobs/host/processor-host', () => ({ sendToChild: jest.fn(() => true), notifyChild: jest.fn() }));
jest.mock('@/lib/instance-settings', () => ({ getMaxConcurrentJobs: jest.fn(async () => 4) }));

import { BackgroundJobsRepository } from '@/lib/database/repositories/background-jobs.repository';
import { startDispatcher, stopDispatcher, dispatcherWake } from '@/lib/background-jobs/host/job-dispatcher';
import { sendToChild } from '@/lib/background-jobs/host/processor-host';
import { enqueueTitleUpdate } from '@/lib/background-jobs/queue-service';

// The jest moduleNameMapper mocks bare `better-sqlite3`; require the real
// binding by absolute path so this suite runs actual SQL.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const PROFILE = '22222222-2222-4222-8222-222222222222';

let repo: BackgroundJobsRepository;

beforeEach(() => {
  jest.clearAllMocks();
  mockDb = new Database(':memory:');
  mockSchemas.clear();
  repo = new BackgroundJobsRepository();
  mockRepo = repo;
  globalThis.__quilltapJobDispatcher = undefined;
});

afterEach(() => {
  stopDispatcher();
  globalThis.__quilltapJobDispatcher = undefined;
  mockDb.close();
});

const queue = (chatId: string) => enqueueTitleUpdate({ chatId, connectionProfileId: PROFILE, currentInterchange: 2 });

/** The retry's delay has passed. */
const makeDue = (id: string) =>
  mockDb.prepare('UPDATE background_jobs SET scheduledAt = ? WHERE id = ?').run(new Date(Date.now() - 1000).toISOString(), id);

describe('resetAllProcessingJobs', () => {
  it('hands an unfinished job back with one attempt used, and it is claimed again', async () => {
    const id = await queue('chat-a');
    const first = await repo.claimNextJob();
    expect(first?.attempts).toBe(1);

    expect(await repo.resetAllProcessingJobs()).toBe(1);

    const row = await repo.findById(id);
    expect(row?.status).toBe('FAILED');
    expect(row?.attempts).toBe(1);
    expect(row?.lastError).toBe('Quilltap stopped before the job finished');
    expect(row?.completedAt ?? null).toBeNull();
    // After the same delay as any other failed attempt.
    expect(await repo.claimNextJob()).toBeNull();
    makeDue(id);
    const again = await repo.claimNextJob();
    expect(again?.id).toBe(id);
    expect(again?.attempts).toBe(2);
  });

  it('gives up a job that ends the server every time it runs, when its attempts are gone', async () => {
    const id = await queue('chat-a');
    const maxAttempts = (await repo.findById(id))!.maxAttempts;

    let runs = 0;
    while (runs <= maxAttempts) {
      makeDue(id);
      if (!(await repo.claimNextJob())) break;
      runs++;
      await repo.resetAllProcessingJobs();
    }

    expect(runs).toBe(maxAttempts);
    const row = await repo.findById(id);
    expect(row?.status).toBe('DEAD');
    expect(row?.completedAt).toEqual(expect.any(String));
  });

  it('touches nothing that was not running', async () => {
    const waiting = await queue('chat-a');

    expect(await repo.resetAllProcessingJobs()).toBe(0);

    expect((await repo.findById(waiting))?.status).toBe('PENDING');
    expect((await repo.findById(waiting))?.attempts).toBe(0);
  });
});

describe('the dispatcher\'s first start', () => {
  it('hands back the last run\'s jobs before it claims, and leaves what it claims alone', async () => {
    const orphan = await queue('chat-a');
    expect((await repo.claimNextJob())?.id).toBe(orphan);
    const waiting = await queue('chat-b');

    let resetDone = false;
    const reset = repo.resetAllProcessingJobs.bind(repo);
    jest.spyOn(repo, 'resetAllProcessingJobs').mockImplementation(async () => {
      // A slow disk: the first claim is asked for long before this is over.
      await new Promise((resolve) => setTimeout(resolve, 100));
      const count = await reset();
      resetDone = true;
      return count;
    });
    const claimedAfterReset: boolean[] = [];
    const claim = repo.claimNextJob.bind(repo);
    jest.spyOn(repo, 'claimNextJob').mockImplementation(async () => {
      claimedAfterReset.push(resetDone);
      return claim();
    });

    startDispatcher();
    dispatcherWake();
    while (jest.mocked(sendToChild).mock.calls.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));

    expect(claimedAfterReset).not.toContain(false);
    expect((await repo.findById(orphan))?.status).toBe('FAILED');
    expect((await repo.findById(waiting))?.status).toBe('PROCESSING');
  });
});
