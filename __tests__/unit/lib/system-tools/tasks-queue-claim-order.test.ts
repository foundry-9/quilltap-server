/**
 * @jest-environment node
 *
 * The Tasks Queue lists jobs in the order they will run (jobs 4.15 §7):
 * running first, then claimable jobs as the claimer takes them (lane, then
 * oldest), then jobs not yet claimable by when they are scheduled.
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

function job(id: string, overrides: Partial<BackgroundJob>): BackgroundJob {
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

it('lists running jobs, then claimable jobs by lane and age, then the rest by schedule', () => {
  const jobs = [
    job('held', { priority: 400, scheduledAt: '9999-12-31T23:59:59.999Z' }),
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
  const pending = Array.from({ length: 100 }, (_, i) => job(`p${i}`, { userId: 'u1' }));
  const processing = Array.from({ length: 4 }, (_, i) => job(`r${i}`, { status: 'PROCESSING', userId: 'u1' }));
  const failed = [
    job('retryable', { status: 'FAILED', attempts: 1, maxAttempts: 3 }),
    job('spent', { status: 'FAILED', attempts: 3, maxAttempts: 3 }),
  ];
  const byStatus: Record<string, BackgroundJob[]> = { PENDING: pending, PROCESSING: processing, FAILED: failed, PAUSED: [] };
  const repos = {
    backgroundJobs: {
      getStats: jest.fn().mockResolvedValue({ pending: 173, processing: 4, completed: 263, failed: 2, dead: 0, paused: 1 }),
      findByUserId: jest.fn(async (_u: string, status: string) => byStatus[status] ?? []),
      countRetryableFailed: jest.fn().mockResolvedValue(1),
    },
    characters: { findById: jest.fn() },
  };
  const context = { user: { id: 'u1' }, repos } as unknown as RequestContext;

  const response = await handleTasksQueue({} as NextRequest, context);
  const body = await response.json();

  // 173 pending + 4 processing + 1 paused + 1 retryable failure
  expect(body.stats.activeTotal).toBe(179);
});
