/**
 * @jest-environment node
 *
 * Held avatar refreshes (#598) against a real in-memory SQLite database: the
 * real enqueue, release and cancel helpers write the rows, and the real
 * repository SQL claims, counts and sweeps them. Same harness as
 * job-lanes-real-sqlite.test.ts.
 *
 * A job held for its chat's next turn has the status HELD and an ordinary
 * `scheduledAt`. Nothing claims it, counts it as work in progress, reaps it or
 * resets it; a release moves it to PENDING, and only then is it claimed.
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
import {
  cancelHeldAvatarRefreshes,
  enqueueCharacterAvatarGeneration,
  enqueueTitleUpdate,
  normalizeJobPriorities,
  releaseHeldAvatarRefreshes,
} from '@/lib/background-jobs/queue-service';
import { isHeldForNextTurn } from '@/lib/schemas/job.types';

// The jest moduleNameMapper mocks bare `better-sqlite3`; require the real
// binding by absolute path so this suite runs actual SQL.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const PROFILE = '22222222-2222-4222-8222-222222222222';
const CHAT = 'chat-tea-room';
const OTHER_CHAT = 'chat-observatory';

let repo: BackgroundJobsRepository;

beforeEach(() => {
  mockDb = new Database(':memory:');
  mockSchemas.clear();
  repo = new BackgroundJobsRepository();
  mockRepo = repo;
});

afterEach(() => mockDb.close());

const avatar = (overrides: Record<string, unknown> = {}) => ({
  chatId: CHAT,
  characterId: 'char-wilhelmina',
  imageProfileId: PROFILE,
  ...overrides,
});

async function holdRefresh(overrides: Record<string, unknown> = {}): Promise<string> {
  const { jobId } = await enqueueCharacterAvatarGeneration({ ...avatar(overrides), awaitingTurn: true });
  return jobId;
}

/** Put the row's scheduledAt (and createdAt) far in the past: age must not make it claimable. */
function ageRow(id: string): void {
  mockDb.prepare('UPDATE background_jobs SET scheduledAt = ?, createdAt = ? WHERE id = ?')
    .run('2001-01-01T00:00:00.000Z', '2001-01-01T00:00:00.000Z', id);
}

async function claimAll(): Promise<string[]> {
  const ids: string[] = [];
  for (;;) {
    const job = await repo.claimNextJob();
    if (!job) return ids;
    ids.push(job.id);
  }
}

const statusOf = async (id: string) => (await repo.findById(id))?.status;

describe('a held refresh is written HELD', () => {
  it('has the HELD status and an ordinary scheduledAt', async () => {
    const before = new Date().toISOString();
    const id = await holdRefresh();
    const row = await repo.findById(id);

    expect(row?.status).toBe('HELD');
    expect(row!.scheduledAt >= before && row!.scheduledAt <= new Date().toISOString()).toBe(true);
    expect(row?.payload).toEqual(expect.objectContaining({ awaitingTurn: true }));
    expect(isHeldForNextTurn(row!)).toBe(true);
  });

  it('is never claimed, however old its scheduledAt', async () => {
    const id = await holdRefresh();
    ageRow(id);

    expect(await repo.claimNextJob()).toBeNull();
    expect(await statusOf(id)).toBe('HELD');
  });

  it('does not arm the wake-up timer', async () => {
    ageRow(await holdRefresh());
    expect(await repo.findNextScheduledAt()).toBeNull();
  });

  it('is left out of the counts by kind and by type, and counted as held in the stats', async () => {
    await holdRefresh();
    await holdRefresh({ characterId: 'char-barnaby' });

    expect((await repo.getActiveCountsByKind()).image).toBe(0);
    expect(await repo.getActiveCountsByType()).toEqual({});
    expect(await repo.getStats()).toEqual(expect.objectContaining({ pending: 0, held: 2 }));

    // A manual regenerate is work in progress, and is counted.
    await enqueueCharacterAvatarGeneration(avatar({ force: true }));
    expect((await repo.getActiveCountsByKind()).image).toBe(1);
    expect(await repo.getActiveCountsByType()).toEqual({ CHARACTER_AVATAR_GENERATION: 1 });
  });
});

describe('dedup', () => {
  it('a second held refresh for the same character collapses into the first', async () => {
    const first = await holdRefresh();
    const second = await enqueueCharacterAvatarGeneration({ ...avatar(), awaitingTurn: true });

    expect(second).toEqual({ jobId: first, isNew: false });
    expect((await repo.getStats()).held).toBe(1);
  });

  it('another character, or the same character in another chat, gets its own held job', async () => {
    const first = await holdRefresh();
    const other = await holdRefresh({ characterId: 'char-barnaby' });
    const elsewhere = await holdRefresh({ chatId: OTHER_CHAT });

    expect(new Set([first, other, elsewhere]).size).toBe(3);
  });

  it('a manual regenerate is never absorbed by the held job, and runs at once', async () => {
    const held = await holdRefresh();
    const manual = await enqueueCharacterAvatarGeneration(avatar({ force: true }));

    expect(manual.isNew).toBe(true);
    expect(manual.jobId).not.toBe(held);
    expect(await claimAll()).toEqual([manual.jobId]);
    expect(await statusOf(held)).toBe('HELD');
  });

  it('a held refresh is never absorbed by a PENDING job (a released one included)', async () => {
    const released = await holdRefresh();
    await releaseHeldAvatarRefreshes(CHAT);
    expect(await statusOf(released)).toBe('PENDING');

    const next = await enqueueCharacterAvatarGeneration({ ...avatar(), awaitingTurn: true });

    expect(next.isNew).toBe(true);
    expect(await statusOf(next.jobId)).toBe('HELD');
  });
});

describe('release', () => {
  it("moves the chat's held jobs to PENDING, scheduled now, and they are then claimed", async () => {
    const a = await holdRefresh();
    const b = await holdRefresh({ characterId: 'char-barnaby' });
    const elsewhere = await holdRefresh({ chatId: OTHER_CHAT });
    ageRow(a);

    const before = new Date().toISOString();
    expect(await releaseHeldAvatarRefreshes(CHAT)).toBe(2);

    for (const id of [a, b]) {
      const row = await repo.findById(id);
      expect(row?.status).toBe('PENDING');
      expect(row!.scheduledAt >= before).toBe(true);
    }
    expect(await statusOf(elsewhere)).toBe('HELD');
    expect((await claimAll()).sort()).toEqual([a, b].sort());
    expect(await statusOf(elsewhere)).toBe('HELD');
  });

  it('releases nothing twice', async () => {
    await holdRefresh();
    expect(await releaseHeldAvatarRefreshes(CHAT)).toBe(1);
    expect(await releaseHeldAvatarRefreshes(CHAT)).toBe(0);
  });

  it('never revives a job cancelled since it was read', async () => {
    const id = await holdRefresh();
    await repo.cancel(id);

    expect(await repo.markReleasedFromHold(id)).toBe(false);
    expect(await statusOf(id)).toBe('DEAD');
  });
});

describe('cancel', () => {
  it("cancels the chat's held jobs when the chat is deleted, and nothing else", async () => {
    const held = await holdRefresh();
    const elsewhere = await holdRefresh({ chatId: OTHER_CHAT });
    const manual = (await enqueueCharacterAvatarGeneration(avatar({ force: true }))).jobId;

    expect(await cancelHeldAvatarRefreshes(CHAT)).toBe(1);

    const row = await repo.findById(held);
    expect(row?.status).toBe('DEAD');
    expect(row?.completedAt).toBeTruthy();
    expect(await statusOf(elsewhere)).toBe('HELD');
    expect(await statusOf(manual)).toBe('PENDING');
  });

  it('the generic cancel accepts a HELD job', async () => {
    const id = await holdRefresh();
    expect(await repo.cancel(id)).toBe(true);
    expect(await statusOf(id)).toBe('DEAD');
  });
});

describe('a held job is untouched by the sweeps and survives a restart', () => {
  it('is not reset as orphaned or stuck, reaped, or paused', async () => {
    const id = await holdRefresh();
    ageRow(id);

    expect(await repo.resetAllProcessingJobs()).toBe(0);
    expect(await repo.resetStuckJobs(0)).toBe(0);
    expect(await repo.cleanupOldJobsByStatus(new Date(), new Date())).toEqual({ completed: 0, dead: 0 });
    expect(await repo.pause(id)).toBeNull();

    expect(await statusOf(id)).toBe('HELD');
  });

  it('is re-ranked to its lane like any queued row, and stays HELD', async () => {
    const id = await holdRefresh();
    mockDb.prepare('UPDATE background_jobs SET priority = 0 WHERE id = ?').run(id);
    const title = await enqueueTitleUpdate({ chatId: CHAT, connectionProfileId: PROFILE, currentInterchange: 2 });

    expect(await normalizeJobPriorities()).toBe(1);

    const row = await repo.findById(id);
    expect(row?.priority).toBe(400);
    expect(row?.status).toBe('HELD');
    expect(await claimAll()).toEqual([title]);
  });
});
