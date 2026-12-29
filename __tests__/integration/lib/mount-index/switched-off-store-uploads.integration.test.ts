/**
 * The pass that extracts and chunks uploads and pictures leaves a store that is
 * switched off alone, as the scans do, and takes that store up when it is
 * switched on again, since no scan reaches those files (refactor 5.1, S14.P30,
 * L420). A real instance.
 */

jest.unmock('@/lib/auth/session');
jest.unmock('@/lib/file-storage/character-vault-bridge');
// The route middleware asks whether start-up is over.
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: () => true, waitForReady: async () => true, areMigrationsComplete: () => true,
    isPepperResolved: () => true, getPhase: () => 'complete', getPepperState: () => 'resolved',
    getStructuralProblems: () => [], getStartupStop: () => null,
  },
}));
// ESM only, and reached through the route's imports.
jest.mock('fontkit', () => ({}));
// A chunk is queued for its vector: no real job child runs it.
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
// The watcher queues a store's chunks two seconds after a write to it: another
// way to the queue than the pass, and one that would outlast the suite.
jest.mock('@/lib/mount-index/db-store-events', () => ({
  ...jest.requireActual('@/lib/mount-index/db-store-events'), onDocumentWritten: jest.fn(),
}));

import '../../../helpers/real-instance-mocks';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getRepositories } from '@/lib/repositories/factory';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { backfillUploadBlobText } from '@/lib/mount-index/backfill-upload-blob-text';
import { enqueueEmbeddingJobsForMountPoint } from '@/lib/mount-index/embedding-scheduler';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { sha256OfString } from '@/lib/utils/sha256';
import { PATCH } from '@/server/routes/v1/mount-points/[id]/route';

let instance: RealInstance | undefined;
let count = 0;
const stores: string[] = [];
const repos = () => getRepositories();
const index = () => getRawMountIndexDatabase()!;

const FILES = ['album/pier.webp', 'papers/log.txt', 'papers/quay.txt'];

/** A store with an upload that has text, one whose text was never extracted, and a kept picture, none of them chunked. */
async function storeWithUploads(): Promise<string> {
  const store = (await repos().docMountPoints.create({
    name: `Cellar ${++count}`, basePath: '', mountType: 'database', storeType: 'documents',
    includePatterns: [], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never)).id;
  stores.push(store);
  for (const [relativePath, text] of [['papers/quay.txt', 'The quay is swept at dawn.'], ['papers/log.txt', 'Two boats came in.']]) {
    await storeMountFile({
      mountPointId: store, relativePath, data: Buffer.from(`${text} ${count}`),
      originalMimeType: 'text/plain', treatNativeTextAsDocument: false, assetStorage: 'database',
    });
  }
  const record = `# The pier at dusk ${count}`;
  const bytes = `not much of a picture ${count}`;
  await repos().docMountFileLinks.linkBlobContent({
    mountPointId: store, relativePath: 'album/pier.webp', fileName: 'pier.webp', folderId: null,
    originalFileName: 'pier.webp', originalMimeType: 'image/webp', storedMimeType: 'image/webp',
    sha256: sha256OfString(bytes), data: Buffer.from(bytes), normalizeImages: false,
    extractedText: record, extractedTextSha256: sha256OfString(record), extractionStatus: 'converted',
  } as never);
  await waitFor(() => chunksOf(store)['papers/quay.txt'] === 1 && chunksOf(store)['papers/log.txt'] === 1);
  index().prepare('DELETE FROM doc_mount_chunks WHERE mountPointId = ?').run(store);
  index().prepare('UPDATE doc_mount_file_links SET chunkCount = 0 WHERE mountPointId = ?').run(store);
  index().prepare("UPDATE doc_mount_file_links SET extractionStatus = 'none', extractedText = NULL WHERE mountPointId = ? AND relativePath = 'papers/log.txt'").run(store);
  getRawDatabase()!.exec('DELETE FROM background_jobs');
  return store;
}

const chunksOf = (store: string): Record<string, number> => Object.fromEntries(
  (index().prepare(
    `SELECT l.relativePath AS path, (SELECT COUNT(*) FROM doc_mount_chunks c WHERE c.linkId = l.id) AS chunks
       FROM doc_mount_file_links l WHERE l.mountPointId = ? ORDER BY l.relativePath`,
  ).all(store) as Array<{ path: string; chunks: number }>).map((row) => [row.path, row.chunks]),
);
/** How many of the store's chunks wait for their vector (held here: no provider plugin is loaded). */
async function queuedFor(store: string): Promise<number> {
  const ids = new Set((index().prepare('SELECT id FROM doc_mount_chunks WHERE mountPointId = ?').all(store) as Array<{ id: string }>).map((row) => row.id));
  return (await repos().backgroundJobs.findAbsorbers('EMBEDDING_GENERATE', ['PENDING', 'HELD']))
    .filter((job) => ids.has((job.payload as { entityId: string }).entityId)).length;
}
const each = (chunks: number) => Object.fromEntries(FILES.map((path) => [path, chunks]));

async function waitFor(done: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 100 && !(await done()); i++) await new Promise((resolve) => setTimeout(resolve, 50));
}
const patch = async (store: string, body: object) => {
  const answer = await PATCH(
    new Request(`http://localhost:3000/api/v1/mount-points/${store}`, { method: 'PATCH', body: JSON.stringify(body) }),
    { params: Promise.resolve({ id: store }) },
  );
  expect(answer.status).toBe(200);
};

beforeAll(async () => {
  instance = await startRealInstance('switched-off-store-uploads');
  if (!(await repos().users.findById(SINGLE_USER_ID))) {
    await repos().users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
  const { id } = await repos().embeddingProfiles.create({
    name: 'Vectors', provider: 'OLLAMA', modelName: 'm', baseUrl: 'http://localhost:11434', isDefault: true, tags: [],
  } as never);
  await repos().embeddingProfiles.makeDefault(id);
}, 240_000);
afterAll(async () => {
  // A file stored and a store switched on leave work behind their answers.
  await backfillUploadBlobText();
  for (const store of stores) await enqueueEmbeddingJobsForMountPoint(store);
  await instance?.stop();
});

it('L420: the pass leaves the files of a store that is switched off alone, and indexes the store beside it', async () => {
  const off = await storeWithUploads();
  await patch(off, { enabled: false });
  const on = await storeWithUploads();

  await backfillUploadBlobText();

  expect(chunksOf(on)).toEqual(each(1));
  expect(await queuedFor(on)).toBe(3);
  expect(chunksOf(off)).toEqual(each(0));
  expect(await queuedFor(off)).toBe(0);
  expect(index().prepare("SELECT extractionStatus FROM doc_mount_file_links WHERE mountPointId = ? AND relativePath = 'papers/log.txt'").get(off))
    .toEqual({ extractionStatus: 'none' });
});

it('L420: switching the store on indexes them, and leaves the other stores to the pass', async () => {
  const store = await storeWithUploads();
  await patch(store, { enabled: false });
  const other = await storeWithUploads();

  await patch(store, { enabled: true });

  await waitFor(async () => (await queuedFor(store)) === 3);
  expect(chunksOf(store)).toEqual(each(1));
  expect(await queuedFor(store)).toBe(3);
  expect(chunksOf(other)).toEqual(each(0));
});

it('L420: a store that is switched off while the pass runs is left as it stands, and is finished when it is switched on', async () => {
  // Nothing of the stores above is left to do, so the first file read is this store's.
  await backfillUploadBlobText();
  const store = await storeWithUploads();
  const { docMountBlobs } = repos();
  const read = docMountBlobs.readData.bind(docMountBlobs);
  const spy = jest.spyOn(docMountBlobs, 'readData').mockImplementation(async (...args) => {
    await patch(store, { enabled: false });
    return read(...args);
  });
  try {
    await backfillUploadBlobText();
  } finally {
    spy.mockRestore();
  }
  // The file in hand is finished; no other is begun, and nothing is queued.
  expect(chunksOf(store)).toEqual({ ...each(0), 'papers/log.txt': 1 });
  expect(await queuedFor(store)).toBe(0);

  await patch(store, { enabled: true });
  await waitFor(async () => (await queuedFor(store)) === 3);
  expect(chunksOf(store)).toEqual(each(1));
  expect(await queuedFor(store)).toBe(3);
});

it('a change that does not switch the store on starts nothing', async () => {
  const store = await storeWithUploads();
  await patch(store, { enabled: true, name: `Cellar renamed ${count}` });
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(chunksOf(store)).toEqual(each(0));
});
