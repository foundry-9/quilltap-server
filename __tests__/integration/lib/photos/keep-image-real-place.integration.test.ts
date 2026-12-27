/**
 * `keep_image` and where a stored picture really is. A character keeps a picture
 * by its id, so nothing resolves a path for them; the tool asks itself where the
 * picture's path leads on disk, and answers for one that is closed there with what
 * it says of a picture that does not exist. What leads out of the store, or
 * nowhere, is kept by nobody.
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
jest.unmock('@/lib/file-storage/character-vault-bridge');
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

// Started and not waited for by a save, and it would outlive the suite.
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
import { scanMountPoint } from '@/lib/mount-index/scanner';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';
import { sha256OfBuffer } from '@/lib/utils/sha256';

const CLOSED = '---\ncharacter_read: false\n---\nThe lantern keeper lied.';

let instance: RealInstance;
let root: string;
let outside: string;
let store: string;
let album: string;
let shade = 0;

const at = (relativePath: string) => path.join(root, relativePath);
const links = () => getRepositories().docMountFileLinks;

async function openStore(mountType: 'database' | 'filesystem', basePath: string): Promise<string> {
  const { id } = await getRepositories().docMountPoints.create({
    name: `Shelf ${mountType} ${path.basename(root)}`, basePath, mountType, storeType: mountType === 'database' ? 'character' : 'documents',
    includePatterns: [], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never);
  return id;
}

/** A picture of its own: the album refuses the same bytes twice. */
const picture = () => sharp({ create: { width: 4, height: 4, channels: 3, background: { r: (shade += 9), g: 80, b: 120 } } }).webp().toBuffer();

const asImage = async (linkId: string) => {
  await getRepositories().docMountLinkMeta.upsertLinkMeta(linkId, { meta: { category: 'IMAGE', source: 'UPLOADED' } });
  return linkId;
};

/** The entry of a picture that is on disk (a store taken out of the database keeps them). */
async function entryFor(relativePath: string, bytes: Buffer): Promise<string> {
  await links().linkFilesystemFile({
    mountPointId: store, relativePath, fileName: path.posix.basename(relativePath), fileType: 'blob',
    sha256: sha256OfBuffer(bytes), fileSizeBytes: bytes.length, lastModified: new Date().toISOString(),
  } as never);
  return asImage((await links().findByMountPointAndPath(store, relativePath))!.id);
}

/** A picture kept in the database, as an upload is. */
async function upload(relativePath: string): Promise<string> {
  await storeMountFile({
    mountPointId: store, relativePath, data: await picture(), originalMimeType: 'image/webp',
    transcodeImages: false, extractText: false, assetStorage: 'database', collisionStrategy: 'overwrite',
  });
  return asImage((await links().findByMountPointAndPath(store, relativePath))!.id);
}

const keep = (uuid: string) => executeDocEditTool('keep_image' as never, { uuid } as never, {
  userId: 'user-1', characterId: 'char-mirela',
} as never) as Promise<{ success: boolean; error?: string }>;
const kept = async () => (await links().findByMountPointId(album)).length;
const missing = (uuid: string) => ({ success: false, error: `Image not found: ${uuid}` });

beforeAll(async () => {
  instance = await startRealInstance('keep-image-real-place');
}, 240_000);

afterAll(async () => {
  await instance?.stop();
});

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'keep-image-')));
  outside = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'keep-image-outside-')));
  await fs.mkdir(at('Real'));
  store = await openStore('filesystem', root);
  album = await openStore('database', '');
  const herself = { id: 'char-mirela', name: 'Mirela', characterDocumentMountPointId: album };
  jest.spyOn(getRepositories().characters, 'findById').mockResolvedValue(herself as never);
  jest.spyOn(getRepositories().characters, 'findByIdRaw').mockResolvedValue(herself as never);
});

afterEach(async () => {
  jest.restoreAllMocks();
  for (const id of [store, album]) {
    for (const link of await links().findByMountPointId(id)) await links().deleteWithGC(link.id);
    await getRepositories().docMountPoints.delete(id);
  }
  for (const folder of [root, outside]) await fs.rm(folder, { recursive: true, force: true });
});

(process.platform === 'win32' ? describe.skip : describe)('keep_image, for a picture whose path runs through a symbolic link', () => {
  it('keeps one in a linked folder, and one that is a link to an open picture', async () => {
    const boat = await picture();
    await fs.writeFile(at('Real/boat.webp'), boat);
    await fs.symlink(at('Real'), at('Linked'));
    expect(await keep(await entryFor('Linked/boat.webp', boat))).toMatchObject({ success: true });
    const quay = await picture();
    await fs.writeFile(at('Real/quay.webp'), quay);
    await fs.symlink('Real/quay.webp', at('alias.webp'));
    expect(await keep(await entryFor('alias.webp', quay))).toMatchObject({ success: true });
    expect(await kept()).toBe(2);
  });

  it.each([
    ['in a linked folder', 'Linked/boat.webp', () => fs.symlink(at('Real'), at('Linked'))],
    ['that is a link to it', 'alias.webp', () => fs.symlink('Real/boat.webp', at('alias.webp'))],
  ])('says a picture %s is not there when it is closed at its own path', async (_where, typed, link) => {
    const boat = await picture();
    await fs.writeFile(at('Real/boat.webp'), boat);
    await links().updatePolicyFlags(await entryFor('Real/boat.webp', boat), { allowEmbed: false, allowCharacterRead: false, allowCharacterWrite: false });
    await link();
    const uuid = await entryFor(typed, boat);
    expect(await keep(uuid)).toMatchObject(missing(uuid));
    expect(await kept()).toBe(0);
  });

  it('says a picture is not there when its link leads into Disguises/', async () => {
    const mask = await picture();
    await fs.mkdir(at('Disguises'));
    await fs.writeFile(at('Disguises/mask.webp'), mask);
    await fs.symlink('Disguises/mask.webp', at('alias.webp'));
    const uuid = await entryFor('alias.webp', mask);
    expect(await keep(uuid)).toMatchObject(missing(uuid));
    expect(await kept()).toBe(0);
  });

  it('keeps nothing from outside the store', async () => {
    const theirs = await picture();
    await fs.writeFile(path.join(outside, 'theirs.webp'), theirs);
    await fs.symlink(path.join(outside, 'theirs.webp'), at('alias.webp'));
    await fs.symlink(outside, at('Away'));
    for (const typed of ['alias.webp', 'Away/theirs.webp']) {
      const answer = await keep(await entryFor(typed, theirs));
      expect({ typed, ...answer }).toMatchObject({ typed, success: false, error: expect.stringMatching(/^Failed to read image bytes: /) });
      expect(JSON.stringify(answer)).not.toContain(outside);
    }
    expect(await kept()).toBe(0);
  });

  it('keeps nothing where a link leads nowhere or round in a circle, and keeps an upload filed at such a path', async () => {
    await fs.symlink('gone.webp', at('dangling.webp'));
    await fs.symlink('loop.webp', at('loop.webp'));
    for (const typed of ['dangling.webp', 'loop.webp']) {
      expect({ typed, ...(await keep(await entryFor(typed, await picture()))) }).toMatchObject({ typed, success: false });
    }
    expect(await kept()).toBe(0);
    const uuid = await upload('Real/chart.webp');
    await fs.symlink('gone.webp', at('Real/chart.webp'));
    expect(await keep(uuid)).toMatchObject({ success: true });
    expect(await kept()).toBe(1);
  });
});

it('does not say what a file closed since the last scan is', async () => {
  await fs.writeFile(at('Real/keeper.md'), 'The lantern is lit.');
  await fs.utimes(at('Real/keeper.md'), new Date('2026-01-01'), new Date('2026-01-01'));
  await scanMountPoint((await getRepositories().docMountPoints.findById(store))!);
  const uuid = (await links().findByMountPointAndPath(store, 'Real/keeper.md'))!.id;
  expect((await keep(uuid)).error).toContain('is not an image');

  await fs.writeFile(at('Real/keeper.md'), CLOSED);
  expect(await links().findByMountPointAndPath(store, 'Real/keeper.md')).toMatchObject({ allowCharacterRead: true });
  expect(await keep(uuid)).toMatchObject(missing(uuid));
});

it('list_images and show_image leave out an album entry closed to characters', async () => {
  const add = (relativePath: string, text: string) => storeMountFile({
    mountPointId: album, relativePath, data: Buffer.from(text), originalMimeType: 'text/markdown', transcodeImages: false,
    enqueueEmbedding: false, treatNativeTextAsDocument: false, assetStorage: 'database', collisionStrategy: 'overwrite',
  });
  await add('photos/open.md', '# A note among the pictures');
  await add('photos/keeper.md', CLOSED);
  const context = { userId: 'user-1', characterId: 'char-mirela' } as never;
  const listed = await executeDocEditTool('list_images' as never, {} as never, context) as { result: { total: number }; formattedText: string };
  expect(listed.result.total).toBe(1);
  expect(listed.formattedText).not.toContain('keeper');
  const uuid = (await links().findByMountPointAndPath(album, 'photos/keeper.md'))!.id;
  expect(await executeDocEditTool('show_image' as never, { uuid } as never, context))
    .toMatchObject({ success: false, error: expect.stringContaining(`No kept image found for uuid ${uuid}`) });
});
