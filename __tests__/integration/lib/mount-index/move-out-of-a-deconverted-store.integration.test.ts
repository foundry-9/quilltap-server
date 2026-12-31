/**
 * After a Deconvert, a file that the store's patterns leave out (a picture, by
 * default) is in the folder and keeps its entry as an upload, with the same bytes
 * in the database. The two are one file: a move takes both (S9.P2). Where the file
 * on disk has other bytes, only that one moves, and the upload stays.
 */

import '../../../helpers/real-instance-mocks';

// Started and not waited for by a write, and it would outlive the suite.
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));

// A deconversion starts the store's watcher and does not wait for it.
jest.mock('@/lib/mount-index/watcher', () => ({
  ...jest.requireActual('@/lib/mount-index/watcher'),
  refreshMountPoint: jest.fn(async () => undefined),
}));

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { moveFile } from '@/lib/mount-index/file-ops';
import { moveFolder } from '@/lib/mount-index/folder-ops';
import { deconvertStoreToFilesystem } from '@/lib/mount-index/store-admin';
import { storeMountFile } from '@/lib/mount-index/store-file';

const PICTURE = 'Pictures/harbor.webp';

let instance: RealInstance;
let root: string;
let shelf: string;
let cellar: string;
let counter = 0;

const makeStore = async (name: string) => (await getRepositories().docMountPoints.create({
  name, basePath: '', mountType: 'database', storeType: 'documents', includePatterns: ['*.md', '*.txt'], excludePatterns: [], enabled: true,
  lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
  fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
} as never)).id;
const linkAt = (store: string, relativePath: string) => getRepositories().docMountFileLinks.findByMountPointAndPath(store, relativePath);
const heldBytes = async (store: string, relativePath: string) => {
  const link = await linkAt(store, relativePath);
  return link && ((await getRepositories().docMountBlobs.readDataByFileId(link.fileId))?.toString() ?? null);
};
const onShelf = (relativePath: string) => path.join(root, relativePath);
const moveToCellar = () => moveFile({ sourceMountPointId: shelf, sourcePath: PICTURE, destMountPointId: cellar, destPath: 'harbor.webp' });

beforeAll(async () => {
  instance = await startRealInstance('move-out-of-a-deconverted-store');
}, 240_000);

afterAll(async () => {
  await instance?.stop();
});

beforeEach(async () => {
  counter += 1;
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'move-out-of-a-deconverted-store-')));
  shelf = await makeStore(`Shelf ${counter}`);
  cellar = await makeStore(`Cellar ${counter}`);
  await storeMountFile({
    mountPointId: shelf, relativePath: PICTURE, data: Buffer.from('the harbor'), originalMimeType: 'image/webp', transcodeImages: false,
  });
  await deconvertStoreToFilesystem(shelf, root);
  expect(await linkAt(shelf, PICTURE)).toMatchObject({ source: 'database' });
  expect(await fs.readFile(onShelf(PICTURE), 'utf-8')).toBe('the harbor');
});

afterEach(async () => {
  jest.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

it('a picture moved to a database store is gone from the folder and from the list', async () => {
  await moveToCellar();

  expect(await heldBytes(cellar, 'harbor.webp')).toBe('the harbor');
  expect(await fs.readdir(onShelf('Pictures')).catch(() => [])).toEqual([]);
  expect(await linkAt(shelf, PICTURE)).toBeNull();
});

it('and so is a folder with one in it', async () => {
  await moveFolder({ mountPointId: shelf, fromPath: 'Pictures', destMountPointId: cellar, toPath: 'Pictures' });

  expect(await heldBytes(cellar, PICTURE)).toBe('the harbor');
  expect(await linkAt(shelf, PICTURE)).toBeNull();
  expect(await fs.stat(onShelf('Pictures')).catch(() => null)).toBeNull();
  expect(await getRepositories().docMountFolders.findByMountPointAndPath(shelf, 'Pictures')).toBeNull();
});

it('a move within the store takes the entry along', async () => {
  const { id } = (await linkAt(shelf, PICTURE))!;

  await moveFile({ sourceMountPointId: shelf, sourcePath: PICTURE, destMountPointId: shelf, destPath: 'quay.webp' });

  expect(await linkAt(shelf, PICTURE)).toBeNull();
  expect(await linkAt(shelf, 'quay.webp')).toMatchObject({ id });
  expect(await fs.readFile(onShelf('quay.webp'), 'utf-8')).toBe('the harbor');
});

it('keeps the upload when the file in the folder is another one', async () => {
  await fs.writeFile(onShelf(PICTURE), 'another harbor');

  await moveToCellar();

  expect(await heldBytes(cellar, 'harbor.webp')).toBe('another harbor');
  expect(await fs.readdir(onShelf('Pictures'))).toEqual([]);
  expect(await heldBytes(shelf, PICTURE)).toBe('the harbor');
});

it('keeps it too when the file becomes another one just before it is copied', async () => {
  const read = fs.readFile.bind(fs) as (...args: unknown[]) => Promise<unknown>;
  let isFirst = true;
  jest.spyOn(fs, 'readFile').mockImplementation((async (...args: unknown[]) => {
    const bytes = await read(...args);
    if (isFirst && String(args[0]) === onShelf(PICTURE)) {
      isFirst = false;
      await fs.writeFile(onShelf(PICTURE), 'another harbor');
    }
    return bytes;
  }) as never);

  await moveToCellar();

  expect(await heldBytes(cellar, 'harbor.webp')).toBe('another harbor');
  expect(await heldBytes(shelf, PICTURE)).toBe('the harbor');
});
