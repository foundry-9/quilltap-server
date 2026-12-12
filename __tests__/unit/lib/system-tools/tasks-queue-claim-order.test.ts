/**
 * @jest-environment node
 *
 * The Tasks Queue lists jobs in the order they will run (jobs 4.15 §7):
 * running first, then claimable jobs as the claimer takes them (lane, then
 * oldest), then jobs not yet claimable by when they are scheduled, and last
 * the jobs HELD for their chat's next turn (#598).
 */

import { handleTasksQueue, sortInClaimOrder } from '@/lib/system-tools/tasks-queue';
import type { NextRequest } from 'next/server';
import type { RequestContext } from '@/lib/api/middleware';
import type { BackgroundJob } from '@/lib/schemas/types';

jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() };
  mock.child.mockReturnValue(mock);
  return { logger: mock };
});

jest.mock('@/lib/background-jobs/processor', () => ({
  startProcessor: jest.fn(),
  stopProcessor: jest.fn(),
  getProcessorStatus: jest.fn(),
  wakeProcessor: jest.fn(),
}));

jest.mock('@/lib/instance-settings', () => ({
  getMaxConcurrentJobs: jest.fn(),
  setMaxConcurrentJobs: jest.fn(),
}));

const NOW = '2026-06-01T12:00:00.000Z';

function job(id: string, overrides: Partial<BackgroundJob> = {}): BackgroundJob {
  return {
    id,
    status: 'PENDING',
    priority: 200,
    scheduledAt: '2026-06-01T11:00:00.000Z',
    createdAt: '2026-06-01T11:00:00.000Z',
    payload: {},
    ...overrides,
  } as BackgroundJob;
}

it('lists running jobs, then claimable jobs by lane and age, then the rest by schedule, then held jobs', () => {
  const jobs = [
    // HELD with an ordinary, past scheduledAt: still never claimable.
    job('held', { priority: 400, status: 'HELD', scheduledAt: '2026-06-01T08:00:00.000Z', createdAt: '2026-06-01T08:00:00.000Z' }),
    job('paused', { priority: 400, status: 'PAUSED' }),
    job('old-memory', { priority: 200, createdAt: '2026-06-01T10:00:00.000Z' }),
    job('backoff', { priority: 400, status: 'FAILED', scheduledAt: '2026-06-01T12:05:00.000Z' }),
    job('new-memory', { priority: 200, createdAt: '2026-06-01T10:30:00.000Z' }),
    job('rebuild', { priority: 100, createdAt: '2026-06-01T09:00:00.000Z' }),
    // Rescheduled late but created early: the claimer goes by createdAt.
    job('title', { priority: 400, createdAt: '2026-06-01T11:59:00.000Z', scheduledAt: '2026-06-01T11:59:30.000Z' }),
    job('retry-ready', { priority: 400, status: 'FAILED', createdAt: '2026-06-01T11:00:00.000Z' }),
    job('running', { priority: 100, status: 'PROCESSING' }),
  ];

  sortInClaimOrder(jobs, NOW);

  expect(jobs.map(j => j.id)).toEqual([
    'running',
    'retry-ready',
    'title',
    'old-memory',
    'new-memory',
    'rebuild',
    'paused',
    'backoff',
    'held',
  ]);
});

// The Active Jobs tile counts from the queue stats, not from the job list,
// which is a window of 100 rows per status. A fresh instance's first embedding
// reindex queues ~180 jobs; the tile read 104 while the row below it said 177.
it('counts every active job in activeTotal, not just the capped list', async () => {
  const pending = Array.from({ length: 100 }, (_, i) => job(`p${i}`));
  const processing = Array.from({ length: 4 }, (_, i) => job(`r${i}`, { status: 'PROCESSING' }));
  const failed = [
    job('retryable', { status: 'FAILED', attempts: 1, maxAttempts: 3 }),
    job('spent', { status: 'FAILED', attempts: 3, maxAttempts: 3 }),
  ];
  const byStatus: Record<string, BackgroundJob[]> = { PENDING: pending, PROCESSING: processing, FAILED: failed, PAUSED: [], HELD: [] };
  const repos = {
    backgroundJobs: {
      getStats: jest.fn().mockResolvedValue({ pending: 173, processing: 4, completed: 263, failed: 2, dead: 0, paused: 1, held: 2 }),
      findWindow: jest.fn(async (status: string) => byStatus[status] ?? []),
      countRetryableFailed: jest.fn().mockResolvedValue(1),
    },
    characters: { findById: jest.fn() },
  };
  const context = { user: { id: 'u1' }, repos } as unknown as RequestContext;

  const response = await handleTasksQueue({} as NextRequest, context);
  const body = await response.json();

  // 173 pending + 4 processing + 1 paused + 2 held + 1 retryable failure
  expect(body.stats.activeTotal).toBe(181);
  expect(body.stats.held).toBe(2);
});

// #598: a held avatar refresh is its own status, listed as waiting for the
// next turn, after everything the claimer could take.
it('lists a HELD job as waiting for the next turn, after the claimable work', async () => {
  const held = job('held-avatar', {
    type: 'CHARACTER_AVATAR_GENERATION',
    status: 'HELD',
    priority: 400,
    scheduledAt: '2026-06-01T08:00:00.000Z',
    createdAt: '2026-06-01T08:00:00.000Z',
    payload: { chatId: 'chat-1', characterId: 'char-1', awaitingTurn: true },
  });
  const pending = job('title', { type: 'TITLE_UPDATE', priority: 400 });
  const byStatus: Record<string, BackgroundJob[]> = { PENDING: [pending], HELD: [held] };
  const repos = {
    backgroundJobs: {
      getStats: jest.fn().mockResolvedValue({ pending: 1, processing: 0, completed: 0, failed: 0, dead: 0, paused: 0, held: 1 }),
      findWindow: jest.fn(async (status: string) => byStatus[status] ?? []),
      countRetryableFailed: jest.fn().mockResolvedValue(0),
    },
    characters: { findById: jest.fn().mockResolvedValue({ name: 'Wilhelmina Fogg' }) },
  };
  const context = { user: { id: 'u1' }, repos } as unknown as RequestContext;

  const body = await (await handleTasksQueue({} as NextRequest, context)).json();

  expect(repos.backgroundJobs.findWindow).toHaveBeenCalledWith('HELD', expect.anything());
  expect(body.jobs.map((j: { id: string }) => j.id)).toEqual(['title', 'held-avatar']);
  expect(body.jobs[1]).toEqual(expect.objectContaining({ status: 'HELD', awaitingTurn: true, characterName: 'Wilhelmina Fogg' }));
  expect(body.jobs[0].awaitingTurn).toBe(false);
  expect(body.stats.pending).toBe(1);
  expect(body.stats.activeTotal).toBe(2);
});

// #648: an embedding job held for its profile's API key is listed as waiting
// for a key, not for a turn, with the other held jobs at the end.
it('lists an embedding job held for an API key as waiting for a key', async () => {
  const heldEmbed = job('held-embed', {
    type: 'EMBEDDING_GENERATE',
    status: 'HELD',
    priority: 100,
    payload: { entityType: 'HELP_DOC', entityId: 'doc-1', profileId: 'p-1' },
  });
  const pending = job('title', { type: 'TITLE_UPDATE', priority: 400 });
  const byStatus: Record<string, BackgroundJob[]> = { PENDING: [pending], HELD: [heldEmbed] };
  const repos = {
    backgroundJobs: {
      getStats: jest.fn().mockResolvedValue({ pending: 1, processing: 0, completed: 0, failed: 0, dead: 0, paused: 0, held: 1 }),
      findWindow: jest.fn(async (status: string) => byStatus[status] ?? []),
      countRetryableFailed: jest.fn().mockResolvedValue(0),
    },
    characters: { findById: jest.fn() },
  };
  const context = { user: { id: 'u1' }, repos } as unknown as RequestContext;

  const body = await (await handleTasksQueue({} as NextRequest, context)).json();

  expect(body.jobs.map((j: { id: string }) => j.id)).toEqual(['title', 'held-embed']);
  expect(body.jobs[1]).toEqual(expect.objectContaining({ status: 'HELD', awaitingKey: true, awaitingTurn: false }));
  expect(body.jobs[0].awaitingKey).toBe(false);
});
