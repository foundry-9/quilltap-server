/**
 * A folder that leaves a store sends one event for all its files. An index
 * entry that cannot be deleted then keeps only itself (refactor 5.1, S1.P12):
 * the entries after it still go.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

jest.mock('@/lib/mount-index/realtime', () => ({ publishMountChange: jest.fn() }));
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({ enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0) }));
jest.mock('@/lib/files/recursive-watcher', () => ({ createRecursiveWatcher: jest.fn() }));
jest.mock('@/lib/mount-index/scanner', () => ({
  detectFileType: jest.fn((name: string) => (name.endsWith('.md') ? 'markdown' : null)),
  keepRenamedFilesClosed: jest.fn(async () => new Set()),
  staysClosedUnindexed: jest.fn(async () => false),
  isListedOnDiskNow: jest.fn(async () => false),
  removeMountFile: jest.fn(),
  updateMountPointTotals: jest.fn(),
}));

import { useFakeRepositories } from '../../../helpers/fake-repositories';
import { createRecursiveWatcher } from '@/lib/files/recursive-watcher';
import { removeMountFile, updateMountPointTotals } from '@/lib/mount-index/scanner';
import { attachMountPoint, detachMountPoint } from '@/lib/mount-index/watcher';

it('drops the other files of the folder when one entry cannot be deleted', async () => {
  const basePath = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-watcher-departed-'));
  const entries = ['stuck.md', 'gone.md'].map((name) => ({ id: name, relativePath: path.join('old', name), source: 'filesystem' }));
  useFakeRepositories({
    docMountPoints: {
      findById: async () => ({
        id: 'mp-1', name: 'Harbor Notes', basePath, mountType: 'filesystem', enabled: true, includePatterns: [], excludePatterns: [],
      }) as never,
    },
    docMountFiles: { findByMountPointId: async () => entries as never },
    docMountFileLinks: { findByMountPointAndPath: async () => null },
  });
  jest.mocked(createRecursiveWatcher).mockReturnValue({ mode: 'native', close: jest.fn() } as never);
  jest.mocked(removeMountFile).mockRejectedValueOnce(new Error('database disk image is malformed')).mockResolvedValue(true);

  try {
    await attachMountPoint('mp-1');
    const { on } = jest.mocked(createRecursiveWatcher).mock.calls[0][0];

    await on.gone('old', true);

    expect(jest.mocked(removeMountFile).mock.calls.map(([, relativePath]) => relativePath)).toEqual(entries.map((e) => e.relativePath));
    expect(updateMountPointTotals).toHaveBeenCalledWith('mp-1');
  } finally {
    await detachMountPoint('mp-1');
    fs.rmSync(basePath, { recursive: true, force: true });
  }
});
