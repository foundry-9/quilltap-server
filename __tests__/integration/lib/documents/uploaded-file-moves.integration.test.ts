/**
 * An uploaded file (a picture, a PDF, a text file kept as it was uploaded) is
 * moved by `doc_move_file` and by a rename in Document Mode, as a document is
 * (#1131). Both asked only whether a document was at the path, and said that
 * the file was not found. A real instance and the real doors, in a
 * database-backed store and in a folder-backed one that keeps an upload's bytes
 * in the database.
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
import { logger } from '@/lib/logger';
import {
  deleteDocument, documentExists, DocumentConflictError, readDocument, readDocumentBytes, renameDocument, viewTargetFor, writeDocument,
} from '@/lib/documents/core';
import { resolveOperatorDocPathInStore, STANDALONE_ACCESS_CONTEXT } from '@/lib/documents/operator-doc-actions';
import { renameDocumentResponse } from '@/lib/documents/operator-doc-http';
import { copyFile, linkFile, moveFile, writeFile } from '@/lib/mount-index/file-ops';
import { copyFolder, deleteFolder, moveFolder } from '@/lib/mount-index/folder-ops';
import { readMountFile, readMountFileBytes } from '@/lib/mount-index/read-file';
import { processMountFile } from '@/lib/mount-index/scanner';
import { readStoredFileBytes } from '@/lib/files/stored-file-ref';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';

let instance: RealInstance;
let root: string;
let store: string;
let counter = 0;

const at = (relativePath: string) => resolveOperatorDocPathInStore(store, relativePath);
const linkAt = (relativePath: string) => getRepositories().docMountFileLinks.findByMountPointAndPath(store, relativePath);

/** Put a file in the store as an upload, whose bytes the database keeps in either kind of store. */
async function upload(relativePath: string, mimeType: string) {
  await storeMountFile({
    mountPointId: store,
    relativePath,
    data: Buffer.from(`the bytes of ${relativePath}`),
    originalMimeType: mimeType,
    description: 'The harbor at dusk',
    transcodeImages: false,
    extractText: false,
    treatNativeTextAsDocument: false,
    assetStorage: 'database',
  });
  return (await linkAt(relativePath))!;
}

const useTool = (name: string, input: object) => executeDocEditTool(
  name as never,
  { scope: 'document_store', mount_point: store, ...input } as never,
  { userId: 'user-1', operatorOverride: true } as never,
);
const moveWithTool = (from: string, to: string) => useTool('doc_move_file', { path: from, new_path: to });

/** The two ends of a store browser operation, in one store or into another. */
const ends = (sourcePath: string, destPath: string, destMountPointId = store) =>
  ({ sourceMountPointId: store, sourcePath, destMountPointId, destPath });

const createStore = async (name: string, mountType: 'database' | 'filesystem', basePath: string) =>
  (await getRepositories().docMountPoints.create({
    name, basePath, mountType, storeType: 'documents',
    includePatterns: [], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never)).id;

const renameInDocumentMode = async (from: string, to: string) => renameDocumentResponse(
  STANDALONE_ACCESS_CONTEXT,
  await at(from),
  { scope: 'document_store', mountPoint: store, oldFilePath: from, newFilePath: to },
  { subject: 'document', fields: {} },
);

beforeAll(async () => {
  instance = await startRealInstance('uploaded-file-moves');
}, 240_000);

afterAll(async () => {
  await instance?.stop();
});

describe.each(['database', 'filesystem'] as const)('an uploaded file in a %s store', (mountType) => {
  beforeEach(async () => {
    counter += 1;
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'uploaded-file-moves-')));
    store = await createStore(`Shelf ${counter}`, mountType, mountType === 'database' ? '' : root);
  });

  afterEach(async () => {
    await getRepositories().docMountPoints.update(store, { enabled: false });
    await fs.rm(root, { recursive: true, force: true });
  });

  it.each([
    ['a picture', 'Maps/harbor.webp', 'image/webp', 'Archive/harbor.webp'],
    ['a PDF', 'Maps/harbor.pdf', 'application/pdf', 'Archive/harbor.pdf'],
    ['a text file kept as it was uploaded', 'Maps/harbor.md', 'text/markdown', 'Archive/harbor.md'],
  ])('%s is moved by doc_move_file, link and caption with it', async (_what, from, mimeType, to) => {
    const before = await upload(from, mimeType);
    expect(await documentExists(await at(from))).toBe(true);

    expect(await moveWithTool(from, to)).toMatchObject({ success: true });

    expect(await linkAt(from)).toBeNull();
    expect(await linkAt(to)).toMatchObject({ id: before.id, fileId: before.fileId, description: 'The harbor at dusk' });
    const folder = await getRepositories().docMountFolders.findByMountPointAndPath(store, 'Archive');
    expect((await linkAt(to))!.folderId).toBe(folder!.id);
  });

  it('is renamed in Document Mode, and by a change of letter case alone', async () => {
    const before = await upload('Maps/harbor.webp', 'image/webp');

    expect(await renameInDocumentMode('Maps/harbor.webp', 'Maps/quay.webp')).toEqual({ ok: true });
    expect(await renameDocument(await at('Maps/quay.webp'), { ...(await at('Maps/quay.webp')), relativePath: 'Maps/Quay.webp' }))
      .toEqual({ ok: true });

    expect(await linkAt('Maps/quay.webp')).toMatchObject({ id: before.id, relativePath: 'Maps/Quay.webp', fileName: 'Quay.webp' });
  });

  it('follows the open document to its new name', async () => {
    await upload('Maps/harbor.webp', 'image/webp');
    const { chatDocuments } = getRepositories();
    const open = await chatDocuments.openDocument('6f0c1a52-1111-4222-8333-444455556666', {
      filePath: 'Maps/harbor.webp', scope: 'document_store', mountPoint: store, displayTitle: 'harbor.webp',
    });

    expect(await moveWithTool('Maps/harbor.webp', 'Archive/quay.webp')).toMatchObject({ success: true });

    expect(await chatDocuments.findById(open.id)).toMatchObject({ filePath: 'Archive/quay.webp', displayTitle: 'quay.webp' });
  });

  it('is refused a text name with the reason, and stays where it is', async () => {
    const before = await upload('Maps/harbor.webp', 'image/webp');

    expect(await moveWithTool('Maps/harbor.webp', 'Maps/harbor.md')).toMatchObject({
      success: false,
      error: expect.stringContaining('Maps/harbor.webp is not a text document and cannot take a text document\'s name'),
    });
    const renamed = await renameInDocumentMode('Maps/harbor.webp', 'Maps/harbor.md');
    expect(renamed).toMatchObject({ ok: false, response: { status: 400 } });

    expect(await linkAt('Maps/harbor.webp')).toMatchObject({ id: before.id });
    expect(await linkAt('Maps/harbor.md')).toBeNull();
  });

  it('is refused as an ordinary refusal, not logged as a fault', async () => {
    await upload('Maps/harbor.webp', 'image/webp');
    // The handler's own logger is a child made when its module loaded.
    const made = (logger.child as jest.Mock).mock.results.map((result) => result.value as { error: jest.Mock });
    for (const each of made) each.error.mockClear();
    expect(await moveWithTool('Maps/harbor.webp', 'Maps/harbor.md')).toMatchObject({ success: false });
    for (const each of made) expect(each.error).not.toHaveBeenCalled();
  });

  it('is not written over when it was uploaded again after it was read', async () => {
    await upload('Maps/harbor.md', 'text/markdown');
    const target = await at('Maps/harbor.md');
    const { mtime } = await readDocument(target);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await storeMountFile({
      mountPointId: store, relativePath: 'Maps/harbor.md', data: Buffer.from('a newer upload'), originalMimeType: 'text/markdown',
      collisionStrategy: 'overwrite', extractText: false, treatNativeTextAsDocument: false, assetStorage: 'database',
    });

    await expect(writeDocument(target, 'the text read earlier', mtime)).rejects.toBeInstanceOf(DocumentConflictError);
    const now = await readDocument(target);
    expect(now.content).toBe('a newer upload');
    await writeDocument(target, 'the next text', now.mtime);
    expect((await readDocument(target)).content).toBe('the next text');
  });

  it('is refused a path another file holds', async () => {
    const before = await upload('Maps/harbor.webp', 'image/webp');
    const other = await upload('Archive/harbor.webp', 'image/webp');

    expect(await moveWithTool('Maps/harbor.webp', 'Archive/harbor.webp'))
      .toMatchObject({ success: false, error: expect.stringContaining('Destination already exists') });

    expect(await linkAt('Maps/harbor.webp')).toMatchObject({ id: before.id });
    expect(await linkAt('Archive/harbor.webp')).toMatchObject({ id: other.id });
  });

  it('is still not found where there is none', async () => {
    expect(await moveWithTool('Maps/gone.webp', 'Archive/gone.webp'))
      .toMatchObject({ success: false, error: 'File not found: Maps/gone.webp' });
  });

  it('is deleted', async () => {
    await upload('Maps/harbor.webp', 'image/webp');

    expect(await deleteDocument(await at('Maps/harbor.webp'))).toBe('deleted');
    expect(await linkAt('Maps/harbor.webp')).toBeNull();
    expect(await deleteDocument(await at('Maps/harbor.webp'))).toBe('not-found');
  });

  it('is moved, renamed by letter case and copied from the store browser', async () => {
    const before = await upload('Maps/harbor.webp', 'image/webp');

    await copyFile(ends('Maps/harbor.webp', 'Archive/copy.webp'));
    expect((await readDocumentBytes(await at('Archive/copy.webp'))).data.toString()).toBe('the bytes of Maps/harbor.webp');

    expect(await moveFile(ends('Maps/harbor.webp', 'Archive/harbor.webp'))).toMatchObject({ destPath: 'Archive/harbor.webp' });
    await moveFile(ends('Archive/harbor.webp', 'Archive/Harbor.webp'));
    expect(await linkAt('Maps/harbor.webp')).toBeNull();
    expect(await linkAt('Archive/Harbor.webp')).toMatchObject({
      id: before.id, fileId: before.fileId, relativePath: 'Archive/Harbor.webp', description: 'The harbor at dusk',
    });
    await expect(moveFile(ends('Archive/Harbor.webp', 'Archive/copy.webp'))).rejects.toMatchObject({ code: 'DEST_EXISTS' });
    await expect(moveFile(ends('Archive/Harbor.webp', 'Archive/Harbor.md'))).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  });

  it('is read, edited and written over by the document tools when it is text', async () => {
    const before = await upload('Maps/harbor.md', 'text/markdown');

    expect(await useTool('doc_read_file', { path: 'Maps/harbor.md' }))
      .toMatchObject({ success: true, result: { content: 'the bytes of Maps/harbor.md' } });
    expect(await useTool('doc_str_replace', { path: 'Maps/harbor.md', find: 'bytes', replace: 'words' }))
      .toMatchObject({ success: true });
    expect((await readDocument(await at('Maps/harbor.md'))).content).toBe('the words of Maps/harbor.md');

    await upload('Maps/quay.md', 'text/markdown');
    expect(await useTool('doc_write_file', { path: 'Maps/quay.md', content: 'A new page about the quay.' }))
      .toMatchObject({ success: true });
    expect((await readDocument(await at('Maps/quay.md'))).content).toBe('A new page about the quay.');
    // The index follows a write to disk after the answer.
    let link = await linkAt('Maps/harbor.md');
    for (let tries = 0; link!.source !== mountType && tries < 100; tries += 1) {
      await new Promise(resolve => setTimeout(resolve, 50));
      link = await linkAt('Maps/harbor.md');
    }
    expect(link).toMatchObject({ id: before.id, description: 'The harbor at dusk', source: mountType });
  });

  it('is shown, not edited, when it is an .svg kept as a picture', async () => {
    await upload('Maps/harbor.svg', 'image/svg+xml');
    expect(await viewTargetFor(await at('Maps/harbor.svg'))).toMatchObject({ fileType: 'blob', relativePath: 'Maps/harbor.svg' });
    expect(await useTool('doc_write_file', { path: 'Maps/harbor.svg', content: 'not a drawing' }))
      .toMatchObject({ success: false, error: expect.stringContaining('kept as a picture') });
  });

  if (mountType === 'filesystem') {
    it('does not take a path a broken symbolic link has, and the link stays', async () => {
      const before = await upload('Maps/harbor.webp', 'image/webp');
      await fs.mkdir(path.join(root, 'Archive'));
      await fs.symlink(path.join(root, 'gone.webp'), path.join(root, 'Archive/harbor.webp'));

      expect(await moveWithTool('Maps/harbor.webp', 'Archive/harbor.webp'))
        .toMatchObject({ success: false, error: expect.stringContaining('Destination already exists') });
      await expect(moveFile(ends('Maps/harbor.webp', 'Archive/harbor.webp'))).rejects.toMatchObject({ code: 'DEST_EXISTS' });

      expect(await linkAt('Maps/harbor.webp')).toMatchObject({ id: before.id });
      expect(await fs.readdir(path.join(root, 'Archive'))).toEqual(['harbor.webp']);
    });

    it('has its bytes read by path and by link', async () => {
      for (const [name, mimeType] of [['harbor.webp', 'image/webp'], ['harbor.svg', 'image/svg+xml'], ['harbor.md', 'text/markdown']]) {
        const link = await upload(`Maps/${name}`, mimeType);
        const text = `the bytes of Maps/${name}`;
        expect((await readMountFileBytes(store, `Maps/${name}`)).bytes.toString()).toBe(text);
        expect(await readMountFile(store, `Maps/${name}`, { encoding: 'utf-8' }))
          .toMatchObject({ content: text, sha256: link.sha256, mtime: new Date(link.lastModified).getTime(), mimeType });
        expect((await readStoredFileBytes(link))?.bytes.toString()).toBe(text);
      }
      await expect(readMountFileBytes(store, 'Maps/gone.webp')).rejects.toMatchObject({ code: 'SOURCE_NOT_FOUND' });
    });

    it('is not taken for an empty folder\'s, and names what keeps the folder', async () => {
      await fs.mkdir(path.join(root, 'Maps'));
      const before = await upload('Maps/harbor.webp', 'image/webp');

      expect(await useTool('doc_delete_folder', { path: 'Maps' }))
        .toMatchObject({ success: false, error: expect.stringContaining('Maps/harbor.webp') });
      await expect(deleteFolder({ mountPointId: store, relativePath: 'Maps' })).rejects.toMatchObject({ code: 'CONFLICT' });

      expect(await fs.readdir(root)).toEqual(['Maps']);
      expect(await getRepositories().docMountFolders.findByMountPointAndPath(store, 'Maps')).toMatchObject({ id: before.folderId });
    });

    it('may be all a folder holds, and the folder is renamed, copied, moved out and deleted', async () => {
      const before = await upload('Maps/Old/harbor.webp', 'image/webp');
      await expect(moveFolder({ mountPointId: store, fromPath: 'Maps', toPath: 'Maps/Old/Maps' })).rejects.toMatchObject({ code: 'INVALID_PATH' });
      await moveFolder({ mountPointId: store, fromPath: 'Maps', toPath: 'maps' });
      await moveFolder({ mountPointId: store, fromPath: 'maps', toPath: 'Charts' });
      expect(await linkAt('Charts/Old/harbor.webp')).toMatchObject({ id: before.id });
      expect(await fs.readdir(root)).toEqual([]);

      await copyFolder({ mountPointId: store, fromPath: 'Charts', toPath: 'Copies' });
      expect(await fs.readFile(path.join(root, 'Copies/Old/harbor.webp'), 'utf-8')).toBe('the bytes of Maps/Old/harbor.webp');

      const other = await createStore(`Cellar ${counter}`, 'database', '');
      await moveFolder({ mountPointId: store, fromPath: 'Charts', destMountPointId: other, toPath: 'Charts' });
      const { docMountFileLinks, docMountFolders } = getRepositories();
      expect(await docMountFileLinks.findByMountPointAndPath(other, 'Charts/Old/harbor.webp')).not.toBeNull();
      expect(await linkAt('Charts/Old/harbor.webp')).toBeNull();

      await upload('Tides/Old/harbor.webp', 'image/webp');
      expect(await deleteFolder({ mountPointId: store, relativePath: 'Tides', recursive: true })).toMatchObject({ deletedFiles: 1 });
      expect(await linkAt('Tides/Old/harbor.webp')).toBeNull();
      const rows = (await docMountFolders.findByMountPointId(store)).map((row) => row.path);
      expect(rows.filter((row) => /^(maps|charts|tides)/i.test(row))).toEqual([]);
      await expect(moveFolder({ mountPointId: store, fromPath: 'Tides', toPath: 'Back' })).rejects.toMatchObject({ code: 'SOURCE_NOT_FOUND' });
    });

    it('leaves folders that are only rows, and a recursive delete takes them all', async () => {
      await upload('Maps/Old/Torn/harbor.webp', 'image/webp');
      await moveFile(ends('Maps/Old/Torn/harbor.webp', 'harbor.webp'));
      const folders = async () => (await getRepositories().docMountFolders.findByMountPointId(store)).map((row) => row.path).sort();
      expect(await folders()).toEqual(['Maps', 'Maps/Old', 'Maps/Old/Torn']);

      await expect(deleteFolder({ mountPointId: store, relativePath: 'Maps' })).rejects.toMatchObject({ code: 'CONFLICT' });
      expect(await deleteFolder({ mountPointId: store, relativePath: 'Maps', recursive: true })).toMatchObject({ deletedFiles: 0 });
      expect(await folders()).toEqual([]);
      expect(await linkAt('harbor.webp')).not.toBeNull();
      await expect(deleteFolder({ mountPointId: store, relativePath: 'Maps', recursive: true })).rejects.toMatchObject({ code: 'SOURCE_NOT_FOUND' });
    });

    describe('once deleted, leaves a folder that is only rows', () => {
      const foldersOf = async (id = store) =>
        (await getRepositories().docMountFolders.findByMountPointId(id)).map((row) => row.path).sort();
      const rowsOnly = async (folder: string) => {
        await upload(`${folder}/Old/quay.webp`, 'image/webp');
        expect(await deleteDocument(await at(`${folder}/Old/quay.webp`))).toBe('deleted');
      };
      beforeEach(() => rowsOnly('Maps'));

      it('which is renamed, by letter case too, and by doc_move_folder (#1146)', async () => {
        await moveFolder({ mountPointId: store, fromPath: 'Maps', toPath: 'maps' });
        expect(await foldersOf()).toEqual(['maps', 'maps/Old']);
        await moveFolder({ mountPointId: store, fromPath: 'maps', toPath: 'Charts' });
        expect(await foldersOf()).toEqual(['Charts', 'Charts/Old']);
        expect(await useTool('doc_move_folder', { path: 'Charts/Old', new_path: 'Older' })).toMatchObject({ success: true });
        expect(await foldersOf()).toEqual(['Charts', 'Older']);
        expect(await fs.readdir(root)).toEqual([]);
      });

      it.each(['database', 'filesystem'] as const)('which is copied and moved to a %s store, and deleted', async (otherType) => {
        const otherRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'uploaded-file-moves-other-'));
        const other = await createStore(`Annex ${counter}`, otherType, otherType === 'database' ? '' : otherRoot);
        const there = async () => (otherType === 'database'
          ? foldersOf(other)
          : (await fs.readdir(otherRoot, { recursive: true })).sort());
        try {
          await copyFolder({ mountPointId: store, fromPath: 'Maps', toPath: 'Copies' });
          expect(await fs.readdir(path.join(root, 'Copies'))).toEqual(['Old']);
          await copyFolder({ mountPointId: store, fromPath: 'Maps', destMountPointId: other, toPath: 'Copies' });
          expect(await foldersOf()).toEqual(expect.arrayContaining(['Maps', 'Maps/Old']));

          await moveFolder({ mountPointId: store, fromPath: 'Maps', destMountPointId: other, toPath: 'Maps' });
          expect(await there()).toEqual(['Copies', 'Copies/Old', 'Maps', 'Maps/Old']);
          expect((await foldersOf()).filter((row) => row.startsWith('Maps'))).toEqual([]);

          for (const relativePath of ['Copies', 'Maps']) await deleteFolder({ mountPointId: other, relativePath, recursive: true });
          await deleteFolder({ mountPointId: store, relativePath: 'Copies', recursive: true });
          expect([await there(), await foldersOf()]).toEqual([[], []]);
        } finally {
          await getRepositories().docMountPoints.update(other, { enabled: false });
          await fs.rm(otherRoot, { recursive: true, force: true });
        }
      });

      it('which is joined by a folder copied or moved to its path, but not by another that is only rows', async () => {
        await rowsOnly('Tides');
        await expect(moveFolder({ mountPointId: store, fromPath: 'Tides', toPath: 'Maps' })).rejects.toMatchObject({ code: 'DEST_EXISTS' });
        expect(await foldersOf()).toEqual(['Maps', 'Maps/Old', 'Tides', 'Tides/Old']);

        await fs.mkdir(path.join(root, 'Lore'));
        await copyFolder({ mountPointId: store, fromPath: 'Lore', toPath: 'Maps' });
        await moveFolder({ mountPointId: store, fromPath: 'Lore', toPath: 'Tides' });
        expect((await fs.readdir(root)).sort()).toEqual(['Maps', 'Tides']);
        await expect(copyFolder({ mountPointId: store, fromPath: 'Tides', toPath: 'Maps' })).rejects.toMatchObject({ code: 'DEST_EXISTS' });
      });

      it('which is left alone while the store\'s folder is away', async () => {
        const act = [
          () => moveFolder({ mountPointId: store, fromPath: 'Maps', toPath: 'Charts' }),
          () => copyFolder({ mountPointId: store, fromPath: 'Maps', toPath: 'Charts' }),
          () => deleteFolder({ mountPointId: store, relativePath: 'Maps', recursive: true }),
        ];
        await fs.rename(root, `${root}-away`);
        try {
          for (const each of act) await expect(each()).rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining("The store's folder") });
        } finally {
          await fs.rename(`${root}-away`, root);
        }
        expect(await foldersOf()).toEqual(['Maps', 'Maps/Old']);
      });

      it('unlike one taken off the disk whose files the index still has', async () => {
        await fs.mkdir(path.join(root, 'Lore'));
        await fs.writeFile(path.join(root, 'Lore/tides.md'), 'The tides at the quay.');
        const mount = (await getRepositories().docMountPoints.findById(store))!;
        await processMountFile(mount, path.join(root, 'Lore/tides.md'), 'Lore/tides.md');
        await fs.rm(path.join(root, 'Lore'), { recursive: true });
        await expect(moveFolder({ mountPointId: store, fromPath: 'Lore', toPath: 'Tales' })).rejects.toMatchObject({ code: 'SOURCE_NOT_FOUND' });
        expect(await linkAt('Lore/tides.md')).not.toBeNull();
      });
    });

    it('does not take the name of a folder the store lists', async () => {
      const before = await upload('Maps/harbor.webp', 'image/webp');
      await upload('Archive/quay.webp', 'image/webp');
      expect(await moveWithTool('Maps/harbor.webp', 'Archive'))
        .toMatchObject({ success: false, error: expect.stringContaining('Destination already exists') });
      expect(await linkAt('Maps/harbor.webp')).toMatchObject({ id: before.id });
    });

    it('gives its entry to a file that a forced write puts over it, and to no other', async () => {
      const before = await upload('Maps/harbor.webp', 'image/webp');
      await fs.mkdir(path.join(root, 'Maps'));
      await fs.writeFile(path.join(root, 'Maps/harbor.webp'), 'theirs');
      const mount = (await getRepositories().docMountPoints.findById(store))!;
      await processMountFile(mount, path.join(root, 'Maps/harbor.webp'), 'Maps/harbor.webp');
      expect(await linkAt('Maps/harbor.webp')).toMatchObject({ source: 'database', sha256: before.sha256 });

      await writeFile({ mountPointId: store, relativePath: 'Maps/harbor.webp', data: Buffer.from('new bytes'), force: true });
      expect(await linkAt('Maps/harbor.webp')).toMatchObject({
        id: before.id, source: 'filesystem', sha256: sha256OfBuffer(Buffer.from('new bytes')), description: 'The harbor at dusk',
      });
    });

    it('makes no folder on disk when it moves, and says why it cannot be hard-linked', async () => {
      await upload('Maps/harbor.webp', 'image/webp');
      await moveFile(ends('Maps/harbor.webp', 'Archive/harbor.webp'));
      expect(await fs.readdir(root)).toEqual([]);
      await expect(linkFile(ends('Archive/harbor.webp', 'Archive/twin.webp'))).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    });

    it.each(['database', 'filesystem'] as const)('moves into another store (%s) with its caption', async (otherType) => {
      const otherRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'uploaded-file-moves-other-'));
      const other = await createStore(`Annex ${counter}`, otherType, otherType === 'database' ? '' : otherRoot);
      try {
        await upload('Maps/harbor.pdf', 'application/pdf');
        await moveFile(ends('Maps/harbor.pdf', 'harbor.pdf', other));

        expect(await linkAt('Maps/harbor.pdf')).toBeNull();
        const { docMountFileLinks, docMountBlobs } = getRepositories();
        const moved = await docMountFileLinks.findByMountPointAndPath(other, 'harbor.pdf');
        expect(moved).toMatchObject({ description: 'The harbor at dusk' });
        expect((await docMountBlobs.readDataByFileId(moved!.fileId))?.toString()).toBe('the bytes of Maps/harbor.pdf');
      } finally {
        await getRepositories().docMountPoints.update(other, { enabled: false });
        await fs.rm(otherRoot, { recursive: true, force: true });
      }
    });

    it('does not take a path a file on disk has, whether or not that file is indexed', async () => {
      const before = await upload('Maps/harbor.webp', 'image/webp');
      await fs.mkdir(path.join(root, 'Archive'));
      await fs.writeFile(path.join(root, 'Archive/harbor.webp'), 'theirs');

      expect(await moveWithTool('Maps/harbor.webp', 'Archive/harbor.webp'))
        .toMatchObject({ success: false, error: expect.stringContaining('Destination already exists') });

      expect(await linkAt('Maps/harbor.webp')).toMatchObject({ id: before.id });
      expect(await fs.readFile(path.join(root, 'Archive/harbor.webp'), 'utf-8')).toBe('theirs');
    });
  }
});
