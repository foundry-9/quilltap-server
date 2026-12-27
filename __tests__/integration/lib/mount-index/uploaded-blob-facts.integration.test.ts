/**
 * What the index says of one uploaded file: its text, which the start-up pass
 * derives for an upload that predates extraction in either kind of store, and
 * its type, which is its own although files with the same bytes share one blob
 * row. A real instance and a real folder.
 */

// --- Mocks (hoisted). The block a real-instance suite copies; see
// __tests__/helpers/real-instance.ts.
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')),
}));
jest.unmock('@/lib/database/manager');
jest.unmock('@/lib/repositories/factory');
jest.unmock('@/lib/plugins/provider-validation');
jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});
jest.mock('@/lib/database/backends/sqlite/protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/protection'),
  startPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/llm-logs-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/llm-logs-protection'),
  startLLMLogsPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/mount-index-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/mount-index-protection'),
  startMountIndexPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/instance-lock', () => ({
  acquireInstanceLock: jest.fn(),
  releaseActiveInstanceLock: jest.fn(),
  releaseInstanceLock: jest.fn(),
  startLockHeartbeat: jest.fn(),
  stopLockHeartbeat: jest.fn(),
  registerInstanceLockShutdownHandler: jest.fn(),
  InstanceLockError: class InstanceLockError extends Error {},
}));

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { readMountFileBytes } from '@/lib/mount-index/read-file';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { reindexLinks } from '@/lib/mount-index/reindex';
import { backfillUploadBlobText } from '@/lib/startup/backfill-upload-blob-text';
import { loadChatFilesForLLM } from '@/lib/chat-files';
import { resolveMessageAttachmentEntries } from '@/lib/photos/chat-gallery';

let instance: RealInstance;
let root: string;
let shelf: string;
let cellar: string;

const makeStore = async (name: string, basePath: string) => (await getRepositories().docMountPoints.create({
  name, basePath, mountType: basePath ? 'filesystem' : 'database', storeType: 'documents',
  includePatterns: [], excludePatterns: [], enabled: true,
  lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
  fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
} as never)).id;

const upload = (mountPointId: string, relativePath: string, text: string, originalMimeType: string) => storeMountFile({
  mountPointId, relativePath, data: Buffer.from(text), originalMimeType,
  transcodeImages: false, extractText: false, treatNativeTextAsDocument: false, assetStorage: 'database', collisionStrategy: 'overwrite',
});
const blobAt = async (mountPointId: string, relativePath: string) =>
  (await getRepositories().docMountBlobs.findByMountPointAndPath(mountPointId, relativePath))!;

/** Wait for what a write does in the background. */
async function waitFor(done: () => Promise<boolean>) {
  for (let i = 0; i < 100 && !(await done()); i++) await new Promise((resolve) => setTimeout(resolve, 50));
  expect(await done()).toBe(true);
}

beforeAll(async () => {
  instance = await startRealInstance('uploaded-blob-facts');
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'uploaded-blob-facts-')));
  await fs.writeFile(path.join(root, 'tide.md'), 'The tide is out.');
  shelf = await makeStore('Harbor Shelf', root);
  cellar = await makeStore('Cellar', '');
}, 240_000);

afterAll(async () => {
  await instance?.stop();
  await fs.rm(root, { recursive: true, force: true });
});

it('the start-up pass gives an upload its text and chunks in a folder-backed store as in a database-backed one', async () => {
  for (const store of [shelf, cellar]) {
    await upload(store, 'papers/lantern.txt', `The lantern keeper of ${store} counts the boats.`, 'text/plain');
    expect((await blobAt(store, 'papers/lantern.txt')).extractionStatus).toBe('none');
  }
  await upload(shelf, 'papers/closed.md', '---\ncharacter_read: false\n---\nA private ledger.', 'text/markdown');

  expect(await backfillUploadBlobText()).toMatchObject({ candidates: 3, extracted: 3, failed: 0, storesTouched: 2 });

  for (const store of [shelf, cellar]) {
    const blob = await blobAt(store, 'papers/lantern.txt');
    expect(blob).toMatchObject({ extractionStatus: 'converted', extractedText: `The lantern keeper of ${store} counts the boats.` });
    expect(await getRepositories().docMountChunks.findByLinkId(blob.linkId)).toHaveLength(1);
  }
  // Its text is in the index now, so the row must say who may read it.
  expect(await getRepositories().docMountFileLinks.findByMountPointAndPath(shelf, 'papers/closed.md'))
    .toMatchObject({ allowCharacterRead: false });
  expect(await backfillUploadBlobText()).toMatchObject({ candidates: 0 });
});

describe('an upload whose text is extracted as it arrives, in a folder-backed store', () => {
  const text = 'The ferryman counts the lamps along the quay.';
  const chunksAt = async (relativePath: string) => getRepositories().docMountChunks.findByLinkId((await blobAt(shelf, relativePath)).linkId);

  it('is chunked then, and by a forced reindex of the store', async () => {
    await storeMountFile({
      mountPointId: shelf, relativePath: 'papers/ferry.md', data: Buffer.from(text), originalMimeType: 'text/markdown', assetStorage: 'database',
    });
    await waitFor(async () => (await chunksAt('papers/ferry.md')).length === 1);

    const result = await reindexLinks((await getRepositories().docMountPoints.findById(shelf))!, { path: 'papers/ferry.md', force: true });
    expect(result).toMatchObject({ succeeded: 1, failed: 0, errors: [] });
    expect((await chunksAt('papers/ferry.md')).map((chunk) => chunk.content)).toEqual([expect.stringContaining(text)]);
  });

  it('gets the chunks an earlier version never gave it from the start-up pass, once', async () => {
    await storeMountFile({
      mountPointId: shelf, relativePath: 'papers/old.md', data: Buffer.from(text), originalMimeType: 'text/markdown', assetStorage: 'database', enqueueEmbedding: false,
    });
    expect(await chunksAt('papers/old.md')).toEqual([]);
    expect(await backfillUploadBlobText()).toMatchObject({ candidates: 0, chunked: 1, storesTouched: 1 });
    expect(await chunksAt('papers/old.md')).toHaveLength(1);
    expect(await backfillUploadBlobText()).toMatchObject({ chunked: 0 });
  });
});

describe('files with the same bytes', () => {
  it('are each shown and sent in a chat as the type they were uploaded with', async () => {
    const bytes = 'not much of a picture';
    await upload(cellar, 'raw/pier.bin', bytes, 'application/octet-stream');
    await upload(cellar, 'pier.webp', bytes, 'image/webp');
    const { linkId } = await blobAt(cellar, 'pier.webp');
    expect((await loadChatFilesForLLM([linkId], { autoResize: false }))[0]).toMatchObject({ mimeType: 'image/webp' });
    expect((await resolveMessageAttachmentEntries(
      [{ type: 'message', id: 'message-1', createdAt: '2026-01-01T00:00:00.000Z', attachments: [linkId] }] as never, getRepositories(),
    ))[0]).toMatchObject({ mimeType: 'image/webp' });
  });

  it('are each served as the type they were uploaded with', async () => {
    const text = 'boat,berth\nKestrel,4\n';
    await upload(cellar, 'raw/export.bin', text, 'application/octet-stream');
    await upload(cellar, 'berths.csv', text, 'text/csv');
    await upload(shelf, 'berths.txt', text, 'text/plain');

    expect((await blobAt(cellar, 'berths.csv')).id).toBe((await blobAt(shelf, 'berths.txt')).id);
    expect((await readMountFileBytes(cellar, 'berths.csv')).mimeType).toBe('text/csv');
    expect((await readMountFileBytes(shelf, 'berths.txt')).mimeType).toBe('text/plain');
    const listed = await getRepositories().docMountBlobs.listByMountPoint(cellar);
    expect(listed.find((b) => b.relativePath === 'berths.csv')?.storedMimeType).toBe('text/csv');
  });

  it('keep the type of the picture the store made of them, whatever they were uploaded as', async () => {
    const sharp = (await import('sharp')).default;
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#334455' } }).png().toBuffer();
    const stored = await storeMountFile({ mountPointId: cellar, relativePath: 'quay.png', data: png, originalMimeType: 'image/png' });
    expect(stored.converted).toBe(true);
    expect(await blobAt(cellar, stored.relativePath)).toMatchObject({ storedMimeType: 'image/webp', originalMimeType: 'image/png' });
  });
});
