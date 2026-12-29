/**
 * A burst of database-backed store writes refreshes the store's cached stats
 * once, after the debounce (#395). Writers that go straight through
 * `writeDatabaseDocument` (the character vault scaffold, prompts, wardrobe)
 * never refreshed them, so a new character's vault reported 0 files.
 */

jest.mock('@/lib/logging/create-logger', () => {
  const make = () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() });
  return { createServiceLogger: jest.fn(make), createLogger: jest.fn(make) };
});

jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  enqueueEmbeddingJobsForMountPoint: jest.fn().mockResolvedValue(0),
}));

jest.mock('@/lib/mount-index/db-store-events', () => ({
  onDocumentWritten: jest.fn(),
  onDocumentDeleted: jest.fn(),
  onDocumentMoved: jest.fn(),
}));

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}));

jest.mock('@/lib/mount-index/realtime', () => ({
  publishMountChange: jest.fn(),
}));

import '@/lib/mount-index/watcher';
import { onDocumentWritten, onDocumentDeleted } from '@/lib/mount-index/db-store-events';
import { enqueueEmbeddingJobsForMountPoint } from '@/lib/mount-index/embedding-scheduler';
import { getRepositories } from '@/lib/repositories/factory';
import { registerDatabaseTeardown, shutDownGracefully } from '@/lib/process-lifecycle';
import { _reopenDeferredWorkForTesting } from '@/lib/process/deferred-work';
import { operationsOpenSince } from '@/lib/process/open-operations';

type Listener = (event: { mountPointId: string; relativePath: string }) => void;

const written = jest.mocked(onDocumentWritten).mock.calls[0][0] as unknown as Listener;
const deleted = jest.mocked(onDocumentDeleted).mock.calls[0][0] as unknown as Listener;

describe('database-backed store follow-up (#395)', () => {
  const refreshStats = jest.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    jest.useFakeTimers();
    refreshStats.mockClear();
    jest.mocked(enqueueEmbeddingJobsForMountPoint).mockClear();
    jest.mocked(getRepositories).mockReturnValue({ docMountPoints: { refreshStats } } as never);
    delete process.env.QUILLTAP_JOB_CHILD;
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('is marked open while it counts and enqueues, a failure included (S13.P29)', async () => {
    const seen: string[][] = [];
    const look = async () => { seen.push(operationsOpenSince(performance.now())); throw new Error('deliberate'); };
    refreshStats.mockImplementationOnce(look);
    jest.mocked(enqueueEmbeddingJobsForMountPoint).mockImplementationOnce(look);
    written({ mountPointId: 'vault-9', relativePath: 'a.md' });
    await jest.runAllTimersAsync();
    expect(seen).toEqual([['document store: count and embed'], ['document store: count and embed']]);
    expect(operationsOpenSince(performance.now())).toEqual([]);
  });

  it('refreshes stats once per burst of writes, per store', async () => {
    for (const path of ['properties.json', 'description.md', 'Prompts/a.md']) {
      written({ mountPointId: 'vault-1', relativePath: path });
    }
    deleted({ mountPointId: 'vault-2', relativePath: 'old.md' });
    expect(refreshStats).not.toHaveBeenCalled();

    await jest.runAllTimersAsync();

    expect(refreshStats).toHaveBeenCalledTimes(2);
    expect(refreshStats).toHaveBeenCalledWith('vault-1');
    expect(refreshStats).toHaveBeenCalledWith('vault-2');
    expect(enqueueEmbeddingJobsForMountPoint).toHaveBeenCalledWith('vault-1');
  });

  it('still enqueues embeddings when the stats refresh fails', async () => {
    refreshStats.mockRejectedValueOnce(new Error('boom'));
    written({ mountPointId: 'vault-3', relativePath: 'a.md' });

    await jest.runAllTimersAsync();

    expect(enqueueEmbeddingJobsForMountPoint).toHaveBeenCalledWith('vault-3');
  });

  it('leaves stats alone in the job child, whose writes are buffered', async () => {
    process.env.QUILLTAP_JOB_CHILD = '1';
    written({ mountPointId: 'vault-4', relativePath: 'a.md' });

    await jest.runAllTimersAsync();

    expect(refreshStats).not.toHaveBeenCalled();
    expect(enqueueEmbeddingJobsForMountPoint).toHaveBeenCalledWith('vault-4');
  });

  it('runs at a shutdown without waiting for its timer, before the databases close', async () => {
    const order: string[] = [];
    const exit = jest.spyOn(process, 'exit').mockImplementation((() => { order.push('exit'); }) as never);
    jest.mocked(enqueueEmbeddingJobsForMountPoint).mockImplementationOnce(async () => {
      await Promise.resolve();
      order.push('embedded');
      return 1;
    });
    registerDatabaseTeardown(() => { order.push('closed'); });
    written({ mountPointId: 'vault-6', relativePath: 'a.md' });
    try {
      await shutDownGracefully('SIGTERM');
      expect(order).toEqual(['embedded', 'closed', 'exit']);
      await jest.runAllTimersAsync();
      expect(enqueueEmbeddingJobsForMountPoint).toHaveBeenCalledTimes(1);
    } finally {
      exit.mockRestore();
      globalThis.__quilltapProcessLifecycle = undefined;
      _reopenDeferredWorkForTesting();
    }
  });

  it('does not keep the process open while it waits', () => {
    jest.useRealTimers();
    const setTimer = jest.spyOn(globalThis, 'setTimeout');
    written({ mountPointId: 'vault-5', relativePath: 'a.md' });
    const timer = setTimer.mock.results[0].value as NodeJS.Timeout;
    try {
      expect(timer.hasRef()).toBe(false);
    } finally {
      clearTimeout(timer);
      setTimer.mockRestore();
    }
  });
});
