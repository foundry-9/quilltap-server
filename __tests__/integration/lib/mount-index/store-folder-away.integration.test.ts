/**
 * A folder-backed store whose own folder is not there (an unplugged drive, a
 * network share that is not connected) reads as if everything in it were gone.
 * A delete or a move then changed the index and said it had worked, and the
 * files came back at the next scan as new ones, without their link ids,
 * captions and chunks. A real instance, real folders, and the store's folder
 * renamed away.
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
import { deleteStoreFileAtPath } from '@/lib/files/delete-stored-file';
import { deleteDocument, renameDocument } from '@/lib/documents/core';
import { resolveOperatorDocPathInStore } from '@/lib/documents/operator-doc-actions';
import { copyFile, deleteFile, linkFile, moveFile } from '@/lib/mount-index/file-ops';
import { copyFolder, deleteFolder, moveFolder } from '@/lib/mount-index/folder-ops';
import { scanMountPoint } from '@/lib/mount-index/scanner';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';

const refused = { name: 'FileOpError', code: 'CONFLICT', message: expect.stringContaining("The store's folder") };

let instance: RealInstance;
let root: string;
let shelfDir: string;
let shelf: string;
let annex: string;
let cellar: string;
let counter = 0;

const makeStore = async (name: string, basePath: string) => (await getRepositories().docMountPoints.create({
  name, basePath, mountType: basePath ? 'filesystem' : 'database', storeType: 'documents',
  includePatterns: [], excludePatterns: [], enabled: true,
  lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
  fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
} as never)).id;

/** A picture whose bytes the store keeps in the database. */
const upload = (mountPointId: string, relativePath: string) => storeMountFile({
  mountPointId, relativePath, data: Buffer.from(`the bytes of ${relativePath}`), originalMimeType: 'image/webp',
  transcodeImages: false, extractText: false, treatNativeTextAsDocument: false, assetStorage: 'database',
});

const linkAt = (relativePath: string, mountPointId = shelf) =>
  getRepositories().docMountFileLinks.findByMountPointAndPath(mountPointId, relativePath);
const scan = async () => scanMountPoint((await getRepositories().docMountPoints.findById(shelf))!);

/** What the index holds of the store: each file with its link id, caption and chunks, and the folders. */
async function indexed() {
  const { docMountFileLinks, docMountFolders, docMountChunks } = getRepositories();
  const files = await Promise.all((await docMountFileLinks.findByMountPointId(shelf)).map(async (link) => ({
    id: link.id, path: link.relativePath, description: link.description,
    chunks: (await docMountChunks.findByLinkId(link.id)).map((chunk) => chunk.id).sort(),
  })));
  const folders = (await docMountFolders.findByMountPointId(shelf)).map((row) => `${row.id} ${row.path}`);
  return { files: files.sort((a, b) => a.path.localeCompare(b.path)), folders: folders.sort() };
}

/** The two ends of a file operation out of the shelf. */
const out = (sourcePath: string, destMountPointId: string) =>
  ({ sourceMountPointId: shelf, sourcePath, destMountPointId, destPath: 'out.md' });
const at = (relativePath: string) => resolveOperatorDocPathInStore(shelf, relativePath);

const unplug = () => fs.rename(shelfDir, `${shelfDir}-away`);
const plugIn = () => fs.rename(`${shelfDir}-away`, shelfDir);

beforeAll(async () => {
  instance = await startRealInstance('store-folder-away');
}, 240_000);

afterAll(async () => {
  await instance?.stop();
});

describe('a folder-backed store whose folder is not there', () => {
  beforeEach(async () => {
    counter += 1;
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'store-folder-away-')));
    shelfDir = path.join(root, 'shelf');
    for (const folder of ['shelf/Lore/Sub', 'shelf/Mix', 'shelf/Pictures/Old', 'annex/Tides']) {
      await fs.mkdir(path.join(root, folder), { recursive: true });
    }
    for (const file of ['shelf/Lore/a.md', 'shelf/Lore/Sub/c.md', 'shelf/Mix/a.md', 'annex/Tides/d.md']) {
      await fs.writeFile(path.join(root, file), `Lanterns along the quay, told in ${file}.`);
    }
    await fs.writeFile(path.join(shelfDir, 'Pictures/Old/quay.webp'), 'a picture no scan lists');
    shelf = await makeStore(`Shelf ${counter}`, shelfDir);
    annex = await makeStore(`Annex ${counter}`, path.join(root, 'annex'));
    cellar = await makeStore(`Cellar ${counter}`, '');
    await scan();
    await scanMountPoint((await getRepositories().docMountPoints.findById(annex))!);
    await upload(shelf, 'Mix/harbor.webp');
    await getRepositories().docMountFileLinks.update((await linkAt('Lore/a.md'))!.id, { description: 'The harbor at dusk' } as never);
  });

  afterEach(async () => {
    for (const id of [shelf, annex, cellar]) await getRepositories().docMountPoints.update(id, { enabled: false });
    await fs.rm(root, { recursive: true, force: true });
  });

  it.each<[string, () => Promise<unknown>]>([
    ['a folder is deleted with its contents', () => deleteFolder({ mountPointId: shelf, relativePath: 'Lore', recursive: true })],
    ['a folder is deleted with its contents, in use or not', () => deleteFolder({ mountPointId: shelf, relativePath: 'Lore', recursive: true, dissociate: true })],
    ['a folder of files the store does not index is deleted', () => deleteFolder({ mountPointId: shelf, relativePath: 'Pictures', recursive: true })],
    ['a folder is deleted as an empty one', () => deleteFolder({ mountPointId: shelf, relativePath: 'Pictures/Old' })],
    ['a folder is renamed', () => moveFolder({ mountPointId: shelf, fromPath: 'Lore', toPath: 'Tales' })],
    ['a folder that also holds an upload is renamed', () => moveFolder({ mountPointId: shelf, fromPath: 'Mix', toPath: 'Mixed' })],
    ['a folder is moved to another store', () => moveFolder({ mountPointId: shelf, fromPath: 'Mix', destMountPointId: cellar, toPath: 'Mix' })],
    ['a folder is copied to another store', () => copyFolder({ mountPointId: shelf, fromPath: 'Mix', destMountPointId: cellar, toPath: 'Mix' })],
    ['a folder is moved into it', () => moveFolder({ mountPointId: annex, fromPath: 'Tides', destMountPointId: shelf, toPath: 'Tides' })],
    ['a folder is copied into it', () => copyFolder({ mountPointId: annex, fromPath: 'Tides', destMountPointId: shelf, toPath: 'Tides' })],
    ['a file is deleted from the store browser', () => deleteStoreFileAtPath(shelf, 'Mix/a.md')],
    ['a file is deleted by path', () => deleteFile({ mountPointId: shelf, relativePath: 'Lore/Sub/c.md' })],
    ['an upload is moved', () => moveFile({ sourceMountPointId: shelf, sourcePath: 'Mix/harbor.webp', destMountPointId: shelf, destPath: 'Lore/harbor.webp' })],
    ['a file is moved to a database-backed store', () => moveFile(out('Lore/a.md', cellar))],
    ['a file is moved to another folder', () => moveFile(out('Lore/a.md', annex))],
    ['a file is copied to a database-backed store', () => copyFile(out('Lore/a.md', cellar))],
    ['a file is copied to another folder', () => copyFile(out('Lore/a.md', annex))],
    ['a file is hard-linked to another folder', () => linkFile(out('Lore/a.md', annex))],
    ['a file the store does not index is moved out', () => moveFile(out('Pictures/Old/quay.webp', cellar))],
    ['a file the store does not index is deleted from the store browser', () => deleteStoreFileAtPath(shelf, 'Pictures/Old/quay.webp')],
    ['a document is deleted in Document Mode', async () => deleteDocument(await at('Lore/a.md'))],
    ['a document is renamed in Document Mode', async () => renameDocument(await at('Lore/a.md'), await at('Lore/b.md'))],
    ['a file is uploaded with its bytes kept in the database', () => upload(shelf, 'Lore/pier.webp')],
  ])('refuses and changes nothing when %s', async (_what, act) => {
    const before = await indexed();
    expect(before.files.map((file) => file.path)).toEqual(['Lore/a.md', 'Lore/Sub/c.md', 'Mix/a.md', 'Mix/harbor.webp']);
    expect(before.files[0].chunks.length).toBeGreaterThan(0);

    await unplug();
    await expect(act()).rejects.toMatchObject(refused);

    expect(await indexed()).toEqual(before);
    expect(await linkAt('Tides/d.md', annex)).not.toBeNull();
    expect(await getRepositories().docMountFileLinks.findByMountPointId(cellar)).toEqual([]);
    expect(await fs.readdir(root)).toEqual(['annex', 'shelf-away']);
    await plugIn();
    await scan();
    expect(await indexed()).toEqual(before);
  });

  it('tells a character\'s tool so, and not that the file is missing', async () => {
    await unplug();
    const answer = await executeDocEditTool(
      'doc_delete_file',
      { scope: 'document_store', mount_point: shelf, path: 'Lore/a.md' } as never,
      { userId: 'user-1', operatorOverride: true } as never,
    );
    expect(answer).toMatchObject({ success: false });
    expect(answer.error).toContain("The store's folder");
    expect(answer.error).not.toMatch(/not found/i);
  });

  it.each(['annex', 'cellar'])('tells doc_copy_file so, for a copy to the %s, and only then', async (to) => {
    const copy = () => executeDocEditTool(
      'doc_copy_file',
      { source_mount_point: shelf, source_path: 'Lore/a.md', dest_mount_point: to === 'annex' ? annex : cellar, dest_path: 'out.md' } as never,
      { userId: 'user-1', operatorOverride: true } as never,
    );
    await unplug();
    const answer = await copy();
    expect(answer).toMatchObject({ success: false, error: expect.stringContaining("The store's folder") });
    expect(answer.error).not.toMatch(/not found/i);

    await plugIn();
    await fs.unlink(path.join(shelfDir, 'Lore/a.md'));
    expect(await copy()).toMatchObject({ success: false, error: 'File not found: Lore/a.md' });
  });

  it('still copies and moves an upload kept in the database out', async () => {
    await unplug();
    const ends = { sourceMountPointId: shelf, sourcePath: 'Mix/harbor.webp', destMountPointId: cellar };
    await copyFile({ ...ends, destPath: 'copy.webp' });
    await moveFile({ ...ends, destPath: 'moved.webp' });
    expect((await getRepositories().docMountFileLinks.findByMountPointId(cellar)).map((l) => l.relativePath).sort()).toEqual(['copy.webp', 'moved.webp']);
    expect(await linkAt('Mix/harbor.webp')).toBeNull();
  });

  it('says a file is not found when the store is there and the file is not', async () => {
    await fs.unlink(path.join(shelfDir, 'Lore/a.md'));
    for (const operation of [moveFile, copyFile, linkFile]) {
      await expect(operation(out('Lore/a.md', annex))).rejects.toMatchObject({ code: 'SOURCE_NOT_FOUND' });
    }
    expect(await deleteDocument(await at('Lore/a.md'))).toBe('not-found');
  });

  it('still lets go of an upload kept in the database', async () => {
    await unplug();
    expect(await deleteStoreFileAtPath(shelf, 'Mix/harbor.webp')).toMatchObject({ status: 'deleted' });
    expect(await linkAt('Mix/harbor.webp')).toBeNull();
    expect(await linkAt('Mix/a.md')).not.toBeNull();
  });

  it('is not confused with a store that is there and has lost one file or folder', async () => {
    await fs.rm(path.join(shelfDir, 'Lore'), { recursive: true });
    expect(await deleteStoreFileAtPath(shelf, 'Lore/a.md')).toMatchObject({ status: 'deleted' });
    expect(await deleteFolder({ mountPointId: shelf, relativePath: 'Lore', recursive: true })).toMatchObject({ deletedFiles: 1 });
    expect((await indexed()).files.map((file) => file.path)).toEqual(['Mix/a.md', 'Mix/harbor.webp']);
  });
});
