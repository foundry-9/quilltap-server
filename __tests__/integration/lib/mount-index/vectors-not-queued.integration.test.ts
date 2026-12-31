/**
 * Queueing the vectors of a store follows a change that is made already. When it
 * fails, because what it reads cannot be read, the change stands and is answered
 * as made (refactor 5.1, S9.P6). A real instance, whose `embedding_status` is
 * damaged; the jobs are queued and never run.
 */

jest.unmock('@/lib/file-storage/character-vault-bridge');
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
// Its timer is another way to the queue, two seconds after a write.
jest.mock('@/lib/mount-index/db-store-events', () => ({
  ...jest.requireActual('@/lib/mount-index/db-store-events'), onDocumentWritten: jest.fn(),
}));

import '../../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { applyWritesUnsafe, settlePostCommitWork } from '@/lib/background-jobs/host/job-dispatcher';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { deleteFile, moveFile } from '@/lib/mount-index/file-ops';
import { changeFolderStoreIndex } from '@/lib/mount-index/folder-store-index';
import { scanMountPoint } from '@/lib/mount-index/scanner';
import { scanStore } from '@/lib/mount-index/store-admin';
import { getRepositories } from '@/lib/repositories/factory';
import { sha256OfString } from '@/lib/utils/sha256';

let instance: RealInstance;
const folders: string[] = [];
const repos = () => getRepositories();
const isThere = (file: string) => fs.lstat(file).then(() => true, () => false);
const linkAt = (store: string, relativePath: string) => repos().docMountFileLinks.findByMountPointAndPath(store, relativePath);

async function openStore(mountType: 'database' | 'filesystem', patterns: object = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'vectors-not-queued-')));
  folders.push(root);
  const { id } = await repos().docMountPoints.create({
    name: `Chart Room ${randomUUID()}`, basePath: mountType === 'database' ? '' : root, mountType, storeType: 'documents',
    includePatterns: [], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0, ...patterns,
  } as never);
  return { store: id, root };
}
const scan = async (store: string) => scanMountPoint((await repos().docMountPoints.findById(store))!);

/** A closed `notes.md` that is `notes.txt` too, which no scan has met, and an open document without a vector. */
async function closedFileOfTwoNames() {
  const { store, root } = await openStore('filesystem');
  await fs.writeFile(path.join(root, 'open.md'), 'The quay is swept at dawn.');
  await fs.writeFile(path.join(root, 'notes.md'), '---\ncharacter_read: false\nembed: true\n---\nThe harbormaster lied.');
  await scan(store);
  await fs.link(path.join(root, 'notes.md'), path.join(root, 'notes.txt'));
  return { store, root };
}

async function withoutFailures<T>(run: () => Promise<T>): Promise<T> {
  const mend = instance.breakTable('embedding_status');
  try {
    return await run();
  } finally {
    mend();
  }
}

beforeAll(async () => {
  instance = await startRealInstance('vectors-not-queued', { template: true });
  if (!(await repos().users.findById(SINGLE_USER_ID))) {
    await repos().users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
  const { id } = await repos().embeddingProfiles.create({
    name: 'Vectors', provider: 'OLLAMA', modelName: 'm', baseUrl: 'http://localhost:11434', isDefault: true, tags: [],
  } as never);
  await repos().embeddingProfiles.makeDefault(id);
}, 240_000);
afterAll(async () => {
  await settlePostCommitWork();
  await instance?.stop();
  await Promise.all(folders.map((folder) => fs.rm(folder, { recursive: true, force: true })));
});

it('a closed file can be deleted, and its other name is closed', async () => {
  const { store, root } = await closedFileOfTwoNames();
  await withoutFailures(() => deleteFile({ mountPointId: store, relativePath: 'notes.md' }));
  expect(await isThere(path.join(root, 'notes.md'))).toBe(false);
  expect(await linkAt(store, 'notes.txt')).toMatchObject({ allowCharacterRead: false });
});

it('a closed file can be moved, and its other name is closed', async () => {
  const { store, root } = await closedFileOfTwoNames();
  await withoutFailures(() => moveFile({
    sourceMountPointId: store, sourcePath: 'notes.md', destMountPointId: store, destPath: 'kept/plan.txt',
  }));
  expect(await isThere(path.join(root, 'kept/plan.txt'))).toBe(true);
  expect(await linkAt(store, 'notes.txt')).toMatchObject({ allowCharacterRead: false });
});

it('a scan answers what it indexed, and that the vectors were not queued', async () => {
  const { store, root } = await openStore('filesystem');
  await fs.writeFile(path.join(root, 'open.md'), 'The quay is swept at dawn.');
  const answer = await withoutFailures(() => scanStore(store));
  expect(answer).toMatchObject({ scanResult: { filesNew: 1, chunksCreated: 1 }, embeddingJobsEnqueued: 0, warning: expect.stringContaining('embedding') });
  expect(await repos().docMountPoints.findById(store)).toMatchObject({ scanStatus: 'idle' });
  expect((await scanStore(store))).toMatchObject({ embeddingJobsEnqueued: 1 });
  expect((await scanStore(store))).not.toHaveProperty('warning');
});

it("one store's failure does not keep the counts of a job's stores from being taken", async () => {
  const stores = [(await openStore('database')).store, (await openStore('database')).store];
  const text = 'The quay is swept at dawn.';
  await withoutFailures(async () => {
    await applyWritesUnsafe(`job-${randomUUID()}`, stores.map((mountPointId) => ({
      method: 'docMountFileLinks.linkDocumentContent',
      args: [{
        mountPointId, relativePath: 'quay.md', fileName: 'quay.md', folderId: null, fileType: 'markdown', content: text,
        contentSha256: sha256OfString(text), plainTextLength: text.length, fileSizeBytes: text.length, lastModified: new Date().toISOString(),
      }],
    })) as never);
    await settlePostCommitWork();
  });
  const counted = getRawMountIndexDatabase()!.prepare('SELECT fileCount FROM doc_mount_points WHERE id = ?').pluck();
  expect(stores.map((store) => counted.get(store))).toEqual([1, 1]);
});

it('a moved file that was read stays open', async () => {
  const { store, root } = await openStore('filesystem');
  await fs.writeFile(path.join(root, 'open.md'), 'The quay is swept at dawn.');
  await scan(store);
  const link = (await linkAt(store, 'open.md'))!;
  await fs.rename(path.join(root, 'open.md'), path.join(root, 'moved.txt'));
  await withoutFailures(() => changeFolderStoreIndex({
    kind: 'file-moved', linkId: link.id,
    from: { mountPointId: store, relativePath: 'open.md' }, to: { mountPointId: store, relativePath: 'moved.txt' },
  } as never));
  expect(await linkAt(store, 'moved.txt')).toMatchObject({ allowCharacterRead: true, allowEmbed: true });
});
