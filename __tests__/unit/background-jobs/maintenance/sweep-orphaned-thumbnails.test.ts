/**
 * Bug 43 — orphaned-thumbnail sweep.
 *
 * `_thumbnails/{linkId}_{size}_{hash}.webp` is a derived cache that only ever grew:
 * nothing reaped a thumbnail whose stored file left by a route other than an
 * in-app delete (restore, delete-all, out-of-app edit). The sweep deletes every
 * cache entry whose stored file is gone — no document-store link by that id
 * (refactor 4.17 Phase 11: no `files` row is asked) — or whose content has
 * since changed (#902), skips (never deletes)
 * names that don't match the canonical shape, leaves live thumbnails alone,
 * and deletes nothing when the links cannot be read.
 */

/** The content every live link holds, and the part of its hash a key carries. */
const SHA = 'a'.repeat(64);
const HASH = 'a'.repeat(16);

/** Repositories where these ids are links. */
function repos(linkIds: string[]) {
  return {
    docMountFileLinks: {
      findByIdsWithContentOrThrow: jest.fn(async (_ids: string[]) => linkIds.map((id) => ({ id, sha256: SHA }))),
    },
  };
}

jest.mock('@/lib/file-storage/manager', () => ({
  fileStorageManager: {
    listRaw: jest.fn(),
    deleteRaw: jest.fn(async () => {}),
  },
}));

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}));

jest.mock('@/lib/logger', () => {
  const l = { child: jest.fn(), debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  l.child.mockReturnValue(l);
  return { logger: l };
});

import { sweepOrphanedThumbnails } from '@/lib/background-jobs/maintenance/sweep-orphaned-thumbnails';

const { fileStorageManager } = jest.requireMock('@/lib/file-storage/manager') as {
  fileStorageManager: { listRaw: jest.Mock; deleteRaw: jest.Mock };
};
const { getRepositories } = jest.requireMock('@/lib/repositories/factory') as {
  getRepositories: jest.Mock;
};

const LIVE = '11111111-1111-4111-8111-111111111111';
const ORPHAN = '22222222-2222-4222-8222-222222222222';

beforeEach(() => {
  jest.clearAllMocks();
});

describe('sweepOrphanedThumbnails', () => {
  it('deletes only the orphan, keeps live thumbnails, and skips garbage names', async () => {
    fileStorageManager.listRaw.mockResolvedValue([
      `_thumbnails/${LIVE}_150_${HASH}.webp`,
      `_thumbnails/${LIVE}_300_${HASH}.webp`,
      `_thumbnails/${ORPHAN}_150_${HASH}.webp`,
      `_thumbnails/not-a-uuid.webp`,
    ]);
    // Only the LIVE link still exists.
    getRepositories.mockReturnValue(repos([LIVE]));

    const result = await sweepOrphanedThumbnails();

    expect(result).toEqual({ scanned: 4, deleted: 1, unparseable: 1 });
    expect(fileStorageManager.deleteRaw).toHaveBeenCalledTimes(1);
    expect(fileStorageManager.deleteRaw).toHaveBeenCalledWith(`_thumbnails/${ORPHAN}_150_${HASH}.webp`);
  });

  it('deletes a live link\'s thumbnail when it pictures earlier bytes, or its key has no hash', async () => {
    const stale = `_thumbnails/${LIVE}_150_${'b'.repeat(16)}.webp`;
    const oldShape = `_thumbnails/${LIVE}_150.webp`;
    fileStorageManager.listRaw.mockResolvedValue([`_thumbnails/${LIVE}_150_${HASH}.webp`, stale, oldShape]);
    getRepositories.mockReturnValue(repos([LIVE]));

    const result = await sweepOrphanedThumbnails();

    expect(result).toEqual({ scanned: 3, deleted: 2, unparseable: 0 });
    expect(fileStorageManager.deleteRaw.mock.calls.map(([key]) => key)).toEqual([stale, oldShape]);
  });

  it('does nothing on an empty cache', async () => {
    fileStorageManager.listRaw.mockResolvedValue([]);
    getRepositories.mockReturnValue(repos([]));

    const result = await sweepOrphanedThumbnails();

    expect(result).toEqual({ scanned: 0, deleted: 0, unparseable: 0 });
    expect(fileStorageManager.deleteRaw).not.toHaveBeenCalled();
  });

  it('queries the links once for the batch of unique ids', async () => {
    fileStorageManager.listRaw.mockResolvedValue([
      `_thumbnails/${LIVE}_150_${HASH}.webp`,
      `_thumbnails/${LIVE}_300_${HASH}.webp`,
      `_thumbnails/${ORPHAN}_150_${HASH}.webp`,
    ]);
    const r = repos([LIVE]);
    getRepositories.mockReturnValue(r);

    await sweepOrphanedThumbnails();

    const read = r.docMountFileLinks.findByIdsWithContentOrThrow;
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith(expect.arrayContaining([LIVE, ORPHAN]));
    expect(read.mock.calls[0][0].length).toBe(2);
  });

  it('deletes nothing when the links cannot be read', async () => {
    fileStorageManager.listRaw.mockResolvedValue([
      `_thumbnails/${LIVE}_150_${HASH}.webp`,
      `_thumbnails/${ORPHAN}_150_${HASH}.webp`,
    ]);
    const r = repos([]);
    r.docMountFileLinks.findByIdsWithContentOrThrow.mockRejectedValue(new Error('database is locked'));
    getRepositories.mockReturnValue(r);

    const result = await sweepOrphanedThumbnails();

    expect(result).toEqual({ scanned: 2, deleted: 0, unparseable: 0 });
    expect(fileStorageManager.deleteRaw).not.toHaveBeenCalled();
  });

  it('keeps sweeping when one delete throws', async () => {
    const ORPHAN2 = '33333333-3333-4333-8333-333333333333';
    fileStorageManager.listRaw.mockResolvedValue([
      `_thumbnails/${ORPHAN}_150_${HASH}.webp`,
      `_thumbnails/${ORPHAN2}_150_${HASH}.webp`,
    ]);
    getRepositories.mockReturnValue(repos([]));
    fileStorageManager.deleteRaw
      .mockRejectedValueOnce(new Error('EACCES'))
      .mockResolvedValueOnce(undefined);

    const result = await sweepOrphanedThumbnails();

    expect(fileStorageManager.deleteRaw).toHaveBeenCalledTimes(2);
    expect(result.deleted).toBe(1); // the one that didn't throw
  });
});
