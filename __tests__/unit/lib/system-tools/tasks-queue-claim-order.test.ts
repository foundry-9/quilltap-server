/**
 * @jest-environment node
 *
 * The Tasks Queue lists jobs in the order they will run (jobs 4.15 §7):
 * running first, then claimable jobs as the claimer takes them (lane, then
 * oldest), then jobs not yet claimable by when they are scheduled.
 */

import { sortInClaimOrder } from '@/lib/system-tools/tasks-queue';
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
