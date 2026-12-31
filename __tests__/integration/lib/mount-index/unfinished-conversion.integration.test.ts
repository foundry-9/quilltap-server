/**
 * A Convert that did not finish leaves the store in its folder, where the person
 * goes on working. The entries it had already moved into the database must not
 * be taken for uploads: an edit of their files would never be indexed again, and
 * the next Convert would store the old text (S9.P2).
 */

import '../../../helpers/real-instance-mocks';

// Started and not waited for by a write, and it would outlive the suite.
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));
jest.mock('@/lib/mount-index/watcher', () => ({
  ...jest.requireActual('@/lib/mount-index/watcher'),
  refreshMountPoint: jest.fn(async () => undefined),
}));
// A PDF here is its own text.
jest.mock('@/lib/mount-index/converters', () => ({
  ...jest.requireActual('@/lib/mount-index/converters'),
  convertBufferToPlainText: async (bytes: Buffer) => bytes.toString('utf-8'),
}));

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { until } from '../../helpers/background-work';
import { getRepositories } from '@/lib/repositories/factory';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';
import { convertStoreToDatabase, deconvertStoreToFilesystem, settleInterruptedStoreWork } from '@/lib/mount-index/store-admin';
import { convertMountPointToDatabase } from '@/lib/mount-index/conversion';
import { processMountFile, scanMountPoint } from '@/lib/mount-index/scanner';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { sha256OfString } from '@/lib/utils/sha256';

let instance: RealInstance;
let root: string;
let shelf: string;
let counter = 0;

const storeRow = async () => (await getRepositories().docMountPoints.findById(shelf))!;
const onShelf = (relativePath: string) => path.join(root, relativePath);
const linkAt = (relativePath: string) => getRepositories().docMountFileLinks.findByMountPointAndPath(shelf, relativePath);
const scan = async () => scanMountPoint(await storeRow());
const chunksOf = async (relativePath: string) =>
  (await getRepositories().docMountChunks.findByLinkId((await linkAt(relativePath))!.id)).map((chunk) => chunk.content).join('\n');
const storedText = async (relativePath: string) =>
  (await getRepositories().docMountDocuments.findByMountPointAndPath(shelf, relativePath))?.content;
const heldBytes = async (relativePath: string) =>
  (await getRepositories().docMountBlobs.readDataByFileId((await linkAt(relativePath))!.fileId))?.toString();
const useTool = async (name: string, input: object) => await executeDocEditTool(
  name as never, { scope: 'document_store', mount_point: shelf, ...input } as never, { userId: 'user-1', operatorOverride: true } as never,
) as { success: boolean; error?: string; formattedText?: string };
const putUpload = (relativePath: string, bytes: string) => storeMountFile({
  mountPointId: shelf, relativePath, data: Buffer.from(bytes), originalMimeType: 'application/pdf',
  transcodeImages: false, extractText: false, treatNativeTextAsDocument: false,
  assetStorage: 'database', collisionStrategy: 'overwrite',
});

/** One file of the store cannot be read while `during` runs. */
async function withLockedFile<T>(during: () => Promise<T>): Promise<T> {
  const real = (fs.readFile as (...args: unknown[]) => Promise<unknown>).bind(fs);
  const spy = jest.spyOn(fs, 'readFile').mockImplementation((async (...args: unknown[]) => {
    if (String(args[0]) === onShelf('locked.md')) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    return real(...args);
  }) as never);
  try {
    return await during();
  } finally {
    spy.mockRestore();
  }
}

/** Convert, as the person asks for it, and fail on the locked file. */
const failedConvert = () => withLockedFile(() =>
  expect(convertStoreToDatabase(shelf)).rejects.toMatchObject({ code: 'INCOMPLETE' }));
/** The server stops when all but the locked file have been moved: nothing after the conversion's own work runs. */
const cutOffConvert = async () => {
  await getRepositories().docMountPoints.beginConversion(shelf, 'converting');
  await withLockedFile(async () => expect(convertMountPointToDatabase(await storeRow())).rejects.toThrow('locked.md'));
};

beforeAll(async () => {
  instance = await startRealInstance('unfinished-conversion');
}, 240_000);

afterAll(async () => {
  await instance?.stop();
});

beforeEach(async () => {
  counter += 1;
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'unfinished-conversion-')));
  shelf = (await getRepositories().docMountPoints.create({
    name: `Shelf ${counter}`, basePath: root, mountType: 'filesystem', storeType: 'documents',
    includePatterns: [], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never)).id;
  await fs.writeFile(onShelf('plan.md'), 'the first plan');
  await fs.writeFile(onShelf('chart.pdf'), 'the first chart');
  await fs.writeFile(onShelf('locked.md'), 'a locked page');
  await scan();
});

afterEach(async () => {
  jest.restoreAllMocks();
  await getRepositories().docMountPoints.update(shelf, { enabled: false });
  await fs.rm(root, { recursive: true, force: true });
});

describe.each<[string, () => Promise<unknown>, () => Promise<unknown>]>([
  ['failed', failedConvert, async () => undefined],
  ['was cut off by a stop of the server', cutOffConvert, settleInterruptedStoreWork],
])('after a Convert that %s', (_how, convert, startAgain) => {
  it('an edit on disk is indexed, by the watcher\'s pass and by a scan, and the next Convert stores it', async () => {
    const id = (await linkAt('plan.md'))!.id;
    await convert();
    // While the server is stopped too.
    await fs.writeFile(onShelf('plan.md'), 'the second plan');
    await fs.writeFile(onShelf('chart.pdf'), 'the second chart');
    await startAgain();

    expect(await processMountFile(await storeRow(), onShelf('plan.md'), 'plan.md')).toMatchObject({ status: 'modified' });
    expect(await scan()).toMatchObject({ filesModified: 1, errors: [] });
    expect(await linkAt('plan.md')).toMatchObject({ id, source: 'filesystem' });
    expect(await chunksOf('plan.md')).toBe('the second plan');
    expect(await chunksOf('chart.pdf')).toBe('the second chart');

    expect((await convertStoreToDatabase(shelf)).convertResult).toMatchObject({ leftBesideUploads: [], filesAlreadyInDatabase: 0 });
    expect(await storedText('plan.md')).toBe('the second plan');
    expect(await heldBytes('chart.pdf')).toBe('the second chart');
  });

  it('a second Convert with no scan before it stores what is on disk', async () => {
    await convert();
    await fs.writeFile(onShelf('plan.md'), 'the second plan');
    await startAgain();

    expect((await convertStoreToDatabase(shelf)).convertResult).toMatchObject({ leftBesideUploads: [] });
    expect(await storedText('plan.md')).toBe('the second plan');
  });

  it('an edit by a document tool is indexed', async () => {
    await convert();
    await startAgain();
    expect(await useTool('doc_write_file', { path: 'plan.md', content: 'the second plan' })).toMatchObject({ success: true });

    await until(async () => (await chunksOf('plan.md')) === 'the second plan');
    expect(await linkAt('plan.md')).toMatchObject({ source: 'filesystem' });
  });

  it('files nobody touched keep their entries, their text and their chunks', async () => {
    const before = await linkAt('plan.md');
    await convert();
    await startAgain();

    expect(await linkAt('plan.md')).toMatchObject({
      id: before!.id, source: 'filesystem', sha256: before!.sha256, chunkCount: before!.chunkCount, conversionError: null,
    });
    expect(await scan()).toMatchObject({ filesNew: 0, filesModified: 0, filesDeleted: 0, errors: [] });
    expect(await chunksOf('plan.md')).toBe('the first plan');
  });

  it('a PDF that had changed since the last scan gets its text', async () => {
    await fs.writeFile(onShelf('chart.pdf'), 'the second chart');
    await convert();
    await startAgain();
    await scan();
    expect(await chunksOf('chart.pdf')).toBe('the second chart');
  });

  it('an upload is still an upload, with another program\'s file at its path', async () => {
    await putUpload('map.pdf', 'the uploaded map');
    await convert();
    await fs.writeFile(onShelf('map.pdf'), 'another map');
    await startAgain();

    expect(await scan()).toMatchObject({ errors: [expect.stringContaining('map.pdf')] });
    expect(await linkAt('map.pdf')).toMatchObject({ source: 'database' });
    expect(await heldBytes('map.pdf')).toBe('the uploaded map');
  });

  it('a file that has since gone from the folder keeps the copy in the database', async () => {
    await convert();
    await fs.unlink(onShelf('plan.md'));
    // The failed Convert has already given the entry back; the scan drops it as any file that is gone.
    await startAgain();
    await scan();
    if (startAgain === settleInterruptedStoreWork) expect(await storedText('plan.md')).toBe('the first plan');
    else expect(await linkAt('plan.md')).toBeNull();
  });
});

describe('an entry whose conversion was cut off while its folder is away', () => {
  it('goes back to its file at the first scan that finds the folder', async () => {
    await cutOffConvert();
    await fs.rename(root, `${root}-away`);
    await settleInterruptedStoreWork();
    await scan();
    expect(await storedText('plan.md')).toBe('the first plan');

    await fs.rename(`${root}-away`, root);
    await fs.writeFile(onShelf('plan.md'), 'the second plan');
    expect(await scan()).toMatchObject({ errors: [] });
    expect(await linkAt('plan.md')).toMatchObject({ source: 'filesystem' });
    expect(await chunksOf('plan.md')).toBe('the second plan');
  });

  it('is an upload\'s once one is stored there, with the same bytes too', async () => {
    await cutOffConvert();
    await fs.rename(root, `${root}-away`);
    await settleInterruptedStoreWork();
    await fs.rename(`${root}-away`, root);
    // As an upload that had begun before the store went away lands.
    await getRepositories().docMountFileLinks.linkBlobContent({
      mountPointId: shelf, relativePath: 'chart.pdf', fileName: 'chart.pdf', folderId: null, fileType: 'pdf',
      originalFileName: 'chart.pdf', originalMimeType: 'application/pdf', storedMimeType: 'application/pdf',
      sha256: sha256OfString('the first chart'), data: Buffer.from('the first chart'),
    });
    await fs.writeFile(onShelf('chart.pdf'), 'another chart');

    await scan();
    expect(await linkAt('chart.pdf')).toMatchObject({ source: 'database' });
    expect(await heldBytes('chart.pdf')).toBe('the first chart');
  });
});

it('a Convert that finished leaves nothing that would later give a kept upload to a file', async () => {
  const { convertResult } = await convertStoreToDatabase(shelf);
  expect(convertResult.errors).toEqual([]);
  await getRepositories().docMountPoints.update(shelf, { includePatterns: ['*.md'] });
  const target = path.join(root, 'moved-out');
  await deconvertStoreToFilesystem(shelf, target);
  await fs.writeFile(path.join(target, 'chart.pdf'), 'another chart');

  await scan();
  expect(await linkAt('chart.pdf')).toMatchObject({ source: 'database' });
  expect(await heldBytes('chart.pdf')).toBe('the first chart');
});
