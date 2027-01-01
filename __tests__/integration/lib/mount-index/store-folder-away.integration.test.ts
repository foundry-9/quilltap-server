/**
 * A folder-backed store whose own folder is not there (an unplugged drive, a
 * network share that is not connected) reads as if everything in it were gone.
 * A delete or a move then changed the index and said it had worked, and the
 * files came back at the next scan as new ones, without their link ids,
 * captions and chunks. A real instance, real folders, and the store's folder
 * renamed away.
 */

import '../../../helpers/real-instance-mocks';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { getGeneralMountPointId } from '@/lib/instance-settings';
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

  describe.each([
    ['doc_list_files', {}, 'No files found'],
    ['doc_grep', { query: 'lanterns' }, 'No matches found'],
  ])('%s', (tool, input, nothing) => {
    /** A character whose reach is these stores, as a member of their project would have it. */
    const reaching = (...ids: string[]) => ({
      userId: 'user-1',
      characterId: 'char-mirela',
      mountPool: {
        characterMountPointId: null, participantMountPointIds: [], groupMountPointIds: [],
        projectMountPointIds: ids, globalMountPointId: null,
      },
    });
    const ask = (more: object, context: object = reaching(shelf, annex)) =>
      executeDocEditTool(tool, { ...input, ...more } as never, context as never);
    const away = () => ({ storeName: `Shelf ${counter}`, at: '', reason: 'store-unreachable' });

    it.each([['the operator', { userId: 'user-1', operatorOverride: true }], ['a character', undefined]])(
      'fails for %s with the store\'s sentence when that store was asked for', async (_who, context) => {
        await unplug();
        for (const more of [{ mount_point: shelf }, { mount_point: shelf, path: 'Lore', folder: 'Lore' }]) {
          const answer = await ask(more, context ?? reaching(shelf, annex));
          expect(answer).toMatchObject({ success: false, error: expect.stringContaining("The store's folder") });
          expect(answer.formattedText).not.toContain(nothing);
        }
        await plugIn();
        expect(await ask({ mount_point: shelf })).toMatchObject({ success: true });
      });

    it('answers from the other stores, and names the one that is away', async () => {
      expect((await ask({})).formattedText).not.toContain('Could not be read');
      await unplug();
      const answer = await ask({});
      expect(answer).toMatchObject({ success: true, result: { unread: [away()] } });
      expect(answer.formattedText).toContain('Tides/d.md');
      expect(answer.formattedText).toContain(`Could not be read`);
      expect(answer.formattedText).toContain(`"Shelf ${counter}"`);
      // Whether an upload stands behind a file, or is in a hidden place, is for the disk to say.
      expect(answer.formattedText).not.toContain('harbor.webp');
      expect(answer.formattedText).not.toContain(root);
    });

    it('asks for the folder of the store first, and looks at nothing in it when it is away', async () => {
      await unplug();
      const spy = jest.spyOn(fs, 'readdir');
      try {
        expect((await ask({})).result).toMatchObject({ unread: [away()] });
        const read = spy.mock.calls.map(([folder]) => String(folder));
        expect(read).toContain(path.join(root, 'annex'));
        expect(read).not.toContain(shelfDir);
      } finally {
        spy.mockRestore();
      }
    });

    it('does not say that nothing is there when it is the only store in reach', async () => {
      await unplug();
      const answer = await ask({}, reaching(shelf));
      expect(answer).toMatchObject({ success: true, result: { unread: [away()] } });
      expect(answer.formattedText).toContain(`${nothing}`);
      expect(answer.formattedText).toContain('in what could be read');
      expect(answer.formattedText).toContain(`"Shelf ${counter}"`);
    });

    it('says so when the drive goes while the store is being read', async () => {
      const real = fs.readdir.bind(fs) as (...args: unknown[]) => Promise<unknown>;
      const spy = jest.spyOn(fs, 'readdir').mockImplementation((async (...args: unknown[]) => {
        const entries = await real(...args);
        if (args[0] === shelfDir) await unplug();
        return entries;
      }) as never);
      try {
        expect(await ask({})).toMatchObject({ success: true, result: { unread: [away()] } });
        await plugIn();
        expect(await ask({ mount_point: shelf })).toMatchObject({ success: false, error: expect.stringContaining("The store's folder") });
      } finally {
        spy.mockRestore();
      }
    });
  });

  it('a listing of Quilltap General by its scope fails the same way', async () => {
    const { docMountPoints } = getRepositories();
    const general = (await getGeneralMountPointId())!;
    const before = (await docMountPoints.findById(general))!;
    await docMountPoints.update(general, { mountType: 'filesystem', basePath: shelfDir });
    try {
      await unplug();
      const answer = await executeDocEditTool('doc_list_files', { scope: 'general' } as never, { userId: 'user-1', operatorOverride: true } as never);
      expect(answer).toMatchObject({ success: false, error: expect.stringContaining("The store's folder") });
    } finally {
      await docMountPoints.update(general, { mountType: before.mountType, basePath: before.basePath });
    }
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
