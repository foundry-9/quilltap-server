/**
 * A symbolic link in a folder-backed store is moved, renamed and deleted as the
 * link it is; the file it leads to is never touched (#1126). The document
 * tools' path resolver follows a link, which reads and writes need, and a move
 * given that path took the linked-to file away and left the link broken. A real
 * instance, a real folder and the real doors.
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
import { deleteDocument, readDocument, renameDocument, writeDocument } from '@/lib/documents/core';
import { resolveOperatorDocPathInStore, STANDALONE_ACCESS_CONTEXT } from '@/lib/documents/operator-doc-actions';
import { renameDocumentResponse } from '@/lib/documents/operator-doc-http';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { copyFile, deleteFile, linkFile, moveFile, writeFile } from '@/lib/mount-index/file-ops';
import { createFolder, deleteFolder, moveFolder } from '@/lib/mount-index/folder-ops';
import { applyDiskAction } from '@/lib/mount-index/sync/apply-disk';
import { processMountFile, scanMountPoint } from '@/lib/mount-index/scanner';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';

const TEXT = '# The quay\n\nLanterns hang along the quay until the last boat is in.\n';

let instance: RealInstance;
let root: string;
let shelf: string;
let shelfDir: string;
let annexDir: string;
let annex: string;
let counter = 0;

async function makeStore(name: string, basePath: string): Promise<string> {
  return (await getRepositories().docMountPoints.create({
    name, basePath, mountType: 'filesystem', storeType: 'documents', includePatterns: [], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never)).id;
}

const inShelf = (relativePath: string) => path.join(shelfDir, relativePath);
const read = (relativePath: string) => fs.readFile(inShelf(relativePath), 'utf-8');
const isLink = async (relativePath: string) => (await fs.lstat(inShelf(relativePath))).isSymbolicLink();
const isThere = (relativePath: string) => fs.lstat(inShelf(relativePath)).then(() => true, () => false);
const names = async (folder: string) => (await fs.readdir(inShelf(folder))).sort();
const at = (relativePath: string) => resolveOperatorDocPathInStore(shelf, relativePath);
const links = () => getRepositories().docMountFileLinks;
/** A move's refresh of the index runs after it answers: let one that should not have started finish. */
const letRefreshFinish = () => new Promise((resolve) => setTimeout(resolve, 250));

const moveWithTool = (from: string, to: string) => executeDocEditTool(
  'doc_move_file',
  { scope: 'document_store', mount_point: shelf, path: from, new_path: to },
  { userId: 'user-1', operatorOverride: true } as never,
);

const renameInDocumentMode = async (from: string, to: string) => renameDocumentResponse(
  STANDALONE_ACCESS_CONTEXT,
  await at(from),
  { scope: 'document_store', mountPoint: shelf, oldFilePath: from, newFilePath: to },
  { subject: 'document', fields: {} },
);

const moveInBrowser = (from: string, to: string, destMountPointId = shelf) =>
  moveFile({ sourceMountPointId: shelf, sourcePath: from, destMountPointId, destPath: to });

/** What the index holds of the linked-to file: its entry, caption and chunks. */
async function indexedQuay() {
  const link = await links().findByMountPointAndPath(shelf, 'kept/quay.md');
  if (!link) return null;
  const chunks = await getRepositories().docMountChunks.findByLinkId(link.id);
  return { id: link.id, sha256: link.sha256, description: link.description, chunks: chunks.map((c) => c.id).sort() };
}

beforeAll(async () => {
  instance = await startRealInstance('symbolic-links');
}, 240_000);

afterAll(async () => {
  await instance?.stop();
});

const canLinkSymbolically = process.platform !== 'win32';
(canLinkSymbolically ? describe : describe.skip)('a symbolic link in a folder-backed store', () => {
  let before: NonNullable<Awaited<ReturnType<typeof indexedQuay>>>;

  beforeEach(async () => {
    counter += 1;
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'symbolic-links-')));
    shelfDir = path.join(root, 'shelf');
    annexDir = path.join(root, 'annex');
    await fs.mkdir(inShelf('kept'), { recursive: true });
    await fs.mkdir(inShelf('drafts'));
    await fs.mkdir(annexDir);
    await fs.writeFile(inShelf('kept/quay.md'), TEXT);
    await fs.symlink('../kept/quay.md', inShelf('drafts/quay.md'));
    shelf = await makeStore(`Shelf ${counter}`, shelfDir);
    annex = await makeStore(`Annex ${counter}`, annexDir);

    const store = (await getRepositories().docMountPoints.findById(shelf))!;
    await processMountFile(store, inShelf('kept/quay.md'), 'kept/quay.md');
    const indexed = (await links().findByMountPointAndPath(shelf, 'kept/quay.md'))!;
    await links().update(indexed.id, { description: 'The harbor at dusk' } as never);
    before = (await indexedQuay())!;
    expect(before.chunks.length).toBeGreaterThan(0);
  });

  afterEach(async () => {
    await letRefreshFinish();
    for (const id of [shelf, annex]) await getRepositories().docMountPoints.update(id, { enabled: false });
    await fs.rm(root, { recursive: true, force: true });
  });

  describe.each([
    ['doc_move_file', async (from: string, to: string) => { expect(await moveWithTool(from, to)).toMatchObject({ success: true }); }],
    ['a rename in Document Mode', async (from: string, to: string) => { expect(await renameInDocumentMode(from, to)).toEqual({ ok: true }); }],
    ['the store browser', async (from: string, to: string) => { await moveInBrowser(from, to); }],
  ])('moved by %s', (_door, move) => {
    it('goes to its new name, and the file it leads to stays with its index entry', async () => {
      await move('drafts/quay.md', 'drafts/other.md');
      await letRefreshFinish();

      expect(await read('kept/quay.md')).toBe(TEXT);
      expect(await isLink('kept/quay.md')).toBe(false);
      expect(await names('drafts')).toEqual(['other.md']);
      expect(await fs.readlink(inShelf('drafts/other.md'))).toBe('../kept/quay.md');
      expect(await read('drafts/other.md')).toBe(TEXT);

      expect(await indexedQuay()).toEqual(before);
      expect(await links().findByMountPointAndPath(shelf, 'drafts/other.md')).toBeNull();
      await scanMountPoint((await getRepositories().docMountPoints.findById(shelf))!);
      expect(await indexedQuay()).toEqual(before);
    });

    it('is respelled by a rename that changes only letter case', async () => {
      await move('drafts/quay.md', 'drafts/Quay.md');

      expect(await names('drafts')).toEqual(['Quay.md']);
      expect(await isLink('drafts/Quay.md')).toBe(true);
      expect(await names('kept')).toEqual(['quay.md']);
      expect(await read('drafts/Quay.md')).toBe(TEXT);
      expect(await indexedQuay()).toEqual(before);
    });

    it.each([
      ['a deeper folder', 'drafts/late/evening/quay.md', '../../../kept/quay.md'],
      ['the top of the store', 'quay.md', 'kept/quay.md'],
      ['the folder of the file it leads to', 'kept/again.md', 'quay.md'],
    ])('still leads to the same file from %s', async (_where, to, text) => {
      await move('drafts/quay.md', to);

      expect(await fs.readlink(inShelf(to))).toBe(text);
      expect(await read(to)).toBe(TEXT);
      expect(await read('kept/quay.md')).toBe(TEXT);
      expect(await isThere('drafts/quay.md')).toBe(false);
    });

    it('keeps an absolute target as it is written', async () => {
      await fs.symlink(inShelf('kept/quay.md'), inShelf('drafts/absolute.md'));

      await move('drafts/absolute.md', 'drafts/late/absolute.md');

      expect(await fs.readlink(inShelf('drafts/late/absolute.md'))).toBe(inShelf('kept/quay.md'));
      expect(await read('drafts/late/absolute.md')).toBe(TEXT);
    });
  });

  it('is rewritten for where a linked folder really is', async () => {
    await fs.mkdir(inShelf('deep/er/folder'), { recursive: true });
    await fs.symlink('deep/er/folder', inShelf('short'));

    expect(await moveWithTool('drafts/quay.md', 'short/quay.md')).toMatchObject({ success: true });

    expect(await fs.readlink(inShelf('deep/er/folder/quay.md'))).toBe('../../../kept/quay.md');
    expect(await read('short/quay.md')).toBe(TEXT);
  });

  it('is not moved into a store that does not hold the file it leads to', async () => {
    await expect(moveInBrowser('drafts/quay.md', 'quay.md', annex))
      .rejects.toMatchObject({ code: 'UNSUPPORTED', message: expect.stringContaining('not in the destination store') });

    expect(await fs.readdir(annexDir)).toEqual([]);
    expect(await fs.readlink(inShelf('drafts/quay.md'))).toBe('../kept/quay.md');
    expect(await read('kept/quay.md')).toBe(TEXT);
  });

  it('holds its path, broken or not: a file moved there is refused, and nothing is made at the target', async () => {
    await fs.writeFile(inShelf('drafts/tide.md'), 'tide');
    await fs.symlink('../kept/gone.md', inShelf('drafts/broken.md'));

    for (const taken of ['drafts/broken.md', 'drafts/quay.md']) {
      expect(await moveWithTool('drafts/tide.md', taken))
        .toMatchObject({ success: false, error: expect.stringContaining('Destination already exists') });
      expect(await renameDocument(await at('drafts/tide.md'), await at(taken))).toEqual({ ok: false, reason: 'destination-taken' });
      await expect(moveInBrowser('drafts/tide.md', taken)).rejects.toMatchObject({ code: 'DEST_EXISTS' });
    }

    expect(await read('drafts/tide.md')).toBe('tide');
    expect(await names('kept')).toEqual(['quay.md']);
    expect(await fs.readlink(inShelf('drafts/broken.md'))).toBe('../kept/gone.md');
  });

  it('is not moved onto the file it leads to, nor onto itself', async () => {
    for (const to of ['kept/quay.md', 'drafts/quay.md']) {
      expect(await renameDocument(await at('drafts/quay.md'), await at(to))).toEqual({ ok: false, reason: 'destination-taken' });
    }
    expect(await read('kept/quay.md')).toBe(TEXT);
    expect(await isLink('drafts/quay.md')).toBe(true);
  });

  it('is not moved when it is outside the store itself, reached through a linked folder', async () => {
    await fs.symlink(path.join(shelfDir, 'kept/quay.md'), path.join(annexDir, 'back.md'));
    await fs.symlink(annexDir, inShelf('annex'));

    expect((await readDocument(await at('annex/back.md'))).content).toBe(TEXT);
    expect(await moveWithTool('annex/back.md', 'drafts/back.md'))
      .toMatchObject({ success: false, error: expect.stringContaining('outside the store') });

    expect(await fs.readdir(annexDir)).toEqual(['back.md']);
    expect(await names('drafts')).toEqual(['quay.md']);
    expect(await read('kept/quay.md')).toBe(TEXT);
  });

  it('is written through: the target changes and the link stays', async () => {
    await writeDocument(await at('drafts/quay.md'), 'rewritten');

    expect(await read('kept/quay.md')).toBe('rewritten');
    expect(await fs.readlink(inShelf('drafts/quay.md'))).toBe('../kept/quay.md');
  });

  it('is deleted alone: the target stays, with its index entry', async () => {
    expect(await deleteDocument(await at('drafts/quay.md'))).toBe('deleted');
    await fs.symlink('../kept/quay.md', inShelf('drafts/quay.md'));
    expect(await deleteFile({ mountPointId: shelf, relativePath: 'drafts/quay.md' })).toMatchObject({ deleted: true });

    expect(await names('drafts')).toEqual([]);
    expect(await read('kept/quay.md')).toBe(TEXT);
    expect(await indexedQuay()).toEqual(before);
  });

  it('is refused when it points outside the store', async () => {
    await fs.writeFile(path.join(annexDir, 'secret.md'), 'secret');
    await fs.symlink('../../annex/secret.md', inShelf('drafts/out.md'));

    await expect(at('drafts/out.md')).rejects.toMatchObject({ code: 'TRAVERSAL_ATTEMPT' });
    expect(await moveWithTool('drafts/out.md', 'drafts/in.md')).toMatchObject({ success: false });
    await expect(moveInBrowser('drafts/out.md', 'drafts/in.md')).rejects.toMatchObject({ code: 'INVALID_PATH' });

    expect(await fs.readFile(path.join(annexDir, 'secret.md'), 'utf-8')).toBe('secret');
    expect(await isLink('drafts/out.md')).toBe(true);
  });

  it('changes nothing for a regular file, one in a linked folder, or one renamed by letter case', async () => {
    expect(await moveWithTool('kept/quay.md', 'kept/pier.md')).toMatchObject({ success: true });
    await letRefreshFinish();
    expect(await read('kept/pier.md')).toBe(TEXT);
    expect(await links().findByMountPointAndPath(shelf, 'kept/pier.md')).toMatchObject({ id: before.id });

    expect(await moveWithTool('kept/pier.md', 'kept/Pier.md')).toMatchObject({ success: true });
    expect(await names('kept')).toEqual(['Pier.md']);

    await fs.symlink('kept', inShelf('alias'));
    expect(await moveWithTool('alias/Pier.md', 'alias/mole.md')).toMatchObject({ success: true });
    expect(await names('kept')).toEqual(['mole.md']);
    expect(await isLink('kept/mole.md')).toBe(false);
    expect(await isLink('alias')).toBe(true);
  });

  describe('that is outside the store itself, in a linked folder, and leads back in', () => {
    const OUTSIDE = { code: 'INVALID_PATH', message: expect.stringContaining('outside the store') };
    const quay = () => path.join(shelfDir, 'kept/quay.md');
    let database: string;

    /** The outside folder and the files in the store are as `beforeEach` left them. */
    async function expectNothingChanged() {
      expect((await fs.readdir(annexDir)).sort()).toEqual(['back.md', 'backdir', 'gone.md']);
      expect(await fs.readlink(path.join(annexDir, 'back.md'))).toBe(quay());
      expect(await fs.readlink(path.join(annexDir, 'backdir'))).toBe(inShelf('hollow'));
      expect(await names('kept')).toEqual(['quay.md']);
      expect(await names('drafts')).toEqual(['quay.md']);
      expect(await names('.')).toEqual(['annex', 'drafts', 'hollow', 'kept']);
      expect(await read('kept/quay.md')).toBe(TEXT);
      expect(await indexedQuay()).toEqual(before);
    }

    beforeEach(async () => {
      await fs.mkdir(inShelf('hollow'));
      await fs.symlink(quay(), path.join(annexDir, 'back.md'));
      await fs.symlink(inShelf('kept/gone.md'), path.join(annexDir, 'gone.md'));
      await fs.symlink(inShelf('hollow'), path.join(annexDir, 'backdir'));
      await fs.symlink(annexDir, inShelf('annex'));
      database = await makeStore(`Ledger ${counter}`, '');
      await getRepositories().docMountPoints.update(database, { mountType: 'database' });
    });

    it('is not deleted, by any door', async () => {
      await expect(deleteFile({ mountPointId: shelf, relativePath: 'annex/back.md' })).rejects.toMatchObject(OUTSIDE);
      await expect(deleteDocument(await at('annex/back.md'))).rejects.toMatchObject(OUTSIDE);
      const answer = await executeDocEditTool(
        'doc_delete_file',
        { scope: 'document_store', mount_point: shelf, path: 'annex/back.md' },
        { userId: 'user-1', operatorOverride: true } as never,
      );
      expect(answer).toMatchObject({ success: false, error: expect.stringContaining('outside the store') });
      expect(JSON.stringify(answer)).not.toContain(root);
      await expectNothingChanged();
    });

    it('keeps an index entry at its path when its delete is refused', async () => {
      const row = (await links().findByMountPointAndPath(shelf, 'kept/quay.md'))!;
      await links().addLinkAt(row.id, { mountPointId: shelf, relativePath: 'annex/back.md', fileName: 'back.md', folderId: null });
      const held = await links().findByMountPointAndPath(shelf, 'annex/back.md');
      expect(held).not.toBeNull();

      await expect(deleteFile({ mountPointId: shelf, relativePath: 'annex/back.md' })).rejects.toMatchObject(OUTSIDE);

      expect(await links().findByMountPointAndPath(shelf, 'annex/back.md')).toMatchObject({ id: held!.id });
    });

    it('is not moved, within the store or to a store of either kind', async () => {
      const other = path.join(root, 'other');
      await fs.mkdir(other);
      const otherStore = await makeStore(`Other ${counter}`, other);

      for (const dest of [shelf, otherStore, database]) {
        await expect(moveInBrowser('annex/back.md', 'drafts/back.md', dest)).rejects.toMatchObject(OUTSIDE);
        expect(await links().findByMountPointAndPath(dest, 'drafts/back.md')).toBeNull();
      }
      expect(await fs.readdir(other)).toEqual([]);
      await getRepositories().docMountPoints.update(otherStore, { enabled: false });
      await expectNothingChanged();
    });

    it('is not replaced by a forced write, copy or upload', async () => {
      await fs.writeFile(inShelf('hollow/tide.md'), 'tide');

      await expect(writeFile({ mountPointId: shelf, relativePath: 'annex/back.md', data: Buffer.from('new'), force: true }))
        .rejects.toMatchObject(OUTSIDE);
      await expect(copyFile({
        sourceMountPointId: shelf, sourcePath: 'hollow/tide.md', destMountPointId: shelf, destPath: 'annex/back.md', force: true,
      })).rejects.toMatchObject(OUTSIDE);
      await expect(storeMountFile({ mountPointId: shelf, relativePath: 'annex/back.md', data: Buffer.from('new'), force: true }))
        .rejects.toMatchObject(OUTSIDE);
      await expectNothingChanged();
    });

    it('is not taken as a free place by a move, a copy or a hard link, when it is broken', async () => {
      const ends = { sourceMountPointId: shelf, sourcePath: 'kept/quay.md', destMountPointId: shelf, destPath: 'annex/gone.md' };
      for (const operation of [moveFile, copyFile, linkFile]) await expect(operation(ends)).rejects.toMatchObject(OUTSIDE);
      await expect(linkFile({ ...ends, sourcePath: 'annex/back.md', destPath: 'drafts/back.md' })).rejects.toMatchObject(OUTSIDE);
      await expectNothingChanged();
    });

    it('is not moved, deleted or made as a folder', async () => {
      await expect(moveFolder({ mountPointId: shelf, fromPath: 'annex/backdir', toPath: 'moved' })).rejects.toMatchObject(OUTSIDE);
      await expect(moveFolder({ mountPointId: shelf, fromPath: 'hollow', toPath: 'annex/backdir' })).rejects.toMatchObject(OUTSIDE);
      for (const destMountPointId of [annex, database]) {
        await expect(moveFolder({ mountPointId: shelf, fromPath: 'annex/backdir', destMountPointId, toPath: 'moved' }))
          .rejects.toMatchObject(OUTSIDE);
      }
      for (const recursive of [false, true]) {
        await expect(deleteFolder({ mountPointId: shelf, relativePath: 'annex/backdir', recursive })).rejects.toMatchObject(OUTSIDE);
      }
      await expect(createFolder({ mountPointId: shelf, relativePath: 'annex/backdir' })).rejects.toThrow('escapes mount point boundary');
      expect(await getRepositories().docMountFolders.findByMountPointAndPath(database, 'moved')).toBeNull();
      await expectNothingChanged();
    });

    it('is not written, removed or made by a sync to the folder', async () => {
      const act = (kind: string, relativePath: string, bytes: Buffer | null = null) =>
        applyDiskAction(shelfDir, { kind, side: 'disk', relativePath } as never, bytes);

      await expect(act('modify', 'annex/back.md', Buffer.from('new'))).rejects.toThrow('outside the target');
      await expect(act('delete', 'annex/back.md')).rejects.toThrow('outside the target');
      await expect(act('rmdir', 'annex/backdir')).rejects.toThrow('outside the target');
      await expect(act('mkdir', 'annex/backdir')).rejects.toThrow('outside the target');
      await expectNothingChanged();
    });

    it('can still be read, copied from and written through', async () => {
      expect((await readDocument(await at('annex/back.md'))).content).toBe(TEXT);
      await copyFile({ sourceMountPointId: shelf, sourcePath: 'annex/back.md', destMountPointId: shelf, destPath: 'hollow/copy.md' });
      expect(await read('hollow/copy.md')).toBe(TEXT);

      await writeDocument(await at('annex/back.md'), 'rewritten');
      expect(await read('kept/quay.md')).toBe('rewritten');
      await storeMountFile({
        mountPointId: shelf, relativePath: 'annex/back.md', data: Buffer.from('again'), collisionStrategy: 'overwrite',
      });
      expect(await read('kept/quay.md')).toBe('again');
      expect(await fs.readlink(path.join(annexDir, 'back.md'))).toBe(quay());
    });
  });

  it('that is broken and goes up from a linked folder makes no file outside the store', async () => {
    await fs.symlink(annexDir, inShelf('annex'));
    await fs.symlink('annex/../new.md', inShelf('drafts-new.md'));

    await expect(storeMountFile({
      mountPointId: shelf, relativePath: 'drafts-new.md', data: Buffer.from('new'), collisionStrategy: 'overwrite',
    })).rejects.toMatchObject({ code: 'INVALID_PATH' });
    await expect(writeFile({ mountPointId: shelf, relativePath: 'drafts-new.md', data: Buffer.from('new'), force: true }))
      .rejects.toMatchObject({ code: 'INVALID_PATH' });
    await expect(at('drafts-new.md')).rejects.toMatchObject({ code: 'TRAVERSAL_ATTEMPT' });

    expect((await fs.readdir(root)).sort()).toEqual(['annex', 'shelf']);
    expect(await names('.')).toEqual(['annex', 'drafts', 'drafts-new.md', 'kept']);
  });

  it('does not keep an upload held in the database from being deleted when its folder now leaves the store', async () => {
    const upload = (relativePath: string) => storeMountFile({
      mountPointId: shelf, relativePath, data: Buffer.from([0, 1, 2, 3]), assetStorage: 'database',
    });
    const remove = (relativePath: string) => deleteFile({ mountPointId: shelf, relativePath });
    for (const name of ['pic.bin', 'held.bin', 'back.bin']) await upload(`annex/${name}`);
    await fs.rm(inShelf('annex'), { recursive: true, force: true });
    await fs.symlink(annexDir, inShelf('annex'));
    await fs.writeFile(path.join(annexDir, 'held.bin'), 'outside');
    await fs.symlink(inShelf('kept/quay.md'), path.join(annexDir, 'back.bin'));

    for (const name of ['pic.bin', 'held.bin', 'back.bin']) {
      expect((await links().findByMountPointAndPath(shelf, `annex/${name}`))?.source).toBe('database');
      expect(await remove(`annex/${name}`)).toMatchObject({ deleted: true });
      expect(await links().findByMountPointAndPath(shelf, `annex/${name}`)).toBeNull();
    }

    expect((await fs.readdir(annexDir)).sort()).toEqual(['back.bin', 'held.bin']);
    expect(await fs.readFile(path.join(annexDir, 'held.bin'), 'utf-8')).toBe('outside');
    await expect(remove('annex/back.bin')).rejects.toMatchObject({ code: 'INVALID_PATH' });
    expect(await read('kept/quay.md')).toBe(TEXT);
  });

  it('leaves every operation working in a linked folder that stays in the store, and in a store reached through a link', async () => {
    await fs.symlink('kept', inShelf('alias'));
    await fs.symlink(shelfDir, path.join(root, 'doorway'));
    const doorway = await makeStore(`Doorway ${counter}`, path.join(root, 'doorway'));

    for (const store of [shelf, doorway]) {
      const file = (relativePath: string) => ({ mountPointId: store, relativePath });
      const ends = (from: string, to: string) =>
        ({ sourceMountPointId: store, sourcePath: from, destMountPointId: store, destPath: to });
      await writeFile({ ...file('alias/tide.md'), data: Buffer.from('tide') });
      await writeFile({ ...file('alias/tide.md'), data: Buffer.from('ebb'), force: true });
      expect(await read('kept/tide.md')).toBe('ebb');
      await copyFile({ ...ends('kept/quay.md', 'alias/tide.md'), force: true });
      expect(await read('kept/tide.md')).toBe(TEXT);
      await linkFile(ends('alias/tide.md', 'alias/twin.md'));
      await moveFile(ends('alias/tide.md', 'alias/moved.md'));
      expect(await names('kept')).toEqual(['moved.md', 'quay.md', 'twin.md']);
      expect(await deleteFile(file('alias/moved.md'))).toMatchObject({ deleted: true });
      expect(await deleteDocument(await resolveOperatorDocPathInStore(store, 'alias/twin.md'))).toBe('deleted');

      await createFolder(file('alias/late'));
      await moveFolder({ mountPointId: store, fromPath: 'alias/late', toPath: 'alias/later' });
      await deleteFolder(file('alias/later'));
      expect(await names('kept')).toEqual(['quay.md']);
      expect(await isLink('alias')).toBe(true);

      await moveFile(ends('drafts/quay.md', 'drafts/other.md'));
      expect(await isLink('drafts/other.md')).toBe(true);
      expect(await deleteFile(file('drafts/other.md'))).toMatchObject({ deleted: true });
      await fs.symlink('../kept/quay.md', inShelf('drafts/quay.md'));
    }

    await getRepositories().docMountPoints.update(doorway, { enabled: false });
    expect(await read('kept/quay.md')).toBe(TEXT);
  });
});
