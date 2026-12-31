/**
 * A document store that a job made itself takes the job's writes, though no
 * read finds its row until the job commits (refactor 5.1, S15.P19). The check
 * that a store is there must not take such a store for a deleted one: a vault
 * made for a character in an autonomous room is filled in the same turn.
 */

import { useFakeRepositories } from '../../../helpers/fake-repositories';
import { ensureFolderPath } from '@/lib/mount-index/folder-paths';
import { guardStoreWriteById } from '@/lib/mount-index/store-write-guard';

const store = {
  name: 'Harbor Notes', basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [],
};
const ctx = { door: 'test' };

function noStores() {
  return useFakeRepositories({
    docMountPoints: { findById: async () => null },
    docMountFolders: { findByMountPointAndPath: async () => null },
    docMountFileLinks: { findByMountPointAndPath: async () => null },
  });
}

it('takes a write and a folder in the job that made it', async () => {
  const repos = noStores();
  const { writes } = await repos.inJobChild(async () => {
    const { id } = await repos.container.docMountPoints.create(store as never);
    await expect(guardStoreWriteById(id, 'write', ctx)).resolves.toBeNull();
    await ensureFolderPath(id, 'Charts');
  });
  expect(writes.map((write) => write.method)).toEqual(['docMountPoints.create', 'docMountFolders.create']);
});

it('refuses any other store that is not there, and a store another job made', async () => {
  const repos = noStores();
  const { result: id } = await repos.inJobChild(async () => (await repos.container.docMountPoints.create(store as never)).id);
  const { writes } = await repos.inJobChild(async () => {
    await expect(guardStoreWriteById(id, 'write', ctx)).rejects.toMatchObject({ code: 'MOUNT_NOT_FOUND' });
    await expect(ensureFolderPath(id, 'Charts')).rejects.toMatchObject({ code: 'MOUNT_NOT_FOUND' });
  });
  expect(writes).toEqual([]);
});
