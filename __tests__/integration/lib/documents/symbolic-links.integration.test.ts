/**
 * A symbolic link in a folder-backed store is moved, renamed and deleted as the
 * link it is; the file it leads to is never touched (#1126). The document
 * tools' path resolver follows a link, which reads and writes need, and a move
 * given that path took the linked-to file away and left the link broken. A
 * write goes through the link, and is indexed as a write to the file it leads to
 * (#1135). A real
 * instance, a real folder and the real doors.
 */

import '../../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { letRefreshesEnd, letStrayRefreshLand, until } from '../../helpers/background-work';
import { getServerSession } from '@/lib/auth/session';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { startupState } from '@/lib/startup/startup-state';
import { getRepositories } from '@/lib/repositories/factory';
import { createDocument, deleteDocument, openDocumentsBeforeMove, readDocument, renameDocument, sweepChatDocumentsAfterMove, viewTargetFor, writeDocument } from '@/lib/documents/core';
import { resolveOperatorDocPathInStore, STANDALONE_ACCESS_CONTEXT } from '@/lib/documents/operator-doc-actions';
import { renameDocumentResponse, writeDocumentResponse } from '@/lib/documents/operator-doc-http';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { copyFile, deleteFile, linkFile, moveFile, writeFile } from '@/lib/mount-index/file-ops';
import { unlinkFileFromGroup } from '@/lib/mount-index/link-groups';
import { GET as FILES_GET } from '@/server/routes/v1/mount-points/[id]/files/[...path]/route';
import { copyFolder, createFolder, deleteFolder, moveFolder } from '@/lib/mount-index/folder-ops';
import { applyDiskAction } from '@/lib/mount-index/sync/apply-disk';
import { processMountFile, scanMountPoint } from '@/lib/mount-index/scanner';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';
import { deleteStoredFile, deleteStoreFileAtPath } from '@/lib/files/delete-stored-file';
import { closingOpenDocuments } from '@/lib/services/librarian-notifications/deleted-open-documents';
import { contentHiddenFromCharacters, documentHiddenFromCharacters } from '@/lib/services/librarian-notifications/writer';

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
  // What the one route handler called here asks for.
  Object.assign(startupState, { areMigrationsComplete: () => true });
  const { users } = getRepositories();
  if (!(await users.findById(SINGLE_USER_ID))) {
    await users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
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
    await letRefreshesEnd();
    await letStrayRefreshLand();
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
      await letStrayRefreshLand();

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

  describe('written through, with no watcher running (#1135)', () => {
    const NEW_TEXT = '# The quay\n\nThe last boat is in, and the lanterns are out.\n';
    const entryAt = (relativePath: string) => links().findByMountPointAndPath(shelf, relativePath);
    const pathsIndexed = async () => (await links().findByMountPointId(shelf)).map((l) => l.relativePath).sort();
    const chunkText = async (linkId: string) =>
      (await getRepositories().docMountChunks.findByLinkId(linkId)).map((c) => c.content).join('\n');
    /** An entry under a link, as earlier versions made. */
    const plantEntry = async (relativePath: string) => {
      await links().addLinkAt(before.id, {
        mountPointId: shelf, relativePath, fileName: path.posix.basename(relativePath), folderId: null,
      });
      expect(await entryAt(relativePath)).not.toBeNull();
    };

    const lastLine = (text: string) => text.trim().split('\n').pop()!;
    const quayHasText = async (text: string) => (await indexedQuay())?.sha256 === sha256OfBuffer(Buffer.from(text));
    /** The index follows a write after it answers: wait for what `expectOnlyQuayIndexed` asserts. */
    const untilOnlyQuayIndexed = (text: string) => until(async () =>
      (await quayHasText(text))
      && (await chunkText(before.id)).includes(lastLine(text))
      && (await pathsIndexed()).join() === 'kept/quay.md');

    async function expectOnlyQuayIndexed(text: string) {
      const now = (await indexedQuay())!;
      expect(now).toMatchObject({ id: before.id, description: 'The harbor at dusk', sha256: sha256OfBuffer(Buffer.from(text)) });
      expect(await chunkText(before.id)).toContain(lastLine(text));
      expect(await pathsIndexed()).toEqual(['kept/quay.md']);
    }

    beforeEach(async () => {
      await fs.symlink('kept', inShelf('alias'));
    });

    it.each([
      ['a link to the file', 'drafts/quay.md'],
      ['a linked folder', 'alias/quay.md'],
    ])('through %s: the file\'s own entry follows the text, and no other is made', async (_what, typed) => {
      await writeDocument(await at(typed), NEW_TEXT);
      await untilOnlyQuayIndexed(NEW_TEXT);
      await expectOnlyQuayIndexed(NEW_TEXT);

      const again = `${NEW_TEXT}\nA gull lands on the bollard.\n`;
      const stored = await storeMountFile({
        mountPointId: shelf, relativePath: typed, data: Buffer.from(again), collisionStrategy: 'overwrite',
      });
      expect(stored.linkId).toBe(before.id);
      await expectOnlyQuayIndexed(again);
    });

    it.each(['drafts/quay.md', 'alias/quay.md'])('drops an entry an earlier version left at %s', async (typed) => {
      await plantEntry(typed);
      await writeDocument(await at(typed), NEW_TEXT);
      await untilOnlyQuayIndexed(NEW_TEXT);
      await expectOnlyQuayIndexed(NEW_TEXT);

      await plantEntry(typed);
      await storeMountFile({ mountPointId: shelf, relativePath: typed, data: Buffer.from(TEXT), collisionStrategy: 'overwrite' });
      await expectOnlyQuayIndexed(TEXT);
    });

    it('leaves an upload the store keeps in the database under the link\'s path', async () => {
      await fs.rm(inShelf('alias'));
      await storeMountFile({ mountPointId: shelf, relativePath: 'alias/quay.md', data: Buffer.from('upload'), assetStorage: 'database' });
      await fs.rm(inShelf('alias'), { recursive: true, force: true });
      await fs.symlink('kept', inShelf('alias'));

      await writeDocument(await at('alias/quay.md'), NEW_TEXT);
      await until(() => quayHasText(NEW_TEXT));
      await letStrayRefreshLand();
      expect(await entryAt('alias/quay.md')).toMatchObject({ source: 'database' });
      expect(await indexedQuay()).toMatchObject({ id: before.id, sha256: sha256OfBuffer(Buffer.from(NEW_TEXT)) });
    });

    it('a file moved, copied or hard-linked into a linked folder is indexed where it is', async () => {
      await fs.mkdir(inShelf('hollow'));
      await moveInBrowser('kept/quay.md', 'hollow/quay.md');
      await moveInBrowser('hollow/quay.md', 'alias/moved.md');
      expect(await entryAt('kept/moved.md')).toMatchObject({ id: before.id, description: 'The harbor at dusk' });

      const ends = (to: string) => ({ sourceMountPointId: shelf, sourcePath: 'alias/moved.md', destMountPointId: shelf, destPath: to });
      await copyFile(ends('alias/copy.md'));
      await linkFile(ends('alias/twin.md'));
      expect(await pathsIndexed()).toEqual(['kept/copy.md', 'kept/moved.md', 'kept/twin.md']);
      const twin = (await entryAt('kept/twin.md'))!;
      expect(twin.linkGroupId).toBeTruthy();
      expect(await entryAt('kept/moved.md')).toMatchObject({ linkGroupId: twin.linkGroupId });

      // The other name of a hard-linked file follows a write through the folder.
      await writeDocument(await at('alias/twin.md'), NEW_TEXT);
      await until(async () => (await chunkText(before.id)).includes('the lanterns are out'));
      expect(await chunkText(before.id)).toContain('the lanterns are out');
    });

    it('a file deleted through a linked folder loses its entry, and one through a link does not', async () => {
      await deleteFile({ mountPointId: shelf, relativePath: 'drafts/quay.md' });
      expect(await indexedQuay()).toEqual(before);
      await deleteFile({ mountPointId: shelf, relativePath: 'alias/quay.md' });
      expect(await pathsIndexed()).toEqual([]);
    });

    describe.each([
      ['doc_move_file', async (from: string, to: string) => { expect(await moveWithTool(from, to)).toMatchObject({ success: true }); }],
      ['a rename in Document Mode', async (from: string, to: string) => { expect(await renameInDocumentMode(from, to)).toEqual({ ok: true }); }],
    ])('named through a linked folder for %s, a file takes its entry along', (_door, move) => {
      it.each([
        ['out of the folder', 'drafts/pier.md', 'drafts/pier.md'],
        ['within the folder', 'alias/pier.md', 'kept/pier.md'],
        ['by letter case only', 'alias/Quay.md', 'kept/Quay.md'],
      ])('%s', async (_where, to, indexedAt) => {
        await move('alias/quay.md', to);
        await until(async () => (await pathsIndexed()).join() === indexedAt);
        await letStrayRefreshLand();
        expect(await pathsIndexed()).toEqual([indexedAt]);
        expect(await entryAt(indexedAt)).toMatchObject({ id: before.id, description: 'The harbor at dusk' });
        expect((await getRepositories().docMountChunks.findByLinkId(before.id)).map((c) => c.id).sort()).toEqual(before.chunks);
      });

      it('and its own entry goes, not one an earlier version left under the linked folder', async () => {
        await plantEntry('alias/quay.md');
        await move('alias/quay.md', 'drafts/pier.md');
        await until(async () => (await entryAt('drafts/pier.md'))?.id === before.id && (await entryAt('kept/quay.md')) === null);
        await letStrayRefreshLand();
        expect(await entryAt('drafts/pier.md')).toMatchObject({ id: before.id, description: 'The harbor at dusk' });
        expect(await entryAt('kept/quay.md')).toBeNull();
      });
    });

    it.each([
      ['doc_move_file', async () => { await moveWithTool('alias/quay.md', 'drafts/pier.md'); }],
      ['the store browser', async () => { await moveInBrowser('alias/quay.md', 'drafts/pier.md'); }],
    ])('a document open by either of its paths follows a move that %s makes through a linked folder', async (_door, move) => {
      const { chats, chatDocuments } = getRepositories();
      const openAs = async (filePath: string) => {
        const chat = await chats.create({
          title: 'The harbor office', participants: [{ id: randomUUID(), type: 'CHARACTER', characterId: randomUUID(), controlledBy: 'user', displayOrder: 0, isActive: true, status: 'active', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }], tags: [], contextSummary: null,
        } as never);
        await chatDocuments.openDocument(chat.id, { filePath, scope: 'document_store', mountPoint: shelf, displayTitle: 'quay.md' });
        return chat.id;
      };
      const opened = [await openAs('kept/quay.md'), await openAs('alias/quay.md')];
      const pathsOpenIn = async (chatId: string) => (await chatDocuments.findByChatId(chatId)).map((d) => d.filePath);
      await move();
      await until(async () => (await Promise.all(opened.map(pathsOpenIn))).every((paths) => paths.join() === 'drafts/pier.md'));
      await letStrayRefreshLand();
      for (const chatId of opened) {
        expect(await pathsOpenIn(chatId)).toEqual(['drafts/pier.md']);
      }
    });

    it('a hard-linked file is found through a linked folder to list its places and to take it out of its group', async () => {
      await linkFile({ sourceMountPointId: shelf, sourcePath: 'kept/quay.md', destMountPointId: shelf, destPath: 'drafts/twin.md' });
      jest.mocked(getServerSession).mockResolvedValue({ user: { id: SINGLE_USER_ID } } as never);
      const response = await FILES_GET(
        new Request(`http://localhost/api/v1/mount-points/${shelf}/files/alias/quay.md?action=links`),
        { params: Promise.resolve({ id: shelf, path: ['alias', 'quay.md'] }) },
      );
      expect(response.status).toBe(200);
      const { locations } = await response.json();
      expect(locations).toEqual(expect.arrayContaining([
        expect.objectContaining({ relativePath: 'kept/quay.md', self: true, grouped: true }),
        expect.objectContaining({ relativePath: 'drafts/twin.md', self: false, grouped: true }),
      ]));

      expect(await unlinkFileFromGroup(shelf, 'alias/quay.md')).toMatchObject({ path: 'kept/quay.md', dissolved: true });
      expect((await entryAt('kept/quay.md'))?.linkGroupId ?? null).toBeNull();
    });

    it('a file shown read-only is shown under its own path', async () => {
      await fs.writeFile(inShelf('kept/latin.md'), Buffer.from([0x63, 0x61, 0x66, 0xe9]));
      const entry = await storeMountFile({
        mountPointId: shelf, relativePath: 'alias/latin.md', data: Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x21]), collisionStrategy: 'overwrite',
      });
      expect(entry.linkId).toBeTruthy();
      expect(await viewTargetFor(await at('alias/latin.md'))).toMatchObject({ relativePath: 'kept/latin.md', fileType: 'markdown' });
    });

    it('an upload kept in the database holds its path for a file put there through a linked folder', async () => {
      await storeMountFile({
        mountPointId: shelf, relativePath: 'kept/chart.md', data: Buffer.from('uploaded'), assetStorage: 'database', treatNativeTextAsDocument: false,
      });
      const upload = (await entryAt('kept/chart.md'))!;
      expect(upload.source).toBe('database');

      expect(await createDocument(await at('alias/chart.md'), 'new')).toEqual({ created: false });
      expect(await renameDocument(await at('kept/quay.md'), await at('alias/chart.md'))).toEqual({ ok: false, reason: 'destination-taken' });
      const taken = { code: 'DEST_EXISTS' };
      const ends = { sourceMountPointId: shelf, sourcePath: 'kept/quay.md', destMountPointId: shelf, destPath: 'alias/chart.md' };
      await expect(moveFile(ends)).rejects.toMatchObject(taken);
      await expect(copyFile(ends)).rejects.toMatchObject(taken);
      await expect(linkFile(ends)).rejects.toMatchObject(taken);
      await expect(writeFile({ mountPointId: shelf, relativePath: 'alias/chart.md', data: Buffer.from('new') })).rejects.toMatchObject(taken);
      await expect(storeMountFile({
        mountPointId: shelf, relativePath: 'alias/chart.md', data: Buffer.from('new'), collisionStrategy: 'error-if-exists',
      })).rejects.toMatchObject(taken);

      // A delete names what is at its own path, and nothing is there.
      expect(await deleteFile({ mountPointId: shelf, relativePath: 'alias/chart.md' })).toMatchObject({ deleted: false });
      expect(await names('kept')).toEqual(['quay.md']);
      expect((await readDocument(await at('kept/chart.md'))).content).toBe('uploaded');
      expect(await entryAt('kept/chart.md')).toMatchObject({ id: upload.id, source: 'database' });
    });

    it('a blob is not put over a document named through a linked folder, and a hidden one is not spoken of', async () => {
      await storeMountFile({
        mountPointId: shelf, relativePath: 'kept/secret.md', data: Buffer.from('---\ncharacter_read: false\n---\nHush.\n'),
      });
      const blobAt = (tool: 'doc_write_blob' | 'doc_delete_blob', name: string, context: object) => executeDocEditTool(
        tool,
        { mount_point: shelf, path: `alias/${name}`, ...(tool === 'doc_write_blob' ? { data_base64: Buffer.from('x').toString('base64'), mime_type: 'text/markdown' } : {}) },
        { userId: 'user-1', ...context } as never,
      );
      const operator = { operatorOverride: true };
      expect(await blobAt('doc_write_blob', 'quay.md', operator)).toMatchObject({ success: false, error: expect.stringContaining('already holds') });
      expect(await blobAt('doc_delete_blob', 'quay.md', operator)).toMatchObject({ success: false, error: expect.stringContaining('doc_delete_file') });

      const character = { characterId: 'char-1', mountPool: { participantMountPointIds: [], groupMountPointIds: [], projectMountPointIds: [shelf], globalMountPointId: null } };
      for (const [tool, what] of [['doc_write_blob', 'That path cannot be written'], ['doc_delete_blob', 'Blob not found']] as const) {
        expect(await blobAt(tool, 'secret.md', character)).toMatchObject({ success: false, error: expect.stringContaining(`${what}: alias/secret.md`) });
      }
      expect(await pathsIndexed()).toEqual(['kept/quay.md', 'kept/secret.md']);
    });

    /** The characters table answers that one character has this file as her portrait. */
    const withPortrait = async (linkId: string, work: (cleared: jest.SpyInstance) => Promise<void>, onAsk?: () => Promise<unknown>) => {
      const { characters } = getRepositories();
      let ask = onAsk;
      const uses = jest.spyOn(characters, 'findPictureUsers').mockImplementation((async (ids: string[]) => {
        const once = ask;
        ask = undefined;
        await once?.();
        return ids.includes(linkId) ? [{ linkId, characterId: 'char-1', name: 'Elspeth Varrow', usage: 'default' }] : [];
      }) as never);
      const update = jest.spyOn(characters, 'update').mockResolvedValue(null as never);
      try {
        await work(update);
      } finally {
        uses.mockRestore();
        update.mockRestore();
      }
    };

    it('a file in use is not deleted through a linked folder without asking', async () => {
      await withPortrait(before.id, async () => {
        expect(await deleteStoreFileAtPath(shelf, 'alias/quay.md')).toMatchObject({ status: 'in-use', linkId: before.id });
        // An entry an earlier version left there is not the file's.
        await plantEntry('alias/quay.md');
        expect(await deleteStoreFileAtPath(shelf, 'alias/quay.md')).toMatchObject({ status: 'in-use', linkId: before.id });
      });
      expect(await read('kept/quay.md')).toBe(TEXT);
      expect(await indexedQuay()).toEqual(before);
    });

    it('a file moved out of a linked folder in the store browser takes its entry along, to either kind of store', async () => {
      await moveInBrowser('alias/quay.md', 'drafts/pier.md');
      expect(await entryAt('drafts/pier.md')).toMatchObject({ id: before.id, description: 'The harbor at dusk' });
      expect(await pathsIndexed()).toEqual(['drafts/pier.md']);

      await moveInBrowser('drafts/pier.md', 'alias/pier.md');
      const database = await makeStore(`Archive ${counter}`, '');
      await getRepositories().docMountPoints.update(database, { mountType: 'database' });
      await moveInBrowser('alias/pier.md', 'pier.md', database);
      // A text document is its own description, so a database-backed store gives
      // it no caption (`carriesCaption`). An SVG is a picture too, and keeps its.
      expect(await links().findByMountPointAndPath(database, 'pier.md'))
        .toMatchObject({ source: 'database', fileType: 'markdown', sha256: before.sha256, description: '' });
      expect(await names('kept')).toEqual([]);
      expect(await pathsIndexed()).toEqual([]);

      const plan = await storeMountFile({
        mountPointId: shelf, relativePath: 'kept/plan.svg', data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
      });
      await links().update(plan.linkId!, { description: 'The harbor from above' } as never);
      await moveInBrowser('alias/plan.svg', 'plan.svg', database);
      expect(await links().findByMountPointAndPath(database, 'plan.svg')).toMatchObject({ source: 'database', description: 'The harbor from above' });
      expect(await names('kept')).toEqual([]);
      expect(await pathsIndexed()).toEqual([]);
    });

    it.each([
      ['a rename', async () => { expect(await renameDocument(await at('drafts/tide.md'), await at('alias/quay.md'))).toEqual({ ok: true }); }],
      ['the store browser', async () => { await moveInBrowser('drafts/tide.md', 'alias/quay.md'); }],
    ])('a file moved by %s onto the path of an entry whose file is gone keeps its own id and caption', async (_door, move) => {
      await fs.unlink(inShelf('kept/quay.md'));
      const tide = await storeMountFile({ mountPointId: shelf, relativePath: 'drafts/tide.md', data: Buffer.from('The tide is out.') });
      await links().update(tide.linkId!, { description: 'Low tide' } as never);

      await move();
      await until(async () => (await entryAt('kept/quay.md'))?.id === tide.linkId
        && (await chunkText(tide.linkId!)).includes('The tide is out.')
        && (await pathsIndexed()).join() === 'kept/quay.md');
      await letStrayRefreshLand();

      expect(await entryAt('kept/quay.md')).toMatchObject({ id: tide.linkId, description: 'Low tide' });
      expect(await chunkText(tide.linkId!)).toContain('The tide is out.');
      expect(await pathsIndexed()).toEqual(['kept/quay.md']);
    });

    it('a file moved while its delete was being prepared is deleted where it is, and only then leaves its uses', async () => {
      await withPortrait(before.id, async (cleared) => {
        cleared.mockImplementation((async () => { expect(await links().findByIdWithContent(before.id)).toBeNull(); return null; }) as never);
        expect(await deleteStoredFile(before.id, { dissociate: true })).toMatchObject({ status: 'deleted', relativePath: 'kept/pier.md' });
        expect(cleared).toHaveBeenCalledWith('char-1', { defaultImageId: null });
      }, () => moveInBrowser('kept/quay.md', 'kept/pier.md'));
      expect(await names('kept')).toEqual([]);
      expect(await pathsIndexed()).toEqual([]);
    });

    it('an upload whose folder became a link is deleted without the file now at its path', async () => {
      await fs.rm(inShelf('alias'));
      const upload = await storeMountFile({
        mountPointId: shelf, relativePath: 'alias/quay.md', data: Buffer.from('upload'), assetStorage: 'database',
      });
      await fs.rm(inShelf('alias'), { recursive: true, force: true });
      await fs.symlink('kept', inShelf('alias'));

      expect(await deleteStoredFile(upload.linkId!)).toMatchObject({ status: 'deleted' });
      expect(await entryAt('alias/quay.md')).toBeNull();
      expect(await read('kept/quay.md')).toBe(TEXT);
      expect(await indexedQuay()).toEqual(before);
    });

    it('an entry left under a link does not move to a path the store leaves out', async () => {
      await getRepositories().docMountPoints.update(shelf, { excludePatterns: ['private'] });
      await fs.mkdir(inShelf('private'));
      await fs.writeFile(inShelf('private/log.md'), 'old');
      await fs.symlink('../private/log.md', inShelf('drafts/log.md'));
      await plantEntry('drafts/log.md');

      await writeDocument(await at('drafts/log.md'), 'fresh');
      await until(async () => (await pathsIndexed()).join() === 'kept/quay.md');
      await letStrayRefreshLand();

      expect(await read('private/log.md')).toBe('fresh');
      expect(await pathsIndexed()).toEqual(['kept/quay.md']);
    });

    it('a document hidden from characters is known as hidden by every path that leads to it', async () => {
      await storeMountFile({
        mountPointId: shelf, relativePath: 'alias/secret.md', data: Buffer.from('---\ncharacter_read: false\n---\nHush.\n'),
      });
      await fs.symlink('../kept/secret.md', inShelf('drafts/secret.md'));
      for (const typed of ['kept/secret.md', 'alias/secret.md', 'drafts/secret.md']) {
        expect(await documentHiddenFromCharacters(shelf, typed)).toBe(true);
      }
      expect(await documentHiddenFromCharacters(shelf, 'alias/quay.md')).toBe(false);
      expect(await documentHiddenFromCharacters(shelf, 'alias/none.md')).toBe(false);
    });

    it('a hidden document is not announced in a chat when it is moved or deleted through a linked folder', async () => {
      const chat = await getRepositories().chats.create({
        title: 'The harbor office', participants: [{ id: randomUUID(), type: 'CHARACTER', characterId: randomUUID(), controlledBy: 'user', displayOrder: 0, isActive: true, status: 'active', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }], tags: [], contextSummary: null,
      } as never);
      const told = async () => JSON.stringify(await getRepositories().chats.getMessages(chat.id));
      const context = { userId: 'user-1', chatId: chat.id, operatorOverride: true } as never;
      for (const [name, front] of [['secret', '---\ncharacter_read: false\n---\n'], ['open', '']]) {
        await storeMountFile({ mountPointId: shelf, relativePath: `alias/${name}.md`, data: Buffer.from(`${front}Hush.\n`) });
        const target = { scope: 'document_store', mount_point: shelf };
        expect(await executeDocEditTool('doc_move_file', { ...target, path: `alias/${name}.md`, new_path: `alias/${name}-moved.md` }, context))
          .toMatchObject({ success: true });
        await letRefreshesEnd(); // the delete is not to meet it
        expect(await executeDocEditTool('doc_delete_file', { ...target, path: `alias/${name}-moved.md` }, context)).toMatchObject({ success: true });
      }
      expect(await told()).toContain('open-moved.md');
      expect(await told()).not.toContain('secret');
    });

    it('a regular file typed in another letter case keeps its one entry', async () => {
      const ignoresCase = await isThere('KEPT/QUAY.md');
      if (!ignoresCase) return;
      await writeDocument(await at('KEPT/QUAY.md'), NEW_TEXT);
      await until(() => quayHasText(NEW_TEXT));
      const [only, ...others] = await links().findByMountPointId(shelf);
      expect(others).toEqual([]);
      expect(only).toMatchObject({ id: before.id, sha256: sha256OfBuffer(Buffer.from(NEW_TEXT)) });
    });
  });

  describe('along the path of an open document (#1141)', () => {
    const openAs = async (filePath: string, mountPoint = shelf) => {
      const row = await getRepositories().chatDocuments.openDocument(randomUUID(), {
        filePath, scope: 'document_store', mountPoint, displayTitle: path.basename(filePath),
      });
      return row.id;
    };
    const openAt = async (id: string) => (await getRepositories().chatDocuments.findById(id))?.filePath;
    const readsAs = async (id: string) => (await readDocument(await at((await openAt(id))!))).content;
    const scan = async () => scanMountPoint((await getRepositories().docMountPoints.findById(shelf))!);
    const moveInStore = (fromPath: string, toPath: string) => moveFolder({ mountPointId: shelf, fromPath, toPath });

    beforeEach(async () => {
      await fs.symlink('kept', inShelf('alias'));
      await fs.mkdir(inShelf('kept/maps'));
      await fs.writeFile(inShelf('kept/maps/pier.md'), 'pier');
      await fs.writeFile(inShelf('kept/rope.md'), 'rope');
      await scan();
    });

    it.each([
      ['doc_move_file', async (from: string, to: string) => { expect(await moveWithTool(from, to)).toMatchObject({ success: true }); }],
      ['the store browser', async (from: string, to: string) => { await moveInBrowser(from, to); }],
    ])('follows a file that %s moves by its own path, or by another link', async (_door, move) => {
      await fs.symlink('kept', inShelf('second'));
      const here = [await openAs('alias/quay.md'), await openAs('alias/Quay.md'), await openAs('second/quay.md')];
      const elsewhere = await openAs('alias/quay.md', annex);
      const other = await openAs('alias/rope.md');

      await move('kept/quay.md', 'drafts/pier.md');
      for (const id of here) expect(await openAt(id)).toBe('drafts/pier.md');
      expect(await readsAs(here[0])).toBe(TEXT);

      await move('alias/rope.md', 'drafts/rope.md');
      expect(await openAt(other)).toBe('drafts/rope.md');
      expect(await openAt(elsewhere)).toBe('alias/quay.md');
    });

    it('follows a file whose name the disk spells its own way', async () => {
      await fs.writeFile(inShelf('kept/Caf\u00e9.md'), 'coffee');
      await scan();
      const id = await openAs('alias/Caf\u00e9.md');
      await moveInBrowser('kept/Caf\u00e9.md', 'kept/CAF\u00c9.md');
      expect(await openAt(id)).toBe('kept/CAF\u00c9.md');
      expect(await readsAs(id)).toBe('coffee');
    });

    it('follows a file to another store, and one whose whole folder goes there', async () => {
      const file = await openAs('alias/quay.md');
      const inFolder = await openAs('alias/maps/pier.md');
      await moveInBrowser('kept/quay.md', 'quay.md', annex);
      await moveFolder({ mountPointId: shelf, fromPath: 'kept/maps', destMountPointId: annex, toPath: 'atlas' });
      const { chatDocuments } = getRepositories();
      expect(await chatDocuments.findById(file)).toMatchObject({ filePath: 'quay.md', mountPoint: annex });
      expect(await chatDocuments.findById(inFolder)).toMatchObject({ filePath: 'atlas/pier.md', mountPoint: annex });
    });

    it('is one row when the chat had the file open by both paths', async () => {
      const { chatDocuments } = getRepositories();
      const chatId = randomUUID();
      for (const filePath of ['alias/quay.md', 'kept/quay.md']) {
        await chatDocuments.openDocument(chatId, { filePath, scope: 'document_store', mountPoint: shelf, displayTitle: 'quay.md' });
      }
      expect(await moveWithTool('kept/quay.md', 'drafts/pier.md')).toMatchObject({ success: true });
      expect((await chatDocuments.findByChatId(chatId)).map((d) => d.filePath)).toEqual(['drafts/pier.md']);
    });

    it('follows a folder moved inside the linked one, whichever path names it', async () => {
      const byLink = await openAs('alias/maps/pier.md');
      const byOwn = await openAs('kept/maps/pier.md');
      await moveInStore('kept/maps', 'atlas');
      for (const id of [byLink, byOwn]) expect(await openAt(id)).toBe('atlas/pier.md');
      expect(await readsAs(byLink)).toBe('pier');

      await moveInStore('atlas', 'kept/maps');
      const again = [await openAs('alias/maps/pier.md'), await openAs('kept/maps/pier.md')];
      await moveInStore('alias/maps', 'charts');
      for (const id of again) expect(await openAt(id)).toBe('charts/pier.md');
    });

    it('follows the linked folder itself, which leaves the link broken', async () => {
      const id = await openAs('alias/rope.md');
      const elsewhere = await openAs('alias/rope.md', annex);
      await moveInStore('kept', 'moved');
      expect(await openAt(id)).toBe('moved/rope.md');
      expect(await readsAs(id)).toBe('rope');
      expect(await openAt(elsewhere)).toBe('alias/rope.md');
    });

    it('gets the file\'s own path when only the link to it was in the moved folder', async () => {
      await fs.symlink('../../kept', inShelf('kept/maps/out'));
      await fs.symlink('kept/maps', inShelf('short'));
      const broken = await openAs('short/out/rope.md');
      const whole = await openAs('alias/rope.md');
      await moveInStore('kept/maps', 'atlas');
      expect(await openAt(broken)).toBe('kept/rope.md');
      expect(await readsAs(broken)).toBe('rope');
      // Its link still leads where it did.
      expect(await openAt(whole)).toBe('alias/rope.md');
    });

    it('follows a file or a folder though another document\'s link now goes round in a circle', async () => {
      const lost = [await openAs('loop/pier.md'), await openAs('loop/quay.md')];
      const file = await openAs('kept/quay.md');
      const fileByLink = await openAs('alias/quay.md');
      const inFolder = await openAs('alias/maps/pier.md');
      await fs.symlink('loop', inShelf('loop'));

      await moveInBrowser('alias/quay.md', 'quay.md');
      expect([await openAt(file), await openAt(fileByLink)]).toEqual(['quay.md', 'quay.md']);
      await moveInStore('kept/maps', 'atlas');
      expect(await openAt(inFolder)).toBe('atlas/pier.md');
      expect([await openAt(lost[0]), await openAt(lost[1])]).toEqual(['loop/pier.md', 'loop/quay.md']);
    });

    it('gets the file\'s own path when the move closes its link into a circle', async () => {
      // `ring` runs through the moved folder to `kept`, and leads to itself by the time it is asked again.
      await fs.symlink('../kept', inShelf('drafts/in'));
      await fs.symlink('drafts/in', inShelf('ring'));
      const byRing = await openAs('ring/rope.md');
      const other = await openAs('ring/maps/pier.md');
      const rename = fs.rename.bind(fs);
      const spy = jest.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
        await rename(from, to);
        if (String(from).endsWith('/drafts')) {
          await fs.unlink(inShelf('ring'));
          await fs.symlink('ring', inShelf('ring'));
        }
      });
      try {
        await moveInStore('drafts', 'atlas');
      } finally {
        spy.mockRestore();
      }
      expect([await openAt(byRing), await openAt(other)]).toEqual(['kept/rope.md', 'kept/maps/pier.md']);
    });

    it('stays with the link\'s new name when the link is what moves', async () => {
      const byLink = await openAs('alias/rope.md');
      const byOwn = await openAs('kept/rope.md');
      await moveInStore('alias', 'other');
      expect(await openAt(byLink)).toBe('other/rope.md');
      expect(await openAt(byOwn)).toBe('kept/rope.md');
    });

    it('is found in the job child as the job itself left it', async () => {
      const committed = await openAs('drafts/pier.md');
      const store = { scope: 'document_store', mountPoint: shelf, mountPointId: shelf };
      const chatId = randomUUID();
      const { __resetProxyCacheForTesting, flushPendingWrites, getChildRepositoriesProxy, runWithJobScope } =
        await import('@/lib/background-jobs/child/child-repositories-proxy');
      const before = process.env.QUILLTAP_JOB_CHILD;
      process.env.QUILLTAP_JOB_CHILD = '1';
      try {
        await runWithJobScope('job-1141', async () => {
          const repos = getChildRepositoriesProxy();
          // Neither is in the database yet: a row the job moved, and one it opened.
          await repos.chatDocuments.update(committed, { filePath: 'alias/quay.md' });
          await repos.chatDocuments.openDocument(chatId, { filePath: 'alias/quay.md', scope: 'document_store', mountPoint: shelf });
          const open = await openDocumentsBeforeMove({ ...store, filePath: 'kept/quay.md' }, { repos, chatId });
          expect(open.throughLinks.map((row) => row.filePath)).toEqual(['alias/quay.md', 'alias/quay.md']);
          await sweepChatDocumentsAfterMove(
            { ...store, oldFilePath: 'kept/quay.md', newFilePath: 'drafts/gone.md', before: open }, { repos });
          expect((await repos.chatDocuments.findByChatId(chatId)).map((row) => row.filePath)).toEqual(['drafts/gone.md']);
          const writes = flushPendingWrites();
          expect(writes.filter((w) => w.method === 'chatDocuments.openDocument').map((w) => w.args[1]))
            .toEqual([expect.objectContaining({ filePath: 'drafts/gone.md' })]);
          expect(writes.filter((w) => w.method === 'chatDocuments.givePlace').at(-1)?.args)
            .toEqual([committed, expect.objectContaining({ filePath: 'alias/quay.md' }), expect.objectContaining({ filePath: 'drafts/gone.md' })]);
        });
      } finally {
        if (before === undefined) delete process.env.QUILLTAP_JOB_CHILD;
        else process.env.QUILLTAP_JOB_CHILD = before;
        __resetProxyCacheForTesting();
      }
    });
  });

  it('a file the disk will not give up keeps its index entry (#1139)', async () => {
    const unlink = jest.spyOn(fs, 'unlink').mockRejectedValueOnce(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }));
    try {
      await expect(deleteFile({ mountPointId: shelf, relativePath: 'kept/quay.md' })).rejects.toThrow('EACCES');
    } finally {
      unlink.mockRestore();
    }
    expect(await read('kept/quay.md')).toBe(TEXT);
    expect(await indexedQuay()).toEqual(before);
  });

  it('is deleted alone: the target stays, with its index entry', async () => {
    expect(await deleteDocument(await at('drafts/quay.md'))).toBe('deleted');
    await fs.symlink('../kept/quay.md', inShelf('drafts/quay.md'));
    expect(await deleteFile({ mountPointId: shelf, relativePath: 'drafts/quay.md' })).toMatchObject({ deleted: true });

    expect(await names('drafts')).toEqual([]);
    expect(await read('kept/quay.md')).toBe(TEXT);
    expect(await indexedQuay()).toEqual(before);
  });

  describe('that leads to nothing', () => {
    const operator = { userId: 'user-1', operatorOverride: true } as never;
    const target = (relativePath: string) => ({ mountPointId: shelf, relativePath });

    beforeEach(async () => {
      await fs.symlink('kept', inShelf('alias'));
      await fs.symlink('../kept/gone.md', inShelf('drafts/broken.md'));
    });

    it.each([
      ['the store\'s delete', async (from: string) => { expect(await deleteFile(target(from))).toMatchObject({ deleted: true }); }],
      ['the store browser', async (from: string) => { expect(await deleteStoreFileAtPath(shelf, from)).toMatchObject({ status: 'deleted-unindexed' }); }],
      ['the document core', async (from: string) => { expect(await deleteDocument(await at(from))).toBe('deleted'); }],
      ['doc_delete_file', async (from: string) => {
        expect(await executeDocEditTool('doc_delete_file', { scope: 'document_store', mount_point: shelf, path: from }, operator))
          .toMatchObject({ success: true });
      }],
    ])('is deleted by %s, and a file can then be made there', async (_door, remove) => {
      await remove('drafts/broken.md');
      expect(await names('drafts')).toEqual(['quay.md']);
      expect(await createDocument(await at('drafts/broken.md'), 'new')).toMatchObject({ created: true });
      expect(await read('drafts/broken.md')).toBe('new');
      expect(await isLink('drafts/broken.md')).toBe(false);
      expect(await names('kept')).toEqual(['quay.md']);

      // Named through a linked folder, and leading below a file.
      await fs.symlink('quay.md/below.md', inShelf('kept/astray.md'));
      await remove('alias/astray.md');
      expect(await names('kept')).toEqual(['quay.md']);
      expect(await isLink('alias')).toBe(true);
      expect(await indexedQuay()).toEqual(before);
    });

    it('counts as still there when it is back after the delete', async () => {
      const unlink = fs.unlink.bind(fs);
      const spy = jest.spyOn(fs, 'unlink').mockImplementationOnce(async (file) => {
        await unlink(file);
        await fs.symlink('../kept/gone.md', String(file));
      });
      await expect(deleteFile(target('drafts/broken.md'))).rejects.toMatchObject({ code: 'VERIFY_FAILED' });
      spy.mockRestore();
    });

    it('is deleted without the upload at the place it leads to', async () => {
      await storeMountFile({ ...target('kept/gone.md'), data: Buffer.from('uploaded'), assetStorage: 'database' });
      const held = (await links().findByMountPointAndPath(shelf, 'kept/gone.md'))!;
      expect(held.source).toBe('database');
      for (const remove of [
        async () => expect(await deleteDocument(await at('drafts/broken.md'))).toBe('deleted'),
        async () => expect(await deleteStoreFileAtPath(shelf, 'drafts/broken.md')).toMatchObject({ status: 'deleted-unindexed' }),
      ]) {
        await remove();
        expect(await isThere('drafts/broken.md')).toBe(false);
        expect(await links().findByMountPointAndPath(shelf, 'kept/gone.md')).toMatchObject({ id: held.id });
        await fs.symlink('../kept/gone.md', inShelf('drafts/broken.md'));
      }
    });

    it('is deleted from a project\'s legacy directory, which is in no store', async () => {
      const resolved = await at('drafts/broken.md');
      expect(await deleteDocument({ ...resolved, scope: 'project', mountPointId: undefined, mountType: undefined })).toBe('deleted');
      expect(await isThere('drafts/broken.md')).toBe(false);
    });

    it('closes the document that was open by it, for its file is nowhere', async () => {
      const { chatDocuments } = getRepositories();
      const open = async (filePath: string) => (await chatDocuments.openDocument(randomUUID(), {
        filePath, scope: 'document_store', mountPoint: shelf, displayTitle: path.basename(filePath),
      })).id;
      const byBroken = await open('drafts/broken.md');
      const byWhole = await open('drafts/quay.md');

      expect(await deleteStoreFileAtPath(shelf, 'drafts/broken.md', { watchRemoval: closingOpenDocuments() }))
        .toMatchObject({ status: 'deleted-unindexed' });
      expect(await chatDocuments.findById(byBroken)).toMatchObject({ filePath: 'drafts/broken.md', isActive: false });
      await deleteStoreFileAtPath(shelf, 'drafts/quay.md', { watchRemoval: closingOpenDocuments() });
      expect(await chatDocuments.findById(byWhole)).toMatchObject({ filePath: 'kept/quay.md', isActive: true });
    });

    it('is still refused when its text leads out of the store, or it is itself outside, and the refusal says so', async () => {
      await fs.symlink('../../annex/gone.md', inShelf('drafts/out.md'));
      await fs.symlink(inShelf('kept/gone.md'), path.join(annexDir, 'back.md'));
      await fs.symlink(annexDir, inShelf('annex'));
      await fs.symlink('loop.md', inShelf('drafts/loop.md'));

      await expect(deleteFile(target('drafts/loop.md'))).rejects.toMatchObject({ code: 'INVALID_PATH', message: expect.stringContaining('circle') });
      expect(await isLink('drafts/loop.md')).toBe(true);
      for (const nothing of ['drafts/loop.md/none.md', 'annex/none.md']) {
        expect(await deleteFile(target(nothing))).toMatchObject({ deleted: false });
      }
      await expect(at('drafts/out.md')).rejects.toMatchObject({ code: 'TRAVERSAL_ATTEMPT' });
      await expect(deleteFile(target('drafts/out.md'))).rejects.toMatchObject({ code: 'INVALID_PATH' });
      const outside = { code: 'INVALID_PATH', message: expect.stringContaining('outside the store') };
      await expect(deleteFile(target('annex/back.md'))).rejects.toMatchObject(outside);
      await expect(deleteDocument(await at('annex/back.md'))).rejects.toMatchObject(outside);

      expect(await isLink('drafts/out.md')).toBe(true);
      expect(await fs.readdir(annexDir)).toEqual(['back.md']);
    });

    it('is told from a path with nothing at it, and from one the disk could not be asked about', async () => {
      for (const nothing of ['drafts/none.md', 'none/none.md', 'kept/quay.md/none.md']) {
        expect(await deleteFile(target(nothing))).toMatchObject({ deleted: false });
        expect(await deleteDocument(await at(nothing))).toBe('not-found');
      }
      const denied = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
      const real = fs.lstat;
      const lstat = jest.spyOn(fs, 'lstat').mockImplementation((async (file: string, ...rest: never[]) => {
        if (String(file).endsWith('broken.md')) throw denied;
        return real(file, ...rest);
      }) as never);
      const access = jest.spyOn(fs, 'access').mockRejectedValue(denied);
      try {
        await expect(deleteFile(target('drafts/broken.md'))).rejects.toThrow('EACCES');
      } finally {
        lstat.mockRestore();
        access.mockRestore();
      }
      expect(await isLink('drafts/broken.md')).toBe(true);
    });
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
    await until(async () => (await links().findByMountPointAndPath(shelf, 'kept/pier.md'))?.id === before.id);
    await letStrayRefreshLand();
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

  describe('in a folder that is moved', () => {
    const moveInStore = (fromPath: string, toPath: string) => moveFolder({ mountPointId: shelf, fromPath, toPath });
    const text = (relativePath: string) => fs.readlink(inShelf(relativePath));

    it('leads to the same file from the new place, and from the old one when moved back (#1134)', async () => {
      await moveInStore('drafts', 'archive/drafts');
      expect(await text('archive/drafts/quay.md')).toBe('../../kept/quay.md');
      expect(await read('archive/drafts/quay.md')).toBe(TEXT);
      expect(await links().findByMountPointAndPath(shelf, 'archive/drafts/quay.md')).toBeNull();
      expect(await names('archive/drafts')).toEqual(['quay.md']);

      await moveInStore('archive/drafts', 'drafts');
      expect(await text('drafts/quay.md')).toBe('../kept/quay.md');
      expect(await read('drafts/quay.md')).toBe(TEXT);
      expect(await indexedQuay()).toEqual(before);
    });

    it('keeps its text when the folder is only renamed', async () => {
      await moveInStore('drafts', 'sketches');
      expect(await text('sketches/quay.md')).toBe('../kept/quay.md');
      expect(await read('sketches/quay.md')).toBe(TEXT);
    });

    it('keeps its text when it leads inside the folder, or is absolute and leads outside it', async () => {
      await fs.mkdir(inShelf('drafts/late'));
      await fs.writeFile(inShelf('drafts/tide.md'), 'tide');
      await fs.symlink('../tide.md', inShelf('drafts/late/tide.md'));
      await fs.symlink('../kept', inShelf('drafts/alias'));
      await fs.symlink('alias/quay.md', inShelf('drafts/through.md'));
      await fs.symlink(inShelf('kept/quay.md'), inShelf('drafts/absolute.md'));

      await moveInStore('drafts', 'archive/old/drafts');

      expect(await text('archive/old/drafts/late/tide.md')).toBe('../tide.md');
      expect(await read('archive/old/drafts/late/tide.md')).toBe('tide');
      expect(await text('archive/old/drafts/alias')).toBe('../../../kept');
      expect(await text('archive/old/drafts/through.md')).toBe('alias/quay.md');
      expect(await read('archive/old/drafts/through.md')).toBe(TEXT);
      expect(await text('archive/old/drafts/absolute.md')).toBe(inShelf('kept/quay.md'));
    });

    it('still leads inside the folder when its text names the folder', async () => {
      await fs.writeFile(inShelf('drafts/tide.md'), 'tide');
      await fs.symlink('../drafts/tide.md', inShelf('drafts/by-name.md'));
      await fs.symlink(inShelf('drafts/tide.md'), inShelf('drafts/absolute.md'));

      await moveInStore('drafts', 'sketches');

      expect(await text('sketches/by-name.md')).toBe('tide.md');
      expect(await text('sketches/absolute.md')).toBe(inShelf('sketches/tide.md'));
      expect(await read('sketches/by-name.md')).toBe('tide');
      expect(await read('sketches/absolute.md')).toBe('tide');
    });

    it('is rewritten two folders down, and when it is broken, and a circle does not stop the move', async () => {
      await fs.mkdir(inShelf('drafts/late/evening'), { recursive: true });
      await fs.symlink('../../../kept/quay.md', inShelf('drafts/late/evening/quay.md'));
      await fs.symlink('../kept/gone.md', inShelf('drafts/broken.md'));
      await fs.symlink('round/round.md', inShelf('drafts/round'));

      await moveInStore('drafts', 'archive/drafts');

      expect(await read('archive/drafts/late/evening/quay.md')).toBe(TEXT);
      expect(await text('archive/drafts/broken.md')).toBe('../../kept/gone.md');
      expect(await text('archive/drafts/round')).toBe('round/round.md');
    });

    it('does not undo the move when it cannot be rewritten', async () => {
      const symlink = jest.spyOn(fs, 'symlink').mockRejectedValue(Object.assign(new Error('EPERM'), { code: 'EPERM' }));
      try {
        await moveInStore('drafts', 'archive/drafts');
      } finally {
        symlink.mockRestore();
      }
      expect(await names('archive/drafts')).toEqual(['quay.md']);
      expect(await text('archive/drafts/quay.md')).toBe('../kept/quay.md');
    });
  });

  describe('that is itself a folder being moved (#1137)', () => {
    it('leads to the same folder from the new place', async () => {
      await fs.symlink('kept', inShelf('atlas'));
      await fs.symlink(inShelf('kept'), inShelf('charts'));

      await moveFolder({ mountPointId: shelf, fromPath: 'atlas', toPath: 'archive/atlas' });
      await moveFolder({ mountPointId: shelf, fromPath: 'charts', toPath: 'archive/charts' });

      expect(await fs.readlink(inShelf('archive/atlas'))).toBe('../kept');
      expect(await names('archive/atlas')).toEqual(['quay.md']);
      expect(await fs.readlink(inShelf('archive/charts'))).toBe(inShelf('kept'));
      expect(await isThere('atlas')).toBe(false);
      expect(await indexedQuay()).toEqual(before);
    });

    it('keeps its text when it is only renamed, by letter case too', async () => {
      await fs.symlink('kept', inShelf('atlas'));
      await moveFolder({ mountPointId: shelf, fromPath: 'atlas', toPath: 'maps' });
      await moveFolder({ mountPointId: shelf, fromPath: 'maps', toPath: 'Maps' });
      expect(await fs.readlink(inShelf('Maps'))).toBe('kept');
      expect(await names('.')).toEqual(['Maps', 'drafts', 'kept']);
    });
  });

  describe('along the path of a folder', () => {
    const indexed = async (store = shelf) => (await links().findByMountPointId(store)).map((l) => l.relativePath).sort();
    const folderRows = async () =>
      (await getRepositories().docMountFolders.findByMountPointId(shelf)).map((row) => row.path).sort();
    const linkIdAt = async (relativePath: string) => (await links().findByMountPointAndPath(shelf, relativePath))?.id;
    const scan = async () => scanMountPoint((await getRepositories().docMountPoints.findById(shelf))!);

    beforeEach(async () => {
      await fs.symlink('kept', inShelf('alias'));
      await fs.mkdir(inShelf('kept/sub/deep'), { recursive: true });
      await fs.writeFile(inShelf('kept/sub/tide.md'), 'tide');
      await fs.writeFile(inShelf('kept/sub/deep/ebb.md'), 'ebb');
      await scan();
      expect(await indexed()).toEqual(['kept/quay.md', 'kept/sub/deep/ebb.md', 'kept/sub/tide.md']);
    });

    it('is followed by the index when the folder is moved out, and moved in', async () => {
      const id = await linkIdAt('kept/sub/tide.md');

      await moveFolder({ mountPointId: shelf, fromPath: 'alias/sub', toPath: 'moved' });
      expect(await indexed()).toEqual(['kept/quay.md', 'moved/deep/ebb.md', 'moved/tide.md']);
      expect(await linkIdAt('moved/tide.md')).toBe(id);
      expect(await folderRows()).toEqual(expect.arrayContaining(['moved', 'moved/deep']));
      expect(await folderRows()).not.toContain('kept/sub');

      await moveFolder({ mountPointId: shelf, fromPath: 'moved', toPath: 'alias/back' });
      expect(await read('kept/back/tide.md')).toBe('tide');
      expect(await linkIdAt('kept/back/tide.md')).toBe(id);
      expect((await folderRows()).filter((p) => p.startsWith('alias') || p.startsWith('moved'))).toEqual([]);

      await scan();
      expect(await indexed()).toEqual(['kept/back/deep/ebb.md', 'kept/back/tide.md', 'kept/quay.md']);
      expect(await linkIdAt('kept/back/tide.md')).toBe(id);
    });

    it('takes an upload an earlier version filed under the link along', async () => {
      await fs.unlink(inShelf('alias'));
      await storeMountFile({ mountPointId: shelf, relativePath: 'alias/sub/pic.bin', data: Buffer.from([0, 1, 2]), assetStorage: 'database' });
      await fs.symlink('kept', inShelf('alias'));
      expect(await indexed()).toContain('alias/sub/pic.bin');

      await moveFolder({ mountPointId: shelf, fromPath: 'alias/sub', toPath: 'moved' });

      expect(await indexed()).toEqual(['kept/quay.md', 'moved/deep/ebb.md', 'moved/pic.bin', 'moved/tide.md']);
    });

    it('does not lose a document opened through it when the folder goes to another store', async () => {
      const { chatDocuments } = getRepositories();
      const open = await chatDocuments.openDocument('6f0c1a52-1111-4222-8333-444455556677', {
        filePath: 'alias/sub/deep/ebb.md', scope: 'document_store', mountPoint: shelf, displayTitle: 'ebb.md',
      });

      await moveFolder({ mountPointId: shelf, fromPath: 'alias/sub', destMountPointId: annex, toPath: 'there' });

      expect(await chatDocuments.findById(open.id)).toMatchObject({ filePath: 'there/deep/ebb.md', mountPoint: annex });
    });

    it('does not empty a copy, a move to another store or a recursive delete of the folder', async () => {
      expect(await copyFolder({ mountPointId: shelf, fromPath: 'alias/sub', toPath: 'copied' })).toMatchObject({ files: 2, leftOut: [] });
      expect(await read('copied/deep/ebb.md')).toBe('ebb');
      await expect(copyFolder({ mountPointId: shelf, fromPath: 'alias/sub', toPath: 'kept/sub/again' }))
        .rejects.toMatchObject({ code: 'INVALID_PATH' });

      await moveFolder({ mountPointId: shelf, fromPath: 'alias/sub', destMountPointId: annex, toPath: 'sub' });
      expect(await indexed(annex)).toEqual(['sub/deep/ebb.md', 'sub/tide.md']);
      expect(await names('kept')).toEqual(['quay.md']);
      expect(await folderRows()).not.toContain('kept/sub');

      await moveFolder({ mountPointId: shelf, fromPath: 'copied', toPath: 'alias/copied' });
      expect(await deleteFolder({ mountPointId: shelf, relativePath: 'alias/copied', recursive: true })).toMatchObject({ deletedFiles: 2 });
      expect(await names('kept')).toEqual(['quay.md']);
      expect(await indexed()).toEqual(['kept/quay.md']);
    });
  });

  describe('that is a folder being deleted, copied or moved to another store', () => {
    it.each([false, true])('is deleted alone, recursive: %s', async (recursive) => {
      await fs.symlink('kept', inShelf('atlas'));
      await fs.mkdir(inShelf('hollow'));
      await fs.symlink('hollow', inShelf('empty'));

      for (const relativePath of ['atlas', 'empty']) {
        expect(await deleteFolder({ mountPointId: shelf, relativePath, recursive })).toMatchObject({ deletedFiles: 0 });
      }

      expect(await names('.')).toEqual(['drafts', 'hollow', 'kept']);
      expect(await read('kept/quay.md')).toBe(TEXT);
      expect(await indexedQuay()).toEqual(before);
    });

    it('is kept while an upload is filed under it', async () => {
      await storeMountFile({ mountPointId: shelf, relativePath: 'atlas/pic.bin', data: Buffer.from([0, 1]), assetStorage: 'database' });
      await fs.symlink('kept', inShelf('atlas'));
      for (const recursive of [false, true]) {
        await expect(deleteFolder({ mountPointId: shelf, relativePath: 'atlas', recursive })).rejects.toMatchObject({ code: 'CONFLICT' });
      }
      expect(await isLink('atlas')).toBe(true);
    });

    it('is refused by a move to another store before anything is made there, and followed by a copy', async () => {
      await fs.mkdir(inShelf('hollow'));
      await fs.symlink('hollow', inShelf('empty'));
      await fs.symlink('kept', inShelf('atlas'));

      for (const fromPath of ['empty', 'atlas']) {
        await expect(moveFolder({ mountPointId: shelf, fromPath, destMountPointId: annex, toPath: 'there' }))
          .rejects.toMatchObject({ code: 'UNSUPPORTED' });
      }
      expect(await fs.readdir(annexDir)).toEqual([]);

      expect(await copyFolder({ mountPointId: shelf, fromPath: 'atlas', destMountPointId: annex, toPath: 'there' })).toMatchObject({ files: 1 });
      expect(await fs.readFile(path.join(annexDir, 'there/quay.md'), 'utf-8')).toBe(TEXT);
      expect(await isLink('atlas')).toBe(true);
    });
  });

  it('in a folder that is copied is named as left out, with the files the store does not index', async () => {
    await fs.mkdir(inShelf('box/late'), { recursive: true });
    await fs.writeFile(inShelf('box/tide.md'), 'tide');
    await fs.writeFile(inShelf('box/late/model.blend'), 'model');
    await fs.writeFile(inShelf('box/.DS_Store'), 'x');
    await fs.symlink('tide.md', inShelf('box/twin.md'));
    await scanMountPoint((await getRepositories().docMountPoints.findById(shelf))!);

    const copied = await copyFolder({ mountPointId: shelf, fromPath: 'box', toPath: 'box2' });

    expect(copied.files).toBe(1);
    expect([...copied.leftOut].sort()).toEqual(['box/late/model.blend', 'box/twin.md']);
    expect(await names('box2')).toEqual(['late', 'tide.md']);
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

  describe('asked about by the path as typed', () => {
    const scan = async () => scanMountPoint((await getRepositories().docMountPoints.findById(shelf))!);
    const upload = (relativePath: string, text = 'uploaded') => storeMountFile({
      mountPointId: shelf, relativePath, data: Buffer.from(text), assetStorage: 'database', treatNativeTextAsDocument: false,
    });
    const uploadedBytes = async (fileId: string) => (await getRepositories().docMountBlobs.readDataByFileId(fileId))?.toString();
    const target = () => ({ scope: 'document_store', mount_point: shelf });
    const operator = { userId: 'user-1', operatorOverride: true } as never;
    const character = () => ({
      userId: 'user-1',
      characterId: 'char-1',
      mountPool: { participantMountPointIds: [], groupMountPointIds: [], projectMountPointIds: [shelf], globalMountPointId: null },
    }) as never;
    const listed = async (folder: string) => {
      const answer = await executeDocEditTool('doc_list_files', { ...target(), folder } as never, character());
      return (answer.result as { files: Array<{ path: string }> }).files.map((file) => file.path).sort();
    };

    beforeEach(async () => {
      await fs.symlink('kept', inShelf('alias'));
    });

    it.each(['inbox', 'alias/inbox'])('a folder is not moved onto %s when only an upload is there', async (to) => {
      await fs.mkdir(inShelf('notes'));
      await fs.writeFile(inShelf('notes/plan.md'), 'from disk');
      await scan();
      await upload(`${to.replace('alias', 'kept')}/plan.md`);
      const held = (await links().findByMountPointAndPath(shelf, `${to.replace('alias', 'kept')}/plan.md`))!;

      await expect(moveFolder({ mountPointId: shelf, fromPath: 'notes', toPath: to })).rejects.toMatchObject({ code: 'DEST_EXISTS' });

      await scan();
      expect(await read('notes/plan.md')).toBe('from disk');
      expect(await uploadedBytes(held.fileId)).toBe('uploaded');
    });

    it('a file hidden from characters is not listed through a linked folder', async () => {
      await fs.writeFile(inShelf('kept/secret.md'), '---\ncharacter_read: false\n---\nHush.\n');
      await fs.mkdir(inShelf('Disguises'));
      await fs.writeFile(inShelf('Disguises/mask.md'), 'the mask is Elspeth');
      await fs.symlink('Disguises', inShelf('pub'));
      await scan();

      expect(await listed('kept')).toEqual(['kept/quay.md']);
      expect(await listed('alias')).toEqual(['alias/quay.md']);
      expect(await listed('pub')).toEqual([]);
    });

    it('a disguise edited through a linked folder is not shown to a chat, and one not indexed yet is not read', async () => {
      await fs.mkdir(inShelf('Disguises'));
      await fs.writeFile(inShelf('Disguises/mask.md'), 'the mask is Elspeth');
      await fs.symlink('Disguises', inShelf('pub'));
      await scan();
      await fs.writeFile(inShelf('Disguises/new.md'), 'not indexed');
      const chat = await getRepositories().chats.create({
        title: 'The harbor office', participants: [{ id: randomUUID(), type: 'CHARACTER', characterId: randomUUID(), controlledBy: 'user', displayOrder: 0, isActive: true, status: 'active', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }], tags: [], contextSummary: null,
      } as never);
      const inChat = { userId: 'user-1', operatorOverride: true, chatId: chat.id } as never;

      const written = [
        executeDocEditTool('doc_write_file', { ...target(), path: 'pub/mask.md', content: 'the mask is really Tobias' }, inChat),
        executeDocEditTool('doc_str_replace', { ...target(), path: 'pub/new.md', find: 'not', replace: 'never' }, inChat),
        executeDocEditTool('doc_write_file', { ...target(), path: 'alias/open.md', content: 'an open note' }, inChat),
      ];
      for (const answer of written) expect(await answer).toMatchObject({ success: true });
      const toldNow = async () => JSON.stringify(await getRepositories().chats.getMessages(chat.id));
      await until(async () => (await toldNow()).includes('an open note'));
      await letStrayRefreshLand();
      const told = await toldNow();
      expect(told).toContain('an open note');
      expect(told).not.toMatch(/Tobias|never|mask/);

      // Document Mode's save tells its route where the file is.
      const saved = await writeDocumentResponse(
        STANDALONE_ACCESS_CONTEXT,
        { scope: 'document_store', mountPoint: shelf, filePath: 'pub/mask.md', content: 'the mask is Tobias still' },
        { subject: 'document', fields: {} },
      );
      expect(saved).toMatchObject({ ok: true, diskRelativePath: 'Disguises/mask.md' });
      expect(contentHiddenFromCharacters('x', 'pub/mask.md')).toBe(false);
      expect(contentHiddenFromCharacters('x', 'pub/mask.md', 'Disguises/mask.md')).toBe(true);

      await fs.writeFile(inShelf('Disguises/late.md'), 'not indexed either');
      expect(await documentHiddenFromCharacters(shelf, 'pub/late.md')).toBe(true);
      expect(await executeDocEditTool('doc_read_file', { ...target(), path: 'pub/late.md' }, character()))
        .toMatchObject({ success: false, error: 'File not found: pub/late.md' });
      expect(await executeDocEditTool('doc_read_file', { ...target(), path: 'alias/open.md' }, character())).toMatchObject({ success: true });
    });

    it('an upload is read through a linked folder, and written over only by who has read it', async () => {
      await upload('kept/chart.md');
      const held = (await links().findByMountPointAndPath(shelf, 'kept/chart.md'))!;
      const write = (extra: object) =>
        executeDocEditTool('doc_write_file', { ...target(), path: 'alias/chart.md', content: 'a new chart', ...extra } as never, operator);

      expect(await write({ expected_mtime: 123 })).toMatchObject({ success: false });
      expect(await uploadedBytes(held.fileId)).toBe('uploaded');

      const answer = await executeDocEditTool('doc_read_file', { ...target(), path: 'alias/chart.md' } as never, operator);
      expect(answer).toMatchObject({ success: true, result: { content: 'uploaded' } });
      expect(await write({ expected_mtime: (answer.result as { mtime: number }).mtime })).toMatchObject({ success: true });
      await until(async () => (await links().findByMountPointAndPath(shelf, 'kept/chart.md'))?.source === 'filesystem');
      expect(await read('kept/chart.md')).toBe('a new chart');
      expect(await links().findByMountPointAndPath(shelf, 'kept/chart.md')).toMatchObject({ id: held.id, source: 'filesystem' });
    });

    it('an upload is moved and deleted through a linked folder', async () => {
      await upload('kept/chart.md');
      await upload('kept/tide.md');
      const held = (await links().findByMountPointAndPath(shelf, 'kept/chart.md'))!;
      expect(await moveWithTool('alias/chart.md', 'drafts/chart.md')).toMatchObject({ success: true });
      expect(await links().findByMountPointAndPath(shelf, 'drafts/chart.md')).toMatchObject({ id: held.id });
      expect(await deleteDocument(await at('alias/tide.md'))).toBe('deleted');
      expect(await links().findByMountPointAndPath(shelf, 'kept/tide.md')).toBeNull();
    });

    it.each([
      ['doc_move_file', async (from: string, to: string) => { expect(await moveWithTool(from, to)).toMatchObject({ success: true }); }],
      ['a rename in Document Mode', async (from: string, to: string) => { expect(await renameInDocumentMode(from, to)).toEqual({ ok: true }); }],
      ['the store browser', async (from: string, to: string) => { await moveInBrowser(from, to); }],
    ])('an upload that %s names through a linked folder is filed where the folder really is', async (_door, move) => {
      await upload('kept/chart.md');
      const held = (await links().findByMountPointAndPath(shelf, 'kept/chart.md'))!;
      const isAt = async (relativePath: string) => {
        expect(await links().findByMountPointAndPath(shelf, relativePath)).toMatchObject({ id: held.id, source: 'database', folderId: held.folderId });
        expect((await readDocument(await at(relativePath))).content).toBe('uploaded');
      };
      await move('alias/chart.md', 'alias/new.md');
      await isAt('kept/new.md');
      await move('alias/new.md', 'alias/New.md');
      await isAt('kept/New.md');
      expect((await links().findByMountPointAndPath(shelf, 'kept/New.md'))!.relativePath).toBe('kept/New.md');
      await move('kept/New.md', 'drafts/new.md');
      await move('drafts/new.md', 'alias/chart.md');
      await isAt('kept/chart.md');

      // Its own path by another name is no other place, and the path is held.
      expect(await renameDocument(await at('kept/chart.md'), await at('alias/chart.md'))).toEqual({ ok: false, reason: 'destination-taken' });
      expect(await createDocument(await at('kept/chart.md'), 'new')).toEqual({ created: false });
      expect(await getRepositories().docMountFolders.findByMountPointAndPath(shelf, 'alias')).toBeNull();
      await deleteFolder({ mountPointId: shelf, relativePath: 'alias' });
      expect(await isThere('alias')).toBe(false);
      await isAt('kept/chart.md');
    });

    it('an upload named through a linked folder is copied, moved and deleted by the store\'s path operations', async () => {
      await upload('kept/chart.md');
      await upload('kept/tide.md', 'the tide');
      const held = (await links().findByMountPointAndPath(shelf, 'kept/chart.md'))!;
      const ends = (from: string, to: string, destMountPointId = shelf) =>
        ({ sourceMountPointId: shelf, sourcePath: from, destMountPointId, destPath: to });

      await copyFile(ends('alias/chart.md', 'drafts/copy.md'));
      expect(await read('drafts/copy.md')).toBe('uploaded');
      await expect(linkFile(ends('alias/chart.md', 'drafts/twin.md'))).rejects.toMatchObject({ code: 'UNSUPPORTED' });
      await moveFile(ends('alias/chart.md', 'drafts/chart.md'));
      expect(await links().findByMountPointAndPath(shelf, 'drafts/chart.md')).toMatchObject({ id: held.id });

      const database = await makeStore(`Cellar ${counter}`, '');
      await getRepositories().docMountPoints.update(database, { mountType: 'database' });
      await moveFile(ends('alias/tide.md', 'tide.md', database));
      expect(await links().findByMountPointAndPath(database, 'tide.md')).not.toBeNull();
      expect(await links().findByMountPointAndPath(shelf, 'kept/tide.md')).toBeNull();

      await upload('kept/log.md');
      expect(await deleteStoreFileAtPath(shelf, 'alias/log.md')).toMatchObject({ status: 'deleted' });
      expect(await links().findByMountPointAndPath(shelf, 'kept/log.md')).toBeNull();
      expect(await deleteStoreFileAtPath(shelf, 'alias/log.md')).toMatchObject({ status: 'not-found' });
      await expect(copyFile(ends('alias/log.md', 'drafts/log.md'))).rejects.toMatchObject({ code: 'SOURCE_NOT_FOUND' });
    });

    it('a file on disk comes before an upload at the same place, for an operation through a linked folder', async () => {
      await upload('kept/chart.md');
      const held = (await links().findByMountPointAndPath(shelf, 'kept/chart.md'))!;
      await fs.writeFile(inShelf('kept/chart.md'), 'from disk');

      await copyFile({ sourceMountPointId: shelf, sourcePath: 'alias/chart.md', destMountPointId: shelf, destPath: 'drafts/copy.md' });
      expect(await read('drafts/copy.md')).toBe('from disk');
      expect(await uploadedBytes(held.fileId)).toBe('uploaded');
    });

    it('the blob tools read and delete an upload through a linked folder, and tell a character nothing of a disguise', async () => {
      await upload('kept/chart.bin');
      const blobTool = (tool: 'doc_read_blob' | 'doc_delete_blob', relativePath: string, context: never) =>
        executeDocEditTool(tool, { mount_point: shelf, path: relativePath, include_bytes: true } as never, context);

      const answer = await blobTool('doc_read_blob', 'alias/chart.bin', character());
      expect(answer).toMatchObject({ success: true, result: { relative_path: 'kept/chart.bin' } });
      expect(Buffer.from((answer.result as { data_base64: string }).data_base64, 'base64').toString()).toBe('uploaded');
      expect(await blobTool('doc_delete_blob', 'alias/chart.bin', operator)).toMatchObject({ success: true });
      expect(await links().findByMountPointAndPath(shelf, 'kept/chart.bin')).toBeNull();

      await fs.mkdir(inShelf('Disguises'));
      await fs.symlink('Disguises', inShelf('masks'));
      await upload('Disguises/fox.bin');
      for (const tool of ['doc_read_blob', 'doc_delete_blob'] as const) {
        const refused = await blobTool(tool, 'masks/fox.bin', character());
        expect(refused).toMatchObject({ success: false });
        expect(JSON.stringify(refused)).not.toContain('Disguises');
      }
      expect(await blobTool('doc_read_blob', 'masks/fox.bin', operator)).toMatchObject({ success: true });
    });

    it.each(['kept/chart.bin', 'alias/chart.bin'])('no folder is put at or below %s when an upload is there', async (typed) => {
      await upload('kept/chart.bin');
      await fs.mkdir(inShelf('notes'));
      await fs.writeFile(inShelf('notes/plan.md'), 'from disk');
      await scan();
      await upload('loose/tide.bin');
      const refused = { code: 'INVALID_PATH', message: expect.stringContaining('chart.bin') };

      for (const fromPath of ['notes', 'loose']) {
        await expect(moveFolder({ mountPointId: shelf, fromPath, toPath: `${typed}/deep/${fromPath}` })).rejects.toMatchObject(refused);
        await expect(copyFolder({ mountPointId: shelf, fromPath, toPath: `${typed}/${fromPath}` })).rejects.toMatchObject(refused);
        await expect(copyFolder({ mountPointId: shelf, fromPath, toPath: typed })).rejects.toMatchObject({ code: 'DEST_EXISTS' });
      }
      await expect(moveFile({
        sourceMountPointId: shelf, sourcePath: 'loose/tide.bin', destMountPointId: shelf, destPath: `${typed}/tide.bin`,
      })).rejects.toMatchObject(refused);
      for (const relativePath of [typed, `${typed}/deep`]) {
        await expect(createFolder({ mountPointId: shelf, relativePath })).rejects.toMatchObject(refused);
      }

      expect(await names('kept')).toEqual(['quay.md']);
      expect(await read('notes/plan.md')).toBe('from disk');
      const held = (await links().findByMountPointAndPath(shelf, 'kept/chart.bin'))!;
      expect(await uploadedBytes(held.fileId)).toBe('uploaded');
    });

    it('a file in another Unicode form, or another case of an accented letter, keeps its one entry', async () => {
      const [stored, cased, decomposed] = ['kept/Caf\u00e9.md', 'kept/CAF\u00c9.md', 'kept/Cafe\u0301.md'];
      await fs.writeFile(inShelf(stored), 'coffee');
      if (!(await isThere(cased)) || !(await isThere(decomposed))) return; // this disk keeps them apart
      await scan();
      const id = (await links().findByMountPointAndPath(shelf, stored))!.id;
      const entries = async () => (await links().findByMountPointId(shelf)).filter((link) => link.relativePath !== 'kept/quay.md');

      for (const [typed, text] of [[cased, 'coffee two'], [decomposed, 'coffee three']]) {
        await writeDocument(await at(typed), text);
        await until(async () => (await entries()).some((link) => link.sha256 === sha256OfBuffer(Buffer.from(text))));
        expect(await entries()).toEqual([expect.objectContaining({ id, relativePath: stored, sha256: sha256OfBuffer(Buffer.from(text)) })]);
      }
      await writeFile({ mountPointId: shelf, relativePath: cased, data: Buffer.from('coffee four'), force: true });
      expect(await entries()).toEqual([expect.objectContaining({ id, relativePath: stored })]);

      const uses = jest.spyOn(getRepositories().characters, 'findPictureUsers').mockImplementation((async (ids: string[]) =>
        (ids.includes(id) ? [{ linkId: id, characterId: 'char-1', name: 'Elspeth Varrow', usage: 'default' }] : [])) as never);
      expect(await deleteStoreFileAtPath(shelf, decomposed)).toMatchObject({ status: 'in-use' });
      uses.mockRestore();
      expect(await renameDocument(await at(decomposed), await at('kept/tea.md'))).toEqual({ ok: true });
      await until(async () => (await entries()).map((link) => link.relativePath).join() === 'kept/tea.md');
      await letStrayRefreshLand();
      expect(await entries()).toEqual([expect.objectContaining({ id, relativePath: 'kept/tea.md' })]);
      expect(await renameDocument(await at('kept/tea.md'), await at(stored))).toEqual({ ok: true });
      expect(await deleteStoreFileAtPath(shelf, decomposed)).toMatchObject({ status: 'deleted' });
      expect(await entries()).toEqual([]);
    });

    it('a search limited to a linked folder, or to a file in one, finds the text where the file is', async () => {
      const found = async (searched: string) => {
        const answer = await executeDocEditTool('doc_grep', { mount_point: shelf, query: 'Lanterns', path: searched } as never, operator);
        return (answer.result as { matches: Array<{ path: string }> }).matches.map((match) => match.path);
      };
      for (const searched of ['kept', 'alias', 'alias/', 'alias/quay.md', 'drafts/quay.md']) expect(await found(searched)).toEqual(['kept/quay.md']);
      expect(await found('drafts/other')).toEqual([]);

      await fs.symlink(annexDir, inShelf('away'));
      expect(await executeDocEditTool('doc_grep', { mount_point: shelf, query: 'Lanterns', path: 'away' } as never, operator))
        .toMatchObject({ success: false, error: expect.stringContaining('not inside the document store') });
    });
  });
});
