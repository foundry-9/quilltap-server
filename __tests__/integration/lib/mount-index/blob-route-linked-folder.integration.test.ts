/**
 * The blob route and an upload named through a linked folder (#1147). A
 * folder-backed store keeps an upload's bytes in the database, under the path
 * where its folder really is. GET and PATCH looked only under the path as typed
 * and answered 404, where DELETE and the files route found the file. A real
 * instance, a real folder with a real symbolic link, and the real routes.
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
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { getRepositories } from '@/lib/repositories/factory';
import { getServerSession } from '@/lib/auth/session';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { startupState } from '@/lib/startup/startup-state';
import { writeCaption } from '@/lib/mount-index/link-caption';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import { DELETE, GET, PATCH } from '@/server/routes/v1/mount-points/[id]/blobs/[...path]/route';
import { PATCH as FILES_PATCH } from '@/server/routes/v1/mount-points/[id]/files/[...path]/route';

let instance: RealInstance;
let root: string;
let store: string;
let counter = 0;

/** Each file its own bytes: files of the same bytes share one blob row, type and all. */
const bytesOf = (relativePath: string) => Buffer.from(`the bytes of ${relativePath}`);
const linkAt = (relativePath: string) => getRepositories().docMountFileLinks.findByMountPointAndPath(store, relativePath);

async function upload(relativePath: string, originalMimeType: string) {
  await storeMountFile({
    mountPointId: store, relativePath, data: bytesOf(relativePath), originalMimeType, description: 'The quay at dusk',
    transcodeImages: false, extractText: false, treatNativeTextAsDocument: false, assetStorage: 'database',
  });
  const link = (await linkAt(relativePath))!;
  expect(link.source).toBe('database');
  return link;
}

const call = (handler: typeof GET, method: string, relativePath: string, body?: unknown) => handler(
  new Request(`http://localhost:3000/api/v1/mount-points/${store}/blobs/${relativePath}`, {
    method,
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  }),
  { params: Promise.resolve({ id: store, path: relativePath.split('/') }) },
);

beforeAll(async () => {
  instance = await startRealInstance('blob-route-linked-folder');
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
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'blob-route-linked-folder-')));
  await fs.mkdir(path.join(root, 'maps'));
  await fs.symlink(path.join(root, 'maps'), path.join(root, 'charts'));
  store = (await getRepositories().docMountPoints.create({
    name: `Harbor Notes ${counter}`, basePath: root, mountType: 'filesystem', storeType: 'documents',
    includePatterns: [], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never)).id;
});

afterEach(async () => {
  await getRepositories().docMountPoints.update(store, { enabled: false });
  await fs.rm(root, { recursive: true, force: true });
});

describe('the blob route, for an upload named through a linked folder', () => {
  it.each([
    ['maps/quay.webp', 'charts/quay.webp', 'image/webp'],
    ['maps/quay.svg', 'charts/quay.svg', 'image/svg+xml'],
    ['maps/quay.pdf', 'charts/quay.pdf', 'application/pdf'],
  ])('GET serves %s at %s', async (own, typed, mimeType) => {
    await upload(own, mimeType);

    const res = await call(GET, 'GET', typed);

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe(mimeType);
    expect(res.headers.get('X-Blob-Sha256')).toBe(sha256OfBuffer(bytesOf(own)));
    expect(res.headers.get('Content-Disposition')).toContain(path.basename(own));
    expect(Buffer.from(await res.arrayBuffer())).toEqual(bytesOf(own));
  });

  it('PATCH captions the upload itself, and makes no second entry', async () => {
    const before = await upload('maps/quay.webp', 'image/webp');

    const res = await call(PATCH, 'PATCH', 'charts/quay.webp', { description: 'The quay at noon' });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ blob: { linkId: before.id, relativePath: 'maps/quay.webp', description: 'The quay at noon' } });
    expect(await linkAt('maps/quay.webp')).toMatchObject({ id: before.id, description: 'The quay at noon' });
    expect(await linkAt('charts/quay.webp')).toBeNull();
  });

  it('PATCH on the files route captions it too, alone and with a rename', async () => {
    const before = await upload('maps/quay.webp', 'image/webp');

    expect((await call(FILES_PATCH, 'PATCH', 'charts/quay.webp', { description: 'The quay at noon' })).status).toBe(200);
    expect(await linkAt('maps/quay.webp')).toMatchObject({ id: before.id, description: 'The quay at noon' });

    expect((await call(FILES_PATCH, 'PATCH', 'charts/quay.webp', { rename: 'charts/pier.webp', description: 'The pier' })).status).toBe(200);
    expect(await linkAt('maps/pier.webp')).toMatchObject({ id: before.id, description: 'The pier' });
  });

  it('DELETE removes it', async () => {
    await upload('maps/quay.webp', 'image/webp');
    expect((await call(DELETE, 'DELETE', 'charts/quay.webp')).status).toBe(200);
    expect(await linkAt('maps/quay.webp')).toBeNull();
  });

  it('answers 404 on every verb for a path that holds nothing', async () => {
    await upload('maps/quay.webp', 'image/webp');
    for (const nothing of ['charts/gone.webp', 'maps/gone.webp']) {
      expect((await call(GET, 'GET', nothing)).status).toBe(404);
      expect((await call(PATCH, 'PATCH', nothing, { description: 'Nothing' })).status).toBe(404);
      expect((await call(DELETE, 'DELETE', nothing)).status).toBe(404);
    }
    expect(await linkAt('maps/quay.webp')).toMatchObject({ description: 'The quay at dusk' });
  });

  it('does not follow a linked folder out of the store', async () => {
    const outside = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'blob-route-outside-')));
    try {
      await fs.writeFile(path.join(outside, 'quay.webp'), bytesOf('quay.webp'));
      await fs.symlink(outside, path.join(root, 'abroad'));
      expect((await call(GET, 'GET', 'abroad/quay.webp')).status).toBe(404);
      expect((await call(PATCH, 'PATCH', 'abroad/quay.webp', { description: 'Abroad' })).status).toBe(404);
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });
});

describe('a caption the database refuses to store', () => {
  // A real failed write: the UPDATE itself aborts, as it would on a full disk.
  const refuseCaptions = () => getRawMountIndexDatabase()!.exec(
    `CREATE TRIGGER refuse_captions BEFORE UPDATE OF description ON doc_mount_file_links
     BEGIN SELECT RAISE(ABORT, 'no captions today'); END`,
  );
  afterEach(() => {
    getRawMountIndexDatabase()!.exec('DROP TRIGGER IF EXISTS refuse_captions');
  });

  it.each([
    ['the blob route', PATCH, 'maps/quay.webp'],
    ['the blob route, through a linked folder', PATCH, 'charts/quay.webp'],
    ['the files route', FILES_PATCH, 'maps/quay.webp'],
  ])('is not reported as saved by %s', async (_door, handler, typed) => {
    await upload('maps/quay.webp', 'image/webp');
    refuseCaptions();

    expect((await call(handler, 'PATCH', typed, { description: 'The quay at noon' })).status).toBe(500);
    expect(await linkAt('maps/quay.webp')).toMatchObject({ description: 'The quay at dusk' });
  });

  it('is not reported as saved on an SVG whose entry is gone', async () => {
    await expect(writeCaption({ linkId: '00000000-0000-4000-8000-000000000000', blobId: null }, 'The quay', getRepositories()))
      .rejects.toThrow('could not be saved');
  });
});
