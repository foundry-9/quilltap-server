/**
 * The listing the Library draws a store's album from, when the store's `photos`
 * folder is a symbolic link (#1150). Files are listed where they really are, so
 * the route says which folder that is. A real instance, real folders and links,
 * and the real route.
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

// Started and not waited for by a write, and it would outlive the suite.
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import sharp from 'sharp';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { getServerSession } from '@/lib/auth/session';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { startupState } from '@/lib/startup/startup-state';
import { createFolder, moveFolder } from '@/lib/mount-index/folder-ops';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { getUserUploadsMountPointId } from '@/lib/instance-settings';
import { deconvertStoreToFilesystem } from '@/lib/mount-index/store-admin';
import { detachMountPoint } from '@/lib/mount-index/watcher';
import { collectScriptorium } from '@/lib/tools/almanack/phase4-scriptorium';
import { saveImageToAlbum } from '@/lib/photos/save-image-to-album';
import { GET } from '@/server/routes/v1/mount-points/[id]/files/route';

let instance: RealInstance;
let root: string;
let shelf: string;
let cellar: string;
let counter = 0;

const inShelf = (relativePath: string) => path.join(root, relativePath);

async function makeStore(name: string, basePath: string): Promise<string> {
  return (await getRepositories().docMountPoints.create({
    name: `${name} ${counter}`, basePath, mountType: basePath ? 'filesystem' : 'database', storeType: 'documents',
    includePatterns: [], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never)).id;
}

async function listing(id: string): Promise<{ files: string[]; folders: string[]; albumFolder: string | null }> {
  const res = await GET(new Request(`http://localhost:3000/api/v1/mount-points/${id}/files`), { params: Promise.resolve({ id }) });
  expect(res.status).toBe(200);
  const body = await res.json();
  return { ...body, files: body.files.map((file: { relativePath: string }) => file.relativePath) };
}

/** Save a new picture to a store's album, as the chat's Save image does. */
async function saveTo(mountPointId: string): Promise<string> {
  const { linkId } = await storeMountFile({
    mountPointId: cellar, relativePath: 'quay.png', originalMimeType: 'image/png', enqueueEmbedding: false,
    data: await sharp({ create: { width: 32, height: 24, channels: 3, background: { r: counter * 9, g: 20, b: 90 } } }).png().toBuffer(),
  });
  return (await saveImageToAlbum({
    mountPointId, fileId: linkId!, caption: 'The quay', attribution: { name: 'You', id: 'user-1', role: 'user' },
  })).relativePath;
}

beforeAll(async () => {
  instance = await startRealInstance('library-linked-album');
  const { users } = getRepositories();
  if (!(await users.findById(SINGLE_USER_ID))) {
    await users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
  // The routes ask the start-up stand-in one thing jest.setup.ts leaves out.
  Object.assign(startupState, { areMigrationsComplete: () => true });
  jest.mocked(getServerSession).mockResolvedValue({ user: { id: SINGLE_USER_ID } } as never);
}, 240_000);

afterAll(async () => {
  await instance?.stop();
});

beforeEach(async () => {
  counter += 1;
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'library-linked-album-')));
  await fs.mkdir(inShelf('pictures'));
  shelf = await makeStore('Harbor Notes', root);
  cellar = await makeStore('Cellar', '');
});

afterEach(async () => {
  await getRepositories().docMountPoints.update(shelf, { enabled: false });
  await fs.rm(root, { recursive: true, force: true });
});

describe('the store listing, for an album whose photos folder is a link', () => {
  it('says where the album is, so that a saved picture is found in it', async () => {
    await fs.symlink('pictures', inShelf('photos'));
    expect(await listing(shelf)).toEqual({ files: [], folders: ['pictures'], albumFolder: 'pictures' });

    const saved = await saveTo(shelf);
    expect(saved).toMatch(/^pictures\//);
    expect(await listing(shelf)).toMatchObject({ files: [saved], albumFolder: 'pictures' });
  });

  it('follows two links to one folder, and a link to a link', async () => {
    await fs.symlink('pictures', inShelf('snapshots'));
    await fs.symlink('snapshots', inShelf('photos'));
    const saved = await saveTo(shelf);
    expect(await listing(shelf)).toMatchObject({ files: [saved], folders: ['pictures'], albumFolder: 'pictures' });
  });

  it('is changed through photos/ where the folder really is, as the Library sends it', async () => {
    await fs.symlink('pictures', inShelf('photos'));
    await createFolder({ mountPointId: shelf, relativePath: 'photos/1926' });
    expect((await listing(shelf)).folders.sort()).toEqual(['pictures', 'pictures/1926']);
    await moveFolder({ mountPointId: shelf, fromPath: 'photos/1926', toPath: 'photos/1927' });
    expect((await listing(shelf)).folders.sort()).toEqual(['pictures', 'pictures/1927']);
  });

  it.each([
    ['is an ordinary folder', () => fs.mkdir(inShelf('photos'))],
    ['is not there', async () => {}],
    ['leads to itself', () => fs.symlink('photos', inShelf('photos'))],
    ['leads out of the store', () => fs.symlink(os.tmpdir(), inShelf('photos'))],
    ['leads to the whole store', () => fs.symlink('.', inShelf('photos'))],
  ])('names no other folder when photos %s', async (_case, make) => {
    await make();
    expect(await listing(shelf)).toMatchObject({ files: [], albumFolder: null });
  });

  it('lists nothing for a link whose folder is gone, and finds a picture saved there afterwards', async () => {
    await fs.symlink('gone', inShelf('photos'));
    expect((await listing(shelf)).files).toEqual([]);
    const saved = await saveTo(shelf);
    const { files, albumFolder } = await listing(shelf);
    expect(files).toEqual([saved]);
    expect(path.posix.dirname(saved)).toBe(albumFolder ?? 'photos');
  });

  it('names none for a store kept in the database', async () => {
    const saved = await saveTo(cellar);
    expect(saved).toMatch(/^photos\//);
    expect(await listing(cellar)).toMatchObject({ files: expect.arrayContaining([saved]), albumFolder: null });
  });
});

it('is counted by the Almanack when it is the gallery of Quilltap Uploads', async () => {
  const uploads = (await getUserUploadsMountPointId())!;
  const folder = inShelf('uploads');
  await deconvertStoreToFilesystem(uploads, folder);
  await fs.rm(path.join(folder, 'photos'), { recursive: true, force: true });
  // SQLite folds the letters of ASCII only, and `_` is a wildcard to LIKE.
  await fs.mkdir(path.join(folder, 'Étagère_A'));
  await fs.mkdir(path.join(folder, 'ÉtagèreXA'));
  await fs.symlink('Étagère_A', path.join(folder, 'photos'));
  try {
    const saved = await saveTo(uploads);
    expect(saved).toMatch(/^Étagère_A\//);
    await storeMountFile({
      mountPointId: uploads, relativePath: 'ÉtagèreXA/other.txt', originalMimeType: 'text/plain', data: Buffer.from('other'), enqueueEmbedding: false,
    });
    const link = (await getRepositories().docMountFileLinks.findByMountPointAndPath(uploads, saved))!;
    expect((await collectScriptorium(SINGLE_USER_ID, 0)).photos).toMatchObject({ userGalleryPhotos: 1, userGalleryBytes: link.fileSizeBytes });
  } finally {
    // The conversion back to a folder starts its watcher.
    await detachMountPoint(uploads);
    await getRepositories().docMountPoints.update(uploads, { enabled: false });
  }
});
