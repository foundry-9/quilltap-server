/**
 * Job lanes (jobs 4.15) against a real in-memory SQLite database: the real
 * enqueue helpers stamp the rows, and the real `claimNextJob` SQL decides the
 * order. Same harness as queue-and-translator-real-sqlite.test.ts.
 *
 *   - Titles and story backgrounds are claimed ahead of a memory backlog
 *     queued before them; a rebuild comes last.
 *   - A room turn and a live extraction share a lane and interleave by age.
 *   - `normalizeJobPriorities` re-ranks an older build's rows and leaves
 *     everything else alone.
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
  enqueueAutonomousRoomTurn,
  enqueueContextSummary,
  enqueueMemoryExtraction,
  enqueueMemoryRegenerateChat,
  enqueueStoryBackgroundGeneration,
  enqueueTitleUpdate,
  normalizeJobPriorities,
} from '@/lib/background-jobs/queue-service';

// The jest moduleNameMapper mocks bare `better-sqlite3`; require the real
// binding by absolute path so this suite runs actual SQL.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const USER = '11111111-1111-4111-8111-111111111111';
const PROFILE = '22222222-2222-4222-8222-222222222222';

let repo: BackgroundJobsRepository;
let tick: number;

beforeEach(() => {
  mockDb = new Database(':memory:');
  mockSchemas.clear();
  repo = new BackgroundJobsRepository();
  mockRepo = repo;
  tick = 0;
});

afterEach(() => mockDb.close());

/** Give a job its own `createdAt`, a second after the last one stamped: enqueue order is age order. */
function stamp(id: string): string {
  const createdAt = new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)).toISOString();
  mockDb.prepare('UPDATE background_jobs SET createdAt = ? WHERE id = ?').run(createdAt, id);
  return id;
}

async function claimAll(): Promise<string[]> {
  const ids: string[] = [];
  for (;;) {
    const job = await repo.claimNextJob();
    if (!job) return ids;
    ids.push(job.id);
  }
}

function legacyRow(overrides: Record<string, unknown>) {
  const now = new Date().toISOString();
  return repo.create({
    userId: USER,
    type: 'TITLE_UPDATE',
    status: 'PENDING',
    payload: { chatId: 'c1' },
    priority: 0,
    attempts: 0,
    maxAttempts: 3,
    lastError: null,
    scheduledAt: now,
    startedAt: null,
    completedAt: null,
    ...overrides,
  } as Parameters<BackgroundJobsRepository['create']>[0]);
}

describe('claim order follows the lanes', () => {
  it('a title and a story background jump a memory backlog; a rebuild runs last', async () => {
    const extractions: string[] = [];
    for (let i = 0; i < 10; i++) {
      extractions.push(stamp(await enqueueMemoryExtraction({
        chatId: 'busy-chat',
        turnOpenerMessageId: `opener-${i}`,
        connectionProfileId: PROFILE,
      })));
    }
    const title = stamp(await enqueueTitleUpdate({ chatId: 'new-chat', connectionProfileId: PROFILE, currentInterchange: 2 }));
    const background = stamp((await enqueueStoryBackgroundGeneration({ chatId: 'new-chat', imageProfileId: PROFILE, characterIds: [] })).jobId);
    const regenerate = stamp(await enqueueMemoryRegenerateChat({ chatId: 'old-chat', connectionProfileId: PROFILE }));

    expect(await claimAll()).toEqual([title, background, ...extractions, regenerate]);
  });

  it('a rebuild queued first still waits for live extraction queued after it', async () => {
    const backfill = stamp(await enqueueMemoryExtraction({
      chatId: 'old-chat',
      turnOpenerMessageId: 'old-opener',
      connectionProfileId: PROFILE,
      backfill: true,
    }));
    const live = stamp(await enqueueMemoryExtraction({
      chatId: 'live-chat',
      turnOpenerMessageId: 'live-opener',
      connectionProfileId: PROFILE,
    }));

    expect(await claimAll()).toEqual([live, backfill]);
  });

  it('a room turn and a live extraction share a lane and interleave by age', async () => {
    const turnA = stamp(await enqueueAutonomousRoomTurn({ chatId: 'room', runId: 'run-1' }));
    const extractA = stamp(await enqueueMemoryExtraction({ chatId: 'salon', turnOpenerMessageId: 'a', connectionProfileId: PROFILE }));
    const turnB = stamp(await enqueueAutonomousRoomTurn({ chatId: 'room', runId: 'run-1' }));
    const extractB = stamp(await enqueueMemoryExtraction({ chatId: 'salon', turnOpenerMessageId: 'b', connectionProfileId: PROFILE }));

    expect(await claimAll()).toEqual([turnA, extractA, turnB, extractB]);
  });

  it('a failed job returns to its own lane', async () => {
    const title = await enqueueTitleUpdate({ chatId: 'new-chat', connectionProfileId: PROFILE, currentInterchange: 2 });
    expect((await repo.claimNextJob())?.id).toBe(title);
    await repo.markFailed(title, 'transient');
    expect((await repo.findById(title))?.priority).toBe(400);
  });
});

describe('a request absorbed by a waiting job in a lower lane (#1010)', () => {
  const summary = { chatId: 'quiet-chat', connectionProfileId: PROFILE, forceRegenerate: false };
  const rows = () => mockDb.prepare("SELECT id, priority FROM background_jobs WHERE type = 'CONTEXT_SUMMARY'").all();

  it('raises that job, so the claimer takes it ahead of older work', async () => {
    const older = stamp(await enqueueMemoryRegenerateChat({ chatId: 'old-chat', connectionProfileId: PROFILE }));
    const live = stamp(await enqueueMemoryExtraction({ chatId: 'busy', turnOpenerMessageId: 'u1', connectionProfileId: PROFILE }));
    const scanned = stamp(await enqueueContextSummary(summary, { lane: 'backfill' }));

    expect(await enqueueContextSummary(summary)).toBe(scanned);
    expect(rows()).toEqual([{ id: scanned, priority: 400 }]);
    expect(await claimAll()).toEqual([scanned, live, older]);
  });

  it('never lowers it when the lower lane asks second', async () => {
    const asked = await enqueueContextSummary(summary);
    expect(await enqueueContextSummary(summary, { lane: 'backfill' })).toBe(asked);
    expect(rows()).toEqual([{ id: asked, priority: 400 }]);
  });

  it('updateQueuedPriority leaves a claimed job, and one that ranks as high, as they are', async () => {
    const held = await legacyRow({ status: 'HELD', priority: 100 });
    expect(await repo.updateQueuedPriority(held.id, 'HELD', 300)).toBe(true);
    expect(await repo.updateQueuedPriority(held.id, 'HELD', 300)).toBe(false);
    expect(await repo.updateQueuedPriority(held.id, 'HELD', 200)).toBe(false);
    const running = await legacyRow({ status: 'PROCESSING', priority: 100 });
    expect(await repo.updateQueuedPriority(running.id, 'PENDING', 400)).toBe(false);
    expect((await repo.findById(held.id))?.priority).toBe(300);
    expect((await repo.findById(running.id))?.priority).toBe(100);
  });
});

it('makeDueNow lets a job queued for later be claimed, and leaves one paused meanwhile', async () => {
  const later = new Date(Date.now() + 3_600_000).toISOString();
  const waiting = await legacyRow({ status: 'PENDING', priority: 100, scheduledAt: later });
  const paused = await legacyRow({ status: 'PAUSED', priority: 100, scheduledAt: later });
  expect(await claimAll()).toEqual([]);
  expect(await repo.makeDueNow(waiting.id)).toBe(true);
  expect(await repo.makeDueNow(paused.id)).toBe(false);
  expect(await claimAll()).toEqual([waiting.id]);
  expect(await repo.findById(paused.id)).toMatchObject({ status: 'PAUSED', scheduledAt: later });
});

describe('a rewritten line whose turn has a waiting job (#1009)', () => {
  it('leaves one job that reads the turn whole, in the live lane', async () => {
    const turn = { chatId: 'salon', turnOpenerMessageId: 'u1', extractionAnchorMessageId: null, connectionProfileId: PROFILE };
    const waiting = await enqueueMemoryExtraction(turn);
    const reread = { ...turn, backfill: true, reread: { messageIds: ['a1'], reason: 'message-edit' as const } };
    expect(await enqueueMemoryExtraction(reread)).toBe(waiting);
    expect(await claimAll()).toEqual([waiting]);
    expect(await repo.findById(waiting)).toMatchObject({ payload: reread, priority: 200 });
  });
});

describe('normalizeJobPriorities', () => {
  it("re-ranks an older build's queued rows and nothing else", async () => {
    const pendingTitle = await legacyRow({ priority: 0 });
    const failedBackground = await legacyRow({ type: 'STORY_BACKGROUND_GENERATION', status: 'FAILED', priority: -1, attempts: 1 });
    const pausedTurn = await legacyRow({ type: 'AUTONOMOUS_ROOM_TURN', status: 'PAUSED', priority: 0 });
    const memoryEmbedding = await legacyRow({ type: 'EMBEDDING_GENERATE', payload: { entityType: 'MEMORY', entityId: 'm1' }, priority: 10 });
    const chunkEmbedding = await legacyRow({ type: 'EMBEDDING_GENERATE', payload: { entityType: 'CONVERSATION_CHUNK', entityId: 'c1' }, priority: 10 });
    const scanClassification = await legacyRow({ type: 'CHAT_DANGER_CLASSIFICATION', priority: -2 });

    // Already on a lane value, one of them by override: never undone.
    const demotedTitle = await legacyRow({ priority: 100 });
    const onLane = await legacyRow({ type: 'MEMORY_MAINTENANCE', payload: { characterId: 'x' }, priority: 100 });

    // Not queued: left as they are.
    const processing = await legacyRow({ status: 'PROCESSING', priority: 0 });
    const completed = await legacyRow({ status: 'COMPLETED', priority: 0 });
    const dead = await legacyRow({ status: 'DEAD', priority: -1 });

    expect(await normalizeJobPriorities()).toBe(6);

    const priorityOf = async (job: { id: string }) => (await repo.findById(job.id))?.priority;
    expect(await priorityOf(pendingTitle)).toBe(400);
    expect(await priorityOf(failedBackground)).toBe(400);
    expect(await priorityOf(pausedTurn)).toBe(200);
    expect(await priorityOf(memoryEmbedding)).toBe(100);
    expect(await priorityOf(chunkEmbedding)).toBe(300);
    // A legacy row cannot carry an override: it takes its type's default.
    expect(await priorityOf(scanClassification)).toBe(400);

    expect(await priorityOf(demotedTitle)).toBe(100);
    expect(await priorityOf(onLane)).toBe(100);
    expect(await priorityOf(processing)).toBe(0);
    expect(await priorityOf(completed)).toBe(0);
    expect(await priorityOf(dead)).toBe(-1);

    // A second pass finds nothing.
    expect(await normalizeJobPriorities()).toBe(0);
  });

  it('skips a row whose type this build no longer knows, without error', async () => {
    const stale = await legacyRow({ priority: 0 });
    mockDb.prepare('UPDATE background_jobs SET type = ? WHERE id = ?').run('A_RETIRED_TYPE', stale.id);
    const title = await legacyRow({ priority: 0 });

    expect(await normalizeJobPriorities()).toBe(1);
    expect((await repo.findById(title.id))?.priority).toBe(400);
    const row = mockDb.prepare('SELECT priority FROM background_jobs WHERE id = ?').get(stale.id) as { priority: number };
    expect(row.priority).toBe(0);
  });
});
