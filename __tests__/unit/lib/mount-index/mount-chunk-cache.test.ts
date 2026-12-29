/**
 * The mount-chunk cache: `invalidateMountPoint` is the one door. It drops the
 * store's cached chunks in this process, tells whoever registered (the job
 * dispatcher, which forwards to the job child) to drop it too, and a load
 * that was already reading when the invalidation landed is not cached.
 */

import { getRepositories } from '@/lib/repositories/factory';
import {
  ALL_MOUNT_POINTS,
  getChunksForMountPoints,
  invalidateAll,
  invalidateMountPoint,
  setMountChunkInvalidationListener,
} from '@/lib/mount-index/mount-chunk-cache';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { failedRead } from '../../../helpers/failed-read';

jest.mock('@/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() },
}));

const MP_A = 'mp-a';
const MP_B = 'mp-b';

function chunk(id: string, mountPointId: string, content: string) {
  return {
    id,
    mountPointId,
    linkId: `link-of-${id}`,
    chunkIndex: 0,
    headingContext: null,
    content,
    tokenCount: 2,
    embedding: new Float32Array([0.6, 0.8]),
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

/** A promise the test settles by hand, to hold a load open. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

const findAllWithEmbeddingsByMountPointIds = jest.fn();

beforeEach(() => {
  jest.clearAllMocks();
  findAllWithEmbeddingsByMountPointIds.mockReset();
  setMountChunkInvalidationListener(null);
  invalidateAll();
  jest.mocked(getRepositories).mockReturnValue({
    docMountChunks: { findAllWithEmbeddingsByMountPointIds },
  } as never);
});

describe('loading', () => {
  it('reads a store once and answers from memory afterwards', async () => {
    findAllWithEmbeddingsByMountPointIds.mockResolvedValue([chunk('c1', MP_A, 'first')]);

    const first = await getChunksForMountPoints([MP_A]);
    const second = await getChunksForMountPoints([MP_A]);

    expect(first.map(c => c.content)).toEqual(['first']);
    expect(second.map(c => c.content)).toEqual(['first']);
    expect(findAllWithEmbeddingsByMountPointIds).toHaveBeenCalledTimes(1);
  });

  it('reads the store again after it is invalidated', async () => {
    findAllWithEmbeddingsByMountPointIds
      .mockResolvedValueOnce([chunk('c1', MP_A, 'before')])
      .mockResolvedValueOnce([chunk('c2', MP_A, 'after')]);

    await getChunksForMountPoints([MP_A]);
    invalidateMountPoint(MP_A);

    expect((await getChunksForMountPoints([MP_A])).map(c => c.content)).toEqual(['after']);
  });
});

describe('a load that fails', () => {
  it('is not kept as an empty store: a strict search after a soft one still learns of the failure', async () => {
    findAllWithEmbeddingsByMountPointIds.mockImplementationOnce(() => failedRead([])).mockImplementationOnce(() => failedRead([]));

    // The knowledge of an ordinary turn, which goes on without the store.
    expect(await getChunksForMountPoints([MP_A])).toEqual([]);

    await expect(withStrictRepositoryFailures(() => getChunksForMountPoints([MP_A]))).rejects.toThrow();
  });

  it('is read again by the next search, and costs the other stores nothing', async () => {
    findAllWithEmbeddingsByMountPointIds
      .mockImplementationOnce(() => failedRead([]))
      .mockResolvedValueOnce([chunk('c2', MP_B, 'the other')])
      .mockResolvedValueOnce([chunk('c1', MP_A, 'readable again')]);

    expect((await getChunksForMountPoints([MP_A, MP_B])).map(c => c.content)).toEqual(['the other']);
    expect((await getChunksForMountPoints([MP_A, MP_B])).map(c => c.content)).toEqual(['readable again', 'the other']);
  });
});

describe('a load that races an invalidation', () => {
  it('is not cached, so the next read sees what the invalidation was about', async () => {
    const slow = deferred<unknown[]>();
    findAllWithEmbeddingsByMountPointIds
      .mockReturnValueOnce(slow.promise)
      .mockResolvedValueOnce([chunk('c2', MP_A, 'after the write')]);

    // The read starts, the write commits and invalidates, and only then does
    // the read come back — carrying rows from before the write.
    const racing = getChunksForMountPoints([MP_A]);
    invalidateMountPoint(MP_A);
    slow.resolve([chunk('c1', MP_A, 'before the write')]);
    await racing;

    const next = await getChunksForMountPoints([MP_A]);

    expect(next.map(c => c.content)).toEqual(['after the write']);
    expect(findAllWithEmbeddingsByMountPointIds).toHaveBeenCalledTimes(2);
  });

  it('is not cached when everything was invalidated meanwhile', async () => {
    const slow = deferred<unknown[]>();
    findAllWithEmbeddingsByMountPointIds
      .mockReturnValueOnce(slow.promise)
      .mockResolvedValueOnce([chunk('c2', MP_A, 're-embedded')]);

    const racing = getChunksForMountPoints([MP_A]);
    invalidateAll();
    slow.resolve([chunk('c1', MP_A, 'old vectors')]);
    await racing;

    expect((await getChunksForMountPoints([MP_A])).map(c => c.content)).toEqual(['re-embedded']);
  });

  it('still caches a load for a store the invalidation did not name', async () => {
    const slow = deferred<unknown[]>();
    findAllWithEmbeddingsByMountPointIds.mockReturnValueOnce(slow.promise);

    const loading = getChunksForMountPoints([MP_A]);
    invalidateMountPoint(MP_B);
    slow.resolve([chunk('c1', MP_A, 'untouched')]);
    await loading;
    await getChunksForMountPoints([MP_A]);

    expect(findAllWithEmbeddingsByMountPointIds).toHaveBeenCalledTimes(1);
  });
});

describe('the invalidation listener', () => {
  it('hears which store was invalidated', () => {
    const listener = jest.fn();
    setMountChunkInvalidationListener(listener);

    invalidateMountPoint(MP_A);

    expect(listener.mock.calls).toEqual([[MP_A]]);
  });

  it('hears that every store was invalidated', () => {
    const listener = jest.fn();
    setMountChunkInvalidationListener(listener);

    invalidateAll();

    expect(listener.mock.calls).toEqual([[ALL_MOUNT_POINTS]]);
  });

  it('cannot keep the local cache from dropping by throwing', async () => {
    findAllWithEmbeddingsByMountPointIds
      .mockResolvedValueOnce([chunk('c1', MP_A, 'before')])
      .mockResolvedValueOnce([chunk('c2', MP_A, 'after')]);
    await getChunksForMountPoints([MP_A]);
    setMountChunkInvalidationListener(() => { throw new Error('child is gone'); });

    expect(() => invalidateMountPoint(MP_A)).not.toThrow();

    expect((await getChunksForMountPoints([MP_A])).map(c => c.content)).toEqual(['after']);
  });

  it('hears nothing once it is cleared', () => {
    const listener = jest.fn();
    setMountChunkInvalidationListener(listener);
    setMountChunkInvalidationListener(null);

    invalidateMountPoint(MP_A);

    expect(listener).not.toHaveBeenCalled();
  });
});
