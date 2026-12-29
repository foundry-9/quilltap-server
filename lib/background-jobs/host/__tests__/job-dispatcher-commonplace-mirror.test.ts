/**
 * What a maintenance job's committed batch does in the parent: the ledger is
 * told only after the commit, and a batch that deletes a digest refreshes that
 * digest's Commonplace file only after the delete is committed (bug 208). The
 * mirror of the digests a job writes is not the dispatcher's: consolidation is
 * applied over host-RPC, which mirrors it
 * (`__tests__/integration/lib/memory/commonplace-mirror-job.integration.test.ts`).
 */

import { handleChildJobResult, settlePostCommitWork } from '../job-dispatcher';
import { getRepositories } from '@/lib/repositories/factory';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { getRawLLMLogsDatabase } from '@/lib/database/backends/sqlite/llm-logs-client';
import type { BackgroundJob } from '@/lib/schemas/types';
import type { ChildWritePayload } from '../../ipc-types';

// `@/lib/repositories/factory` is already mocked globally in jest.setup.ts.
jest.mock('@/lib/database/backends/sqlite/client', () => ({ getRawDatabase: jest.fn() }));
jest.mock('@/lib/database/backends/sqlite/mount-index-client', () => ({ getRawMountIndexDatabase: jest.fn(), isMountIndexDegraded: () => false }));
jest.mock('@/lib/database/backends/sqlite/llm-logs-client', () => ({ getRawLLMLogsDatabase: jest.fn(), isLLMLogsDegraded: () => false }));
jest.mock('../processor-host', () => ({ sendToChild: jest.fn(() => true), notifyChild: jest.fn() }));
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }));
jest.mock('@/lib/instance-settings/raw-sync', () => ({ readInstanceSettingTextSync: () => null, writeInstanceSettingTextSync: () => true }));
jest.mock('@/lib/memory/recall/archive', () => ({
  invalidateFrozenArchive: jest.fn(),
  invalidateAllFrozenArchives: jest.fn(),
}));
jest.mock('@/lib/memory/maintenance/triggers', () => ({
  maybeEnqueueMaintenanceAfterCommit: jest.fn(async () => undefined),
}));
const recordMaintenanceOutcome = jest.fn();
jest.mock('@/lib/memory/maintenance/ledger', () => ({
  recordMaintenanceOutcome: (...args: unknown[]) => recordMaintenanceOutcome(...(args as [])),
}));

const digestBucketsDeletedByWrites = jest.fn(async (): Promise<Map<string, Set<string>>> => new Map());
const mirrorCommonplaceForDeletedDigests = jest.fn(async () => undefined);
jest.mock('@/lib/memory/commonplace-mirror', () => ({
  digestBucketsDeletedByWrites: (...args: unknown[]) => digestBucketsDeletedByWrites(...(args as [])),
  mirrorCommonplaceForDeletedDigests: (...args: unknown[]) => mirrorCommonplaceForDeletedDigests(...(args as [])),
}));

function fakeDb(opts?: { failCommit?: string }) {
  const calls: string[] = [];
  return {
    calls,
    exec: jest.fn((sql: string) => {
      calls.push(sql);
      if (opts?.failCommit && sql === 'COMMIT') throw new Error(opts.failCommit);
    }),
  };
}

function consolidationJob(id: string): BackgroundJob {
  return {
    id,
    userId: 'user-1',
    type: 'MEMORY_MAINTENANCE',
    status: 'PROCESSING',
    payload: { characterId: 'holder-1', reason: 'manual', phases: ['consolidate', 'mirror'] },
    priority: 0,
    attempts: 1,
    maxAttempts: 1,
    scheduledAt: '2026-10-12T00:00:00.000Z',
    createdAt: '2026-10-12T00:00:00.000Z',
    updatedAt: '2026-10-12T00:00:00.000Z',
  } as unknown as BackgroundJob;
}

const writes: ChildWritePayload[] = [
  { method: 'memories.updateTierBulk', args: ['holder-1', ['m1', 'm2'], 'cold'] },
];

let repos: any;

beforeEach(() => {
  jest.clearAllMocks();
  repos = {
    memories: {
      create: jest.fn(async () => ({})),
      updateTierBulk: jest.fn(async () => 0),
      delete: jest.fn(async () => true),
    },
    backgroundJobs: {
      markCompleted: jest.fn(async () => ({})),
      markFailed: jest.fn(async () => null),
      claimNextJob: jest.fn(async () => null),
      findNextScheduledAt: jest.fn(async () => null),
    },
  };
  jest.mocked(getRepositories).mockReturnValue(repos as never);
  jest.mocked(getRawMountIndexDatabase).mockReturnValue(fakeDb() as never);
  jest.mocked(getRawLLMLogsDatabase).mockReturnValue(fakeDb() as never);
  globalThis.__quilltapJobDispatcher = undefined;
});

function inFlight(job: BackgroundJob): void {
  globalThis.__quilltapJobDispatcher = {
    pollTimer: null,
    stuckCheckTimer: null,
    wakeTimer: null,
    inFlight: new Map([[job.id, job]]),
    claiming: false,
    running: false,
    maxInFlight: 4,
  };
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('a maintenance job\'s batch', () => {
  it('a batch that fails to commit fails the job, its completion undone with it', async () => {
    const mainDb = fakeDb({ failCommit: 'disk full' });
    jest.mocked(getRawDatabase).mockReturnValue(mainDb as never);
    const job = consolidationJob('job-fail');
    inFlight(job);

    await handleChildJobResult({ type: 'job-result', jobId: job.id, ok: true, writes } as never);
    await flush();

    expect(repos.backgroundJobs.markFailed).toHaveBeenCalledWith('job-fail', expect.stringContaining('disk full'), 1);
    expect(mainDb.calls).toEqual(['BEGIN IMMEDIATE', 'COMMIT', 'ROLLBACK']);
  });

  it('a committed batch completes the job', async () => {
    const mainDb = fakeDb();
    jest.mocked(getRawDatabase).mockReturnValue(mainDb as never);
    const job = consolidationJob('job-ok');
    inFlight(job);

    await handleChildJobResult({ type: 'job-result', jobId: job.id, ok: true, writes } as never);
    await flush();

    expect(mainDb.calls).toEqual(['BEGIN IMMEDIATE', 'COMMIT']);
    expect(repos.backgroundJobs.markCompleted).toHaveBeenCalledWith('job-ok', 1);
  });

  it('the maintenance summary reaches the parent ledger only after the commit', async () => {
    const summary = { characterId: 'holder-1', reason: 'manual', dryRun: false, phases: [] };
    jest.mocked(getRawDatabase).mockReturnValue(fakeDb({ failCommit: 'disk full' }) as never);
    const failing = consolidationJob('job-ledger-fail');
    inFlight(failing);
    await handleChildJobResult({ type: 'job-result', jobId: failing.id, ok: true, writes, result: summary } as never);
    await flush();
    expect(recordMaintenanceOutcome).not.toHaveBeenCalled();

    jest.mocked(getRawDatabase).mockReturnValue(fakeDb() as never);
    const ok = consolidationJob('job-ledger-ok');
    inFlight(ok);
    await handleChildJobResult({ type: 'job-result', jobId: ok.id, ok: true, writes, result: summary } as never);
    await flush();
    expect(recordMaintenanceOutcome).toHaveBeenCalledWith(summary);
  });

  it('a job that failed in the child applies none of its writes', async () => {
    jest.mocked(getRawDatabase).mockReturnValue(fakeDb() as never);
    const job = consolidationJob('job-child-fail');
    inFlight(job);

    await handleChildJobResult({
      type: 'job-result',
      jobId: job.id,
      ok: false,
      error: { message: 'boom' },
      writes,
    } as never);
    await flush();

    expect(repos.backgroundJobs.markFailed).toHaveBeenCalled();
    expect(repos.memories.updateTierBulk).not.toHaveBeenCalled();
  });
});

describe('Commonplace mirror after a batch that deletes a digest', () => {
  const deleteWrites: ChildWritePayload[] = [{ method: 'memories.delete', args: ['digest-1'] }];

  function sweepJob(id: string): BackgroundJob {
    // Any job type: a chat wipe inside a regenerate deletes digests too.
    return { ...consolidationJob(id), type: 'MEMORY_REGENERATE_CHAT' } as BackgroundJob;
  }

  it('reads the buckets before commit and mirrors them after, for any job type', async () => {
    const mainDb = fakeDb();
    jest.mocked(getRawDatabase).mockReturnValue(mainDb as never);
    const buckets = new Map([['holder-1', new Set(['laura-1'])]]);
    digestBucketsDeletedByWrites.mockImplementationOnce(async () => {
      // Before the main partition opens its transaction.
      expect(mainDb.calls).toEqual([]);
      return buckets;
    });
    let callsAtMirror: string[] = [];
    mirrorCommonplaceForDeletedDigests.mockImplementationOnce(async () => {
      callsAtMirror = [...mainDb.calls];
    });
    const job = sweepJob('job-sweep');
    inFlight(job);

    await handleChildJobResult({ type: 'job-result', jobId: job.id, ok: true, writes: deleteWrites } as never);
    await flush();

    expect(digestBucketsDeletedByWrites).toHaveBeenCalledWith(deleteWrites);
    expect(mirrorCommonplaceForDeletedDigests).toHaveBeenCalledWith(buckets);
    expect(callsAtMirror).toEqual(['BEGIN IMMEDIATE', 'COMMIT']);
  });

  it('a batch whose digests cannot be read is not committed', async () => {
    const mainDb = fakeDb();
    jest.mocked(getRawDatabase).mockReturnValue(mainDb as never);
    digestBucketsDeletedByWrites.mockRejectedValueOnce(new Error('disk I/O error'));
    const job = sweepJob('job-sweep-unread');
    inFlight(job);

    await handleChildJobResult({ type: 'job-result', jobId: job.id, ok: true, writes: deleteWrites } as never);
    await flush();

    expect(mainDb.calls).toEqual([]);
    expect(repos.backgroundJobs.markFailed).toHaveBeenCalled();
  });

  it('a batch that fails to commit refreshes no mirror', async () => {
    jest.mocked(getRawDatabase).mockReturnValue(fakeDb({ failCommit: 'disk full' }) as never);
    digestBucketsDeletedByWrites.mockResolvedValueOnce(new Map([['holder-1', new Set(['laura-1'])]]));
    const job = sweepJob('job-sweep-fail');
    inFlight(job);

    await handleChildJobResult({ type: 'job-result', jobId: job.id, ok: true, writes: deleteWrites } as never);
    await flush();

    expect(mirrorCommonplaceForDeletedDigests).not.toHaveBeenCalled();
  });
});

describe('post-commit hooks and the shutdown drain', () => {
  /** Has `promise` settled yet? */
  async function isSettled(promise: Promise<unknown>): Promise<boolean> {
    let settled = false;
    void promise.then(() => { settled = true; }, () => { settled = true; });
    await flush();
    return settled;
  }

  it('settlePostCommitWork waits for a mirror still writing after the job completed', async () => {
    jest.mocked(getRawDatabase).mockReturnValue(fakeDb() as never);
    digestBucketsDeletedByWrites.mockResolvedValueOnce(new Map([['holder-1', new Set(['laura-1'])]]));
    let finishMirror!: () => void;
    mirrorCommonplaceForDeletedDigests.mockImplementationOnce(
      () => new Promise<undefined>((resolve) => { finishMirror = () => resolve(undefined); }),
    );
    const job = { ...consolidationJob('job-delete'), type: 'MEMORY_REGENERATE_CHAT' } as BackgroundJob;
    inFlight(job);

    await handleChildJobResult({
      type: 'job-result',
      jobId: job.id,
      ok: true,
      writes: [{ method: 'memories.delete', args: ['digest-1'] }],
    } as never);

    const settled = settlePostCommitWork();
    expect(await isSettled(settled)).toBe(false);

    finishMirror();
    await settled;
  });

  it('settlePostCommitWork resolves at once with nothing running', async () => {
    await expect(settlePostCommitWork()).resolves.toBeUndefined();
  });
});
