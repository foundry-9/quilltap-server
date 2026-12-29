/**
 * #412: the dispatcher's stuck-job sweep hands the repository the ids it still
 * has in flight, and a result for a stale attempt neither completes the row
 * nor drops the live attempt's tracking.
 *
 * Because the sweep skips tracked ids, a job a dead child was running must
 * stop being tracked: `abandonInFlightJobs` hands each back through the
 * ordinary failure path and frees its claim slot. Without it a crash with the
 * cap's worth of jobs in flight stopped the claim loop until a restart.
 */

import {
  abandonInFlightJobs,
  getDispatcherSnapshot,
  getInFlightJobIds,
  handleChildJobResult,
  resetStuckJobs,
  returnInFlightJobsToQueue,
  settlePostCommitWork,
} from '../job-dispatcher';
import { publishRealtime } from '@/lib/realtime/bus';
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
jest.mock('@/lib/services/chat-message/autonomous-room.service', () => ({
  reconcileFailedAutonomousTurn: jest.fn(async () => undefined),
}));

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
      markCompleted: jest.fn(async () => ({})),
      markFailed: jest.fn(async () => null),
      returnToQueue: jest.fn(async () => null),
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

// A completed job's follow-up work begins in a later event-loop turn.
afterEach(async () => {
  await settlePostCommitWork();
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
    // Nothing of the stale attempt is applied or recorded: the live attempt
    // brings its own writes, and both would be the job's work done twice.
    expect(repos.backgroundJobs.markCompleted).not.toHaveBeenCalled();
    expect(repos.backgroundJobs.markFailed).not.toHaveBeenCalled();
  });
});

describe('abandonInFlightJobs', () => {
  it('fails every tracked job on its claimed attempt, frees its slot, and publishes a hint', async () => {
    track(job('a', 1), job('b', 2), job('c', 3), job('d', 1));
    expect(getDispatcherSnapshot().inFlight).toBe(4);

    const count = await abandonInFlightJobs('child died');

    expect(count).toBe(4);
    expect(repos.backgroundJobs.markFailed.mock.calls).toEqual([
      ['a', 'child died', 1],
      ['b', 'child died', 2],
      ['c', 'child died', 3],
      ['d', 'child died', 1],
    ]);
    expect(getDispatcherSnapshot().inFlight).toBe(0);
    expect(publishRealtime).toHaveBeenCalledWith('jobs');
  });

  it('lets the stuck sweep and the claim loop see the abandoned jobs again', async () => {
    track(job('a', 1), job('b', 1), job('c', 1), job('d', 1));

    await abandonInFlightJobs('child died');
    await resetStuckJobs(10);

    expect(repos.backgroundJobs.resetStuckJobs).toHaveBeenCalledWith(10, []);
    expect(getDispatcherSnapshot().inFlight).toBeLessThan(getDispatcherSnapshot().maxInFlight);
  });

  it('abandons only the named jobs when given ids', async () => {
    track(job('old', 1), job('new', 1));

    await abandonInFlightJobs('child died', ['old']);

    expect(repos.backgroundJobs.markFailed).toHaveBeenCalledTimes(1);
    expect(repos.backgroundJobs.markFailed).toHaveBeenCalledWith('old', 'child died', 1);
    expect(getInFlightJobIds()).toEqual(['new']);
  });

  it('keeps going when one job cannot be marked failed', async () => {
    track(job('a', 1), job('b', 1));
    repos.backgroundJobs.markFailed.mockRejectedValueOnce(new Error('locked'));

    await expect(abandonInFlightJobs('child died')).resolves.toBe(2);
    expect(repos.backgroundJobs.markFailed).toHaveBeenCalledWith('b', 'child died', 1);
    expect(getInFlightJobIds()).toEqual([]);
  });

  it('does nothing, and publishes nothing, with nothing tracked', async () => {
    track();

    await expect(abandonInFlightJobs('child died')).resolves.toBe(0);
    expect(repos.backgroundJobs.markFailed).not.toHaveBeenCalled();
    expect(publishRealtime).not.toHaveBeenCalled();
  });
});

describe('returnInFlightJobsToQueue (a development restart for a code change)', () => {
  it('returns every in-flight job to the queue on its claimed attempt and frees its slot; nothing is failed', async () => {
    const turn = { ...job('turn', 3), type: 'AUTONOMOUS_ROOM_TURN', payload: { chatId: 'c', runId: 'r' } } as unknown as BackgroundJob;
    track(job('a', 1), turn);

    expect(await returnInFlightJobsToQueue('code change')).toBe(2);

    expect(repos.backgroundJobs.returnToQueue).toHaveBeenCalledWith('a', 1);
    expect(repos.backgroundJobs.returnToQueue).toHaveBeenCalledWith('turn', 3);
    expect(repos.backgroundJobs.markFailed).not.toHaveBeenCalled();
    const { reconcileFailedAutonomousTurn } = jest.requireMock('@/lib/services/chat-message/autonomous-room.service') as {
      reconcileFailedAutonomousTurn: jest.Mock
    };
    expect(reconcileFailedAutonomousTurn).not.toHaveBeenCalled();
    expect(getInFlightJobIds()).toEqual([]);
    expect(publishRealtime).toHaveBeenCalledWith('jobs');
  });

  it('does nothing with nothing in flight', async () => {
    track();
    expect(await returnInFlightJobsToQueue('code change')).toBe(0);
    expect(repos.backgroundJobs.returnToQueue).not.toHaveBeenCalled();
  });
});
