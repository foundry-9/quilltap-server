/**
 * Mount-chunk cache invalidation reaches the job child.
 *
 * `invalidateMountPoint` (`lib/mount-index/mount-chunk-cache.ts`) is the one
 * door. The dispatcher registers a listener with it at start-up and forwards
 * every invalidation made in the parent to the child — whoever made it: an
 * operator's delete over HTTP, or a job's own write being replayed. While a
 * partition transaction is open the forward is held until it commits, because
 * a child told any earlier reloads the rows it was asked to forget.
 */

import { applyWritesUnsafe, startDispatcher, stopDispatcher } from '../job-dispatcher';
import { notifyChild } from '../processor-host';
import { getRepositories } from '@/lib/repositories/factory';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { getRawLLMLogsDatabase } from '@/lib/database/backends/sqlite/llm-logs-client';
import {
  ALL_MOUNT_POINTS,
  invalidateAll,
  invalidateMountPoint,
  setMountChunkInvalidationListener,
} from '@/lib/mount-index/mount-chunk-cache';

jest.mock('@/lib/database/backends/sqlite/client', () => ({ getRawDatabase: jest.fn() }));
jest.mock('@/lib/database/backends/sqlite/mount-index-client', () => ({ getRawMountIndexDatabase: jest.fn(), isMountIndexDegraded: () => false }));
jest.mock('@/lib/database/backends/sqlite/llm-logs-client', () => ({ getRawLLMLogsDatabase: jest.fn(), isLLMLogsDegraded: () => false }));
jest.mock('../processor-host', () => ({ sendToChild: jest.fn(() => true), notifyChild: jest.fn() }));
// startDispatcher re-ranks queued jobs through the queue service; not the subject.
jest.mock('../../queue-service', () => ({ normalizeJobPriorities: jest.fn(async () => undefined) }));

interface FakeDb {
  exec: jest.Mock;
}

function fakeDb(opts: { failCommit?: boolean } = {}): FakeDb {
  return {
    exec: jest.fn((sql: string) => {
      if (opts.failCommit && sql === 'COMMIT') throw new Error('disk full');
    }),
  };
}

/** Call order of the first `exec(sql)` on a fake handle. */
function execOrder(db: FakeDb, sql: string): number {
  const index = db.exec.mock.calls.findIndex((c) => c[0] === sql);
  return db.exec.mock.invocationCallOrder[index];
}

function mountNotifications(): string[] {
  return jest
    .mocked(notifyChild)
    .mock.calls.filter((c) => c[0] === 'mountPoint')
    .map((c) => c[1] as string);
}

function mountNotificationOrder(key: string): number {
  const index = jest.mocked(notifyChild).mock.calls.findIndex((c) => c[0] === 'mountPoint' && c[1] === key);
  return jest.mocked(notifyChild).mock.invocationCallOrder[index];
}

let mountDb: FakeDb;

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  setMountChunkInvalidationListener(null);
  mountDb = fakeDb();
  jest.mocked(getRawDatabase).mockReturnValue(fakeDb() as never);
  jest.mocked(getRawMountIndexDatabase).mockReturnValue(mountDb as never);
  jest.mocked(getRawLLMLogsDatabase).mockReturnValue(fakeDb() as never);
  jest.mocked(getRepositories).mockReturnValue({
    backgroundJobs: { resetAllProcessingJobs: jest.fn(async () => 0) },
    docMountChunks: {
      findById: async () => null,
      // The real repository methods drop the store's cached chunks themselves.
      updateEmbedding: jest.fn(async () => { invalidateMountPoint('mp-embedded'); return true; }),
      delete: jest.fn(async () => true),
    },
  } as never);
  startDispatcher();
  jest.mocked(notifyChild).mockClear();
});

afterEach(() => {
  stopDispatcher();
  setMountChunkInvalidationListener(null);
  jest.useRealTimers();
});

describe('an invalidation made in the parent', () => {
  it('tells the job child to drop the same store', () => {
    invalidateMountPoint('mp-1');

    expect(mountNotifications()).toEqual(['mp-1']);
  });

  it('tells the job child to drop every store when everything is invalidated', () => {
    invalidateAll();

    expect(mountNotifications()).toEqual([ALL_MOUNT_POINTS]);
  });
});

describe('an invalidation made by a write replayed from a job', () => {
  it('reaches the child, and only once the partition has committed', async () => {
    await applyWritesUnsafe(
      'job-1',
      [{ method: 'docMountChunks.updateEmbedding', args: ['chunk-1', new Float32Array([1, 0])] }],
      'EMBEDDING_GENERATE',
    );

    expect(mountNotifications()).toEqual(['mp-embedded']);
    expect(mountNotificationOrder('mp-embedded')).toBeGreaterThan(execOrder(mountDb, 'COMMIT'));
  });

  it('is told once however many writes in the batch named the store', async () => {
    await applyWritesUnsafe(
      'job-2',
      [
        { method: 'docMountChunks.updateEmbedding', args: ['chunk-1', new Float32Array([1, 0])] },
        { method: 'docMountChunks.updateEmbedding', args: ['chunk-2', new Float32Array([0, 1])] },
      ],
      'EMBEDDING_GENERATE',
    );

    expect(mountNotifications()).toEqual(['mp-embedded']);
  });

  it('still reaches the child when the partition rolls back', async () => {
    mountDb = fakeDb({ failCommit: true });
    jest.mocked(getRawMountIndexDatabase).mockReturnValue(mountDb as never);

    await expect(
      applyWritesUnsafe(
        'job-3',
        [{ method: 'docMountChunks.updateEmbedding', args: ['chunk-1', new Float32Array([1, 0])] }],
        'EMBEDDING_GENERATE',
      ),
    ).rejects.toThrow('disk full');

    expect(mountNotifications()).toEqual(['mp-embedded']);
    expect(mountNotificationOrder('mp-embedded')).toBeGreaterThan(execOrder(mountDb, 'ROLLBACK'));
  });

  it('goes straight through again once the partition is done', async () => {
    await applyWritesUnsafe(
      'job-4',
      [{ method: 'docMountChunks.updateEmbedding', args: ['chunk-1', new Float32Array([1, 0])] }],
      'EMBEDDING_GENERATE',
    );
    jest.mocked(notifyChild).mockClear();

    invalidateMountPoint('mp-later');

    expect(mountNotifications()).toEqual(['mp-later']);
  });

  it('never names a store after the chunk a write deleted', async () => {
    await applyWritesUnsafe('job-5', [{ method: 'docMountChunks.delete', args: ['chunk-9'] }], 'EMBEDDING_GENERATE');

    expect(mountNotifications()).toEqual([]);
  });
});
