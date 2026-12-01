/**
 * #412: the dispatcher's stuck-job sweep hands the repository the ids it still
 * has in flight, and a result for a stale attempt neither completes the row
 * nor drops the live attempt's tracking.
 */

import { handleChildJobResult, resetStuckJobs } from '../job-dispatcher';
import { getRepositories } from '@/lib/repositories/factory';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { getRawLLMLogsDatabase } from '@/lib/database/backends/sqlite/llm-logs-client';
import type { BackgroundJob } from '@/lib/schemas/types';

// `@/lib/repositories/factory` is already mocked globally in jest.setup.ts.
jest.mock('@/lib/database/backends/sqlite/client', () => ({ getRawDatabase: jest.fn() }));
jest.mock('@/lib/database/backends/sqlite/mount-index-client', () => ({ getRawMountIndexDatabase: jest.fn() }));
jest.mock('@/lib/database/backends/sqlite/llm-logs-client', () => ({ getRawLLMLogsDatabase: jest.fn() }));
jest.mock('../processor-host', () => ({ sendToChild: jest.fn(() => true), notifyChild: jest.fn() }));
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }));

const fakeDb = () => ({ exec: jest.fn() });

function job(id: string, attempts: number): BackgroundJob {
  return {
    id,
    userId: 'user-1',
    type: 'TITLE_UPDATE',
    status: 'PROCESSING',
    payload: {},
    priority: 0,
    attempts,
    maxAttempts: 3,
    scheduledAt: '2026-10-12T00:00:00.000Z',
    createdAt: '2026-10-12T00:00:00.000Z',
    updatedAt: '2026-10-12T00:00:00.000Z',
  } as unknown as BackgroundJob;
}

let repos: any;

function track(...jobs: BackgroundJob[]): void {
  globalThis.__quilltapJobDispatcher = {
    pollTimer: null,
    stuckCheckTimer: null,
    wakeTimer: null,
    inFlight: new Map(jobs.map((j) => [j.id, j])),
    claiming: false,
    running: false,
    maxInFlight: 4,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  repos = {
    backgroundJobs: {
      markCompleted: jest.fn(async () => null),
      markFailed: jest.fn(async () => null),
      claimNextJob: jest.fn(async () => null),
      findNextScheduledAt: jest.fn(async () => null),
      resetStuckJobs: jest.fn(async () => 0),
    },
  };
  jest.mocked(getRepositories).mockReturnValue(repos as never);
  jest.mocked(getRawDatabase).mockReturnValue(fakeDb() as never);
  jest.mocked(getRawMountIndexDatabase).mockReturnValue(fakeDb() as never);
  jest.mocked(getRawLLMLogsDatabase).mockReturnValue(fakeDb() as never);
  globalThis.__quilltapJobDispatcher = undefined;
});

describe('resetStuckJobs', () => {
  it('passes every in-flight id to the repository to exclude', async () => {
    track(job('a', 1), job('b', 2));

    await resetStuckJobs(10);

    expect(repos.backgroundJobs.resetStuckJobs).toHaveBeenCalledWith(10, ['a', 'b']);
  });
});

describe('handleChildJobResult', () => {
  it('completes with the attempt the dispatcher claimed and drops the tracking', async () => {
    track(job('a', 2));

    await handleChildJobResult({ type: 'job-result', jobId: 'a', ok: true, writes: [] } as never);

    expect(repos.backgroundJobs.markCompleted).toHaveBeenCalledWith('a', 2);
    expect(globalThis.__quilltapJobDispatcher?.inFlight.has('a')).toBe(false);
  });

  it('fails with the claimed attempt too', async () => {
    track(job('a', 2));

    await handleChildJobResult({ type: 'job-result', jobId: 'a', ok: false, writes: [], error: { message: 'boom' } } as never);

    expect(repos.backgroundJobs.markFailed).toHaveBeenCalledWith('a', 'boom', 2);
  });

  it("a stale attempt's result keeps the live attempt tracked", async () => {
    track(job('a', 2));

    await handleChildJobResult({ type: 'job-result', jobId: 'a', attempts: 1, ok: true, writes: [] } as never);

    expect(globalThis.__quilltapJobDispatcher?.inFlight.has('a')).toBe(true);
    expect(repos.backgroundJobs.markCompleted).toHaveBeenCalledWith('a', 1);
  });
});
