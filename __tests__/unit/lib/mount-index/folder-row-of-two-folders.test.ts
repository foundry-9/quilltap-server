/**
 * The index has one folder row for `Lore` and `lore`. When `Lore` is deleted the
 * disk is asked whether `lore` still stands, and only "it is not there" lets the
 * row go (L340). The disk is a table here, so that it can fail on any machine;
 * the real one is in `folder-twins.integration.test.ts`.
 */

const mockRepos = {
  docMountPoints: { findById: jest.fn() },
  docMountFileLinks: { findByMountPointId: jest.fn() },
  docMountFolders: { findByMountPointAndPath: jest.fn(), findByMountPointId: jest.fn(), update: jest.fn(), delete: jest.fn() },
};
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: () => mockRepos }));
jest.mock('@/lib/mount-index/scanner', () => ({}));
jest.mock('@/lib/mount-index/realtime', () => ({ publishMountChange: jest.fn() }));

import { promises as fs } from 'fs';

import { changeFolderStoreIndex } from '@/lib/mount-index/folder-store-index';

const ROW = { id: 'row', path: 'Lore', name: 'Lore', parentId: null };
const errorOf = (code: string) => Object.assign(new Error(`${code}: the disk said so`), { code });

/** Every look at `lore` on the disk ends in this error, however it is made. */
function failToFind(code: string): void {
  const fail = async () => { throw errorOf(code); };
  jest.spyOn(fs, 'stat').mockImplementation(fail as never);
  jest.spyOn(fs, 'lstat').mockImplementation(fail as never);
  jest.spyOn(fs, 'readdir').mockImplementation(fail as never);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockRepos.docMountPoints.findById.mockResolvedValue({ id: 'shelf', mountType: 'filesystem', basePath: '/store' });
  mockRepos.docMountFileLinks.findByMountPointId.mockResolvedValue([{ id: 'l1', relativePath: 'lore/b.md', folderId: 'row' }]);
  mockRepos.docMountFolders.findByMountPointAndPath.mockResolvedValue(ROW);
  mockRepos.docMountFolders.findByMountPointId.mockResolvedValue([ROW]);
});

afterEach(() => jest.restoreAllMocks());

it('carries the rows of a renamed folder by their spelling when the disk cannot be asked', async () => {
  mockRepos.docMountFileLinks.findByMountPointId.mockResolvedValue([]);
  mockRepos.docMountFolders.findByMountPointId.mockResolvedValue([ROW, { id: 'only', path: 'Lore/Only', name: 'Only', parentId: 'row' }]);
  failToFind('EIO');
  await changeFolderStoreIndex({ kind: 'folder-moved', mountPointId: 'shelf', fromPath: 'Lore', toPath: 'Legends' });
  expect(mockRepos.docMountFolders.update.mock.calls).toEqual([
    ['row', { parentId: null, name: 'Legends', path: 'Legends' }],
    ['only', { path: 'Legends/Only' }],
  ]);
});

const removeLore = () => changeFolderStoreIndex({ kind: 'folder-removed', folder: { mountPointId: 'shelf', relativePath: 'Lore' } });

it.each(['EACCES', 'EIO'])('keeps the row when the disk answers %s, and does not fail the delete', async (code) => {
  failToFind(code);
  await expect(removeLore()).resolves.toBeUndefined();
  expect(mockRepos.docMountFolders.delete).not.toHaveBeenCalled();
});

it.each(['ENOENT', 'ENOTDIR'])('removes the row when the disk answers %s', async (code) => {
  failToFind(code);
  await removeLore();
  expect(mockRepos.docMountFolders.delete).toHaveBeenCalledWith('row');
});
