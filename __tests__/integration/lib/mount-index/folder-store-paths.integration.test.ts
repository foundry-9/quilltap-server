/**
 * What the routes and the Console make of a path that is not where its file
 * is: symbolic links that lead nowhere, a new folder at an upload's path
 * (#1144), an attachment folder that is a link (#1145), a rename in Document
 * Mode while a link leads to the file (#1141), and an accented name spelled
 * another way. A real instance, real folders and real symbolic links.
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

import { randomBytes, randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import sharp from 'sharp';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { getServerSession } from '@/lib/auth/session';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { startupState } from '@/lib/startup/startup-state';
import {
  deleteConsoleAttachmentsForChat, discardConsoleAttachment, findConsoleAttachmentLink, storeConsoleAttachment,
} from '@/lib/console-engine/attachments';
import { getGeneralMountPointId } from '@/lib/instance-settings';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { createDocument } from '@/lib/documents/core';
import { resolveOperatorDocPathInStore } from '@/lib/documents/operator-doc-actions';
import { copyFile, moveFile, writeFile } from '@/lib/mount-index/file-ops';
import { copyFolder, moveFolder } from '@/lib/mount-index/folder-ops';
import { changeFolderStoreIndexOnHost } from '@/lib/mount-index/folder-store-index';
import { listDraftFiles, listDraftFolders, readDraftBytes, writeDraftFile } from '@/lib/themes/drafts/store';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';
import { readMountFileBytes } from '@/lib/mount-index/read-file';
import { reindexLinks } from '@/lib/mount-index/reindex';
import { scanMountPoint } from '@/lib/mount-index/scanner';
import { deconvertStoreToFilesystem } from '@/lib/mount-index/store-admin';
import { sha256OfString } from '@/lib/utils/sha256';
import { detachMountPoint } from '@/lib/mount-index/watcher';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { DELETE, GET, PATCH } from '@/server/routes/v1/mount-points/[id]/blobs/[...path]/route';
import { PATCH as FILES_PATCH, PUT as FILES_PUT } from '@/server/routes/v1/mount-points/[id]/files/[...path]/route';
import { POST as FOLDERS_POST } from '@/server/routes/v1/mount-points/[id]/folders/route';
import { POST as DOCUMENTS_POST } from '@/server/routes/v1/documents/route';
import { handleRenameDocument } from '@/server/routes/v1/chats/[id]/actions/documents';

const API = 'http://localhost:3000/api/v1';

let instance: RealInstance;
let root: string;
let store: string;
let counter = 0;

const inStore = (relativePath: string) => path.join(root, relativePath);
const links = () => getRepositories().docMountFileLinks;
const linkAt = (relativePath: string) => links().findByMountPointAndPath(store, relativePath);
const paths = async () => (await links().findByMountPointId(store)).map((link) => link.relativePath).sort();
const isThere = (relativePath: string) => fs.lstat(inStore(relativePath)).then(() => true, () => false);
const bytesAt = async (relativePath: string) => (await readMountFileBytes(store, relativePath)).bytes.toString();

/** Keep a file's bytes in the database, as the blob route does. */
const upload = (relativePath: string, text = 'the quay') => storeMountFile({
  mountPointId: store, relativePath, data: Buffer.from(text), description: 'The quay at dusk',
  originalMimeType: relativePath.endsWith('.md') ? 'text/markdown' : 'image/webp',
  transcodeImages: false, extractText: false, assetStorage: 'database', collisionStrategy: 'overwrite',
});

const jsonRequest = (url: string, method: string, body?: unknown) => new Request(url, {
  method,
  ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
});
const call = (handler: typeof GET, method: string, relativePath: string, body?: unknown) => handler(
  jsonRequest(`${API}/mount-points/${store}/blobs/${encodeURI(relativePath)}`, method, body),
  { params: Promise.resolve({ id: store, path: relativePath.split('/') }) },
);
const newFolder = (relativePath: string) => FOLDERS_POST(
  jsonRequest(`${API}/mount-points/${store}/folders`, 'POST', { path: relativePath }),
  { params: Promise.resolve({ id: store }) },
);

beforeAll(async () => {
  instance = await startRealInstance('folder-store-paths');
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

(process.platform === 'win32' ? describe.skip : describe)('a path of a folder-backed store', () => {
  beforeEach(async () => {
    counter += 1;
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'folder-store-paths-')));
    await fs.mkdir(inStore('maps'));
    await fs.symlink('maps', inStore('charts'));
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

  describe('with a symbolic link that leads nowhere', () => {
    it('holds nothing, and is no server error', async () => {
      await fs.symlink('loop', inStore('loop'));
      expect((await call(GET, 'GET', 'loop/x.webp')).status).toBe(404);
      expect((await call(PATCH, 'PATCH', 'loop/x.webp', { description: 'Nothing' })).status).toBe(404);
      expect((await call(DELETE, 'DELETE', 'loop/x.webp')).status).toBe(404);
      expect((await call(FILES_PATCH, 'PATCH', 'loop/x.webp', { description: 'Nothing' })).status).toBe(400);
      expect((await call(FILES_PUT, 'PUT', 'loop/x.webp', { content: 'x' })).status).toBe(400);
      expect((await newFolder('loop/new')).status).toBe(400);
    });

    it.each([
      ['goes round in a circle', async () => 'quay.webp'],
      ['leaves the store', async () => path.join(os.tmpdir(), 'somewhere-else.webp')],
    ])('at the place of an upload that another link leads to: the upload answers when the link %s', async (_how, target) => {
      await upload('maps/quay.webp');
      await fs.symlink(await target(), inStore('maps/quay.webp'));

      const got = await call(GET, 'GET', 'charts/quay.webp');
      expect(got.status).toBe(200);
      expect(await got.text()).toBe('the quay');
      expect((await call(PATCH, 'PATCH', 'charts/quay.webp', { description: 'At noon' })).status).toBe(200);
      expect(await linkAt('maps/quay.webp')).toMatchObject({ description: 'At noon' });
    });
  });

  it.each(['maps/quay.webp', 'maps/quay.webp/late', 'charts/quay.webp', 'charts/quay.webp/late'])(
    'takes no new folder at %s, where or below which an upload is (#1144)', async (named) => {
      await upload('maps/quay.webp');

      const res = await newFolder(named);

      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: 'INVALID_PATH', error: expect.stringContaining('quay.webp, which is part of its path, is an uploaded file') });
      expect(await isThere('maps/quay.webp')).toBe(false);
      expect(await bytesAt('maps/quay.webp')).toBe('the quay');
      expect((await newFolder('charts/late')).status).toBe(200);
      expect(await isThere('maps/late')).toBe(true);
    });

  const setGeneral = (id: string | null) => {
    const db = getRawDatabase()!;
    db.prepare("DELETE FROM instance_settings WHERE key = 'generalMountPointId'").run();
    if (id) db.prepare("INSERT INTO instance_settings (key, value) VALUES ('generalMountPointId', ?)").run(id);
  };

  it.each(['another folder', 'nowhere'])('with an upload whose folder became a link to %s: a forced reindex reads the upload', async (target) => {
    await upload('papers/tide.md', 'The tide is out.');
    await fs.writeFile(inStore('maps/tide.md'), 'Another file.');
    await fs.symlink(target === 'nowhere' ? 'papers' : 'maps', inStore('papers'));

    const mount = (await getRepositories().docMountPoints.findById(store))!;
    expect(await reindexLinks(mount, { path: 'papers/tide.md', force: true })).toMatchObject({ succeeded: 1, failed: 0 });

    const link = (await linkAt('papers/tide.md'))!;
    expect(link.source).toBe('database');
    expect((await getRepositories().docMountChunks.findByLinkId(link.id)).map((chunk) => chunk.content)).toEqual(['The tide is out.']);
  });

  describe('for a theme draft behind a symbolic link', () => {
    let general: string | null;
    beforeEach(async () => {
      general = await getGeneralMountPointId();
      setGeneral(store);
    });
    afterEach(() => setGeneral(general));

    it.each([
      ['Themes', 'Design', 'Design/my-theme/images/bg.png'],
      ['Themes/my-theme', 'Design', 'Design/images/bg.png'],
    ])('keeps and lists its pictures as written when %s is the link', async (link, target, filedAt) => {
      const png = await sharp(randomBytes(64 * 64 * 3), { raw: { width: 64, height: 64, channels: 3 } }).png().toBuffer();
      await fs.mkdir(inStore(target), { recursive: true });
      await fs.mkdir(inStore(path.posix.dirname(link)), { recursive: true });
      await fs.symlink(inStore(target), inStore(link));
      const drafts = { mountPointId: store, name: 'General' };

      await writeDraftFile(drafts, 'my-theme', 'images/bg.png', png);

      expect(await paths()).toEqual([filedAt]);
      expect((await readDraftBytes(drafts, 'my-theme', 'images/bg.png')).equals(png)).toBe(true);
      expect((await listDraftFiles(drafts, 'my-theme')).map((file) => file.path)).toEqual(['images/bg.png']);
      expect((await listDraftFolders(drafts)).get('my-theme')!.map((file) => file.path)).toEqual(['images/bg.png']);
      // A picture elsewhere in the store is stored as WebP, as ever.
      const elsewhere = await storeMountFile({ mountPointId: store, relativePath: 'maps/bg.png', data: png, originalMimeType: 'image/png', assetStorage: 'database' });
      expect(elsewhere).toMatchObject({ converted: true, relativePath: 'maps/bg.webp' });
    });
  });

  describe('for a theme draft of a General store that was converted to a folder', () => {
    let general: string | null;
    let folder: string;
    beforeEach(async () => {
      general = await getGeneralMountPointId();
      folder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'folder-store-draft-')));
      store = (await getRepositories().docMountPoints.create({
        name: `Harbor General ${counter}`, basePath: '', mountType: 'database', storeType: 'documents',
        includePatterns: [], excludePatterns: [], enabled: true,
        lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
        fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
      } as never)).id;
      setGeneral(store);
    });
    afterEach(async () => {
      setGeneral(general);
      await detachMountPoint(store);
      await fs.rm(folder, { recursive: true, force: true });
    });

    it.each(['fonts/lamp.woff2', 'images/bg.png'])('saves %s over the file on disk, and a new file in the database', async (file) => {
      const drafts = { mountPointId: store, name: 'General' };
      await writeDraftFile(drafts, 'my-theme', file, Buffer.from('the first'));
      await deconvertStoreToFilesystem(store, folder);
      expect(await fs.readFile(path.join(folder, 'Themes/my-theme', file), 'utf-8')).toBe('the first');

      await writeDraftFile(drafts, 'my-theme', file, Buffer.from('the second'));
      expect(await fs.readFile(path.join(folder, 'Themes/my-theme', file), 'utf-8')).toBe('the second');
      expect((await readDraftBytes(drafts, 'my-theme', file)).toString()).toBe('the second');
      expect(await listDraftFiles(drafts, 'my-theme')).toEqual([expect.objectContaining({ path: file, sha256: sha256OfString('the second') })]);

      for (const text of ['new', 'newer']) await writeDraftFile(drafts, 'my-theme', 'fonts/quay.woff2', Buffer.from(text));
      expect((await readDraftBytes(drafts, 'my-theme', 'fonts/quay.woff2')).toString()).toBe('newer');
      expect(await linkAt('Themes/my-theme/fonts/quay.woff2')).toMatchObject({ source: 'database' });
    });
  });

  describe('for a Console attachment, when the attachment folder is a symbolic link', () => {
    let general: string | null;
    const attach = (filename: string) => storeConsoleAttachment({
      folder: 'Brahma', bytes: Buffer.from(`the bytes of ${filename}`), filename, mimeType: 'text/plain', userId: SINGLE_USER_ID,
    });

    beforeEach(async () => {
      general = await getGeneralMountPointId();
      setGeneral(store);
      await fs.mkdir(inStore('desk/papers'), { recursive: true });
      await fs.symlink('desk/papers', inStore('Brahma'));
    });
    afterEach(() => setGeneral(general));

    it('finds it, and discards it with its message', async () => {
      const attachment = await attach('tides.txt');
      expect(attachment.path).toBe('desk/papers/tides.txt');
      expect(await findConsoleAttachmentLink('Brahma', attachment.id)).toMatchObject({ id: attachment.id });
      // The folder's own names are taken, wherever they are filed.
      const second = await attach('tides.txt');
      expect(second.filename).toBe('tides-2.txt');

      expect(await discardConsoleAttachment('Brahma', attachment.id)).toBe('deleted');
      const repos = { ...getRepositories(), chats: { getMessages: async () => [{ type: 'message', attachments: [second.id] }] } };
      expect(await deleteConsoleAttachmentsForChat('Brahma', repos as never, randomUUID())).toEqual({ deleted: 1, kept: 0 });
      expect(await paths()).toEqual([]);
    });

    it('keeps one that was moved out of the folder', async () => {
      const attachment = await attach('tides.txt');
      await links().moveLink(attachment.id, { mountPointId: store, relativePath: 'desk/tides.txt', fileName: 'tides.txt', folderId: null });
      expect(await findConsoleAttachmentLink('Brahma', attachment.id)).toBeNull();
      expect(await discardConsoleAttachment('Brahma', attachment.id)).toBe('kept-moved');
      expect(await linkAt('desk/tides.txt')).not.toBeNull();
    });

    it('finds one in the root of the store, when the link leads there', async () => {
      await fs.unlink(inStore('Brahma'));
      await fs.symlink('.', inStore('Brahma'));
      const attachment = await attach('tides.txt');
      expect(attachment.path).toBe('tides.txt');
      expect(await discardConsoleAttachment('Brahma', attachment.id)).toBe('deleted');
    });
  });

  describe('renamed in Document Mode while another chat has the file open through a link (#1141)', () => {
    const open = async (chatId: string, filePath: string) => (await getRepositories().chatDocuments.openDocument(chatId, {
      filePath, scope: 'document_store', mountPoint: store, displayTitle: path.basename(filePath),
    })).id;
    const openAt = async (id: string) => (await getRepositories().chatDocuments.findById(id))?.filePath;

    const doors: [string, (filePath: string, newTitle: string) => Promise<Response>][] = [
      ['on its own page', (filePath, newTitle) => DOCUMENTS_POST(
        jsonRequest(`${API}/documents?action=rename-document`, 'POST', { filePath, newTitle, scope: 'document_store', mountPoint: store }),
      )],
      ['in a chat', async (filePath, newTitle) => {
        const repos = getRepositories();
        const chat = await repos.chats.create({ userId: SINGLE_USER_ID, title: 'The harbor', participants: [], operatorMode: true } as never);
        const chatDocumentId = await open(chat.id, filePath);
        const res = await handleRenameDocument(
          jsonRequest(`${API}/chats/${chat.id}?action=rename-document`, 'POST', { newTitle, chatDocumentId }),
          chat.id,
          { user: { id: SINGLE_USER_ID }, repos } as never,
        );
        expect(await openAt(chatDocumentId)).toBe(path.posix.join(path.posix.dirname(filePath), newTitle));
        return res;
      }],
    ];

    it.each(doors)('%s: the other chat follows a new spelling of an accented name', async (_door, rename) => {
      await fs.writeFile(inStore('maps/Caf\u00e9.md'), 'coffee');
      await scanMountPoint((await getRepositories().docMountPoints.findById(store))!);
      const other = await open(randomUUID(), 'charts/Caf\u00e9.md');

      expect((await rename('maps/Caf\u00e9.md', 'CAF\u00c9.md')).status).toBe(200);
      expect(await openAt(other)).toBe('maps/CAF\u00c9.md');
    });

    it.each(doors)('%s: the links are followed before the rename, not after it', async (_door, rename) => {
      await fs.writeFile(inStore('maps/quay.md'), 'quay');
      await scanMountPoint((await getRepositories().docMountPoints.findById(store))!);
      const other = await open(randomUUID(), 'charts/quay.md');
      const unlink = fs.unlink.bind(fs);
      // The link goes as the old name does, so that only an earlier look can have followed it.
      const spy = jest.spyOn(fs, 'unlink').mockImplementation(async (target) => {
        await unlink(target);
        if (String(target).endsWith('/quay.md')) await unlink(inStore('charts'));
      });
      try {
        expect((await rename('maps/quay.md', 'pier.md')).status).toBe(200);
      } finally {
        spy.mockRestore();
      }
      expect(await isThere('charts')).toBe(false);
      expect(await openAt(other)).toBe('maps/pier.md');
    });
  });

  it('renamed in Document Mode to a name that closes it is not told of to the chat', async () => {
    await fs.writeFile(inStore('maps/notes.txt'), '---\ncharacter_read: false\n---\nThe keeper lied.');
    await fs.writeFile(inStore('maps/tide.txt'), 'The tide is out.');
    await scanMountPoint((await getRepositories().docMountPoints.findById(store))!);
    const repos = getRepositories();
    const renameInChat = async (name: string) => {
      const chat = await repos.chats.create({ userId: SINGLE_USER_ID, title: 'The harbor', participants: [], operatorMode: true } as never);
      const { id: chatDocumentId } = await repos.chatDocuments.openDocument(chat.id, {
        filePath: `maps/${name}.txt`, scope: 'document_store', mountPoint: store, displayTitle: `${name}.txt`,
      });
      const res = await handleRenameDocument(
        jsonRequest(`${API}/chats/${chat.id}?action=rename-document`, 'POST', { newTitle: `${name}.md`, chatDocumentId }),
        chat.id,
        { user: { id: SINGLE_USER_ID }, repos } as never,
      );
      expect(res.status).toBe(200);
      return JSON.stringify(await repos.chats.getMessages(chat.id));
    };
    expect(await renameInChat('notes')).toBe('[]');
    expect(await linkAt('maps/notes.md')).toMatchObject({ allowCharacterRead: false });
    expect(await renameInChat('tide')).toContain('tide.md');
  });

  describe('that spells an upload\u2019s accented name another way', () => {
    const OWN = 'maps/Caf\u00e9.webp';
    const spellings: [string, string][] = [
      ['in other letter case', 'maps/CAF\u00c9.webp'],
      ['in another Unicode form', 'maps/Cafe\u0301.webp'],
      ['in both, through a linked folder', 'charts/CAFE\u0301.webp'],
    ];
    const diskTakesBothForOne = async (typed: string) => {
      await fs.writeFile(inStore('maps/\u00e9'), '');
      const other = typed.includes('\u00c9') ? 'maps/\u00c9' : 'maps/e\u0301';
      const one = await isThere(other);
      await fs.unlink(inStore('maps/\u00e9'));
      return one;
    };

    it.each(spellings)('is taken %s', async (_how, typed) => {
      await upload(OWN);
      await fs.writeFile(inStore('tide.md'), 'tide');
      const taken = { code: 'DEST_EXISTS' };

      await expect(writeFile({ mountPointId: store, relativePath: typed, data: Buffer.from('new') })).rejects.toMatchObject(taken);
      await expect(storeMountFile({ mountPointId: store, relativePath: typed, data: Buffer.from('new') })).rejects.toMatchObject(taken);
      await expect(copyFile({ sourceMountPointId: store, sourcePath: 'tide.md', destMountPointId: store, destPath: typed })).rejects.toMatchObject(taken);

      expect(await fs.readdir(inStore('maps'))).toEqual([]);
      expect(await bytesAt(OWN)).toBe('the quay');
      // Another name is free.
      await writeFile({ mountPointId: store, relativePath: 'maps/Caf\u00e9s.webp', data: Buffer.from('new') });
      expect(await isThere('maps/Caf\u00e9s.webp')).toBe(true);
    });

    it.each(spellings)('is written over by force %s, and the file has the upload\u2019s entry', async (_how, typed) => {
      const { linkId } = await upload(OWN);
      const one = await diskTakesBothForOne(typed);

      await writeFile({ mountPointId: store, relativePath: typed, data: Buffer.from('new'), force: true });

      expect(await bytesAt(typed)).toBe('new');
      if (one) {
        const all = await links().findByMountPointId(store);
        expect(all).toHaveLength(1);
        expect(all[0]).toMatchObject({ id: linkId, source: 'filesystem' });
        expect(all[0].relativePath).not.toBe(OWN);
      } else {
        // Two files to this disk: neither hides the other.
        expect(await bytesAt(OWN)).toBe('the quay');
        expect(await linkAt(OWN)).toMatchObject({ id: linkId, source: 'database' });
      }
    });

    it.each(spellings)('is not acted on by a delete %s, and takes no second upload or moved one', async (_how, typed) => {
      const { linkId } = await upload(OWN);
      await upload('b.webp', 'the pier');
      expect((await call(DELETE, 'DELETE', typed)).status).toBe(404);

      await expect(upload(typed, 'the pier')).rejects.toMatchObject({ code: 'DEST_EXISTS' });
      await expect(moveFile({ sourceMountPointId: store, sourcePath: 'b.webp', destMountPointId: store, destPath: typed }))
        .rejects.toMatchObject({ code: 'DEST_EXISTS' });
      const numbered = await storeMountFile({
        mountPointId: store, relativePath: typed, data: Buffer.from('the pier'), originalMimeType: 'image/webp',
        transcodeImages: false, extractText: false, assetStorage: 'database', collisionStrategy: 'unique-suffix',
      });
      expect(numbered.relativePath.normalize('NFC').toLowerCase()).not.toBe(OWN);

      expect(await linkAt(OWN)).toMatchObject({ id: linkId });
      expect(await bytesAt(OWN)).toBe('the quay');
      expect(await bytesAt('b.webp')).toBe('the pier');
      // The upload itself may take the new spelling, and be written over by its own name.
      await upload(OWN, 'the quay at noon');
      await moveFile({ sourceMountPointId: store, sourcePath: OWN, destMountPointId: store, destPath: typed });
      expect(await links().findByIdWithContent(linkId!)).toMatchObject({ source: 'database', relativePath: typed.replace('charts', 'maps') });
    });

    it.each(spellings)('is taken %s by a document too, and by a folder', async (_how, typed) => {
      await upload(OWN);
      const typedMd = typed.replace('.webp', '.md');
      const ownMd = OWN.replace('.webp', '.md');
      await upload(ownMd, 'OLD UPLOAD');
      await fs.writeFile(inStore('tide.md'), 'tide');
      await fs.mkdir(inStore('plans'));
      await fs.writeFile(inStore('plans/x.md'), 'plan');
      await scanMountPoint((await getRepositories().docMountPoints.findById(store))!);
      const tool = (name: string, input: object) => executeDocEditTool(name as never,
        { mount_point: store, ...input } as never, { userId: SINGLE_USER_ID, operatorOverride: true } as never);

      for (const [name, input] of [
        ['doc_write_file', { path: typedMd, content: 'NEW' }],
        ['doc_write_file', { path: typedMd, content: 'NEW', expected_mtime: 1 }],
        ['doc_open_document', { path: typedMd, create: true }],
      ] as const) {
        expect({ name, ...(await tool(name, input)) }).toMatchObject({ success: false, error: expect.stringContaining('in other letter case or accents') });
      }
      expect(await tool('doc_move_file', { path: 'tide.md', new_path: typedMd })).toMatchObject({ success: false, error: expect.stringContaining('already exists') });
      await expect(createDocument(await resolveOperatorDocPathInStore(store, typedMd), 'NEW')).resolves.toEqual({ created: false });
      await expect(moveFolder({ mountPointId: store, fromPath: 'plans', toPath: typed })).rejects.toMatchObject({ code: 'DEST_EXISTS' });
      await expect(copyFolder({ mountPointId: store, fromPath: 'plans', toPath: typed })).rejects.toMatchObject({ code: 'DEST_EXISTS' });

      expect(await fs.readdir(inStore('maps'))).toEqual([]);
      expect(await bytesAt(OWN)).toBe('the quay');
      expect(await bytesAt(ownMd)).toBe('OLD UPLOAD');
      // By its own name the upload is written over, as any is.
      expect(await tool('doc_write_file', { path: ownMd, content: 'NEW' })).toMatchObject({ success: true });
      expect(await bytesAt(ownMd)).toBe('NEW');
    });

    it('keeps its row and bytes when a file that nobody asked to replace it arrives there', async () => {
      const { linkId } = await upload(OWN.replace('.webp', '.md'), 'OLD UPLOAD');
      await fs.writeFile(inStore('maps/CAF\u00c9.md'), 'NEW');
      await changeFolderStoreIndexOnHost({ kind: 'file-written', file: { mountPointId: store, relativePath: 'maps/CAF\u00c9.md' } });
      const kept = await links().findByIdWithContent(linkId!);
      expect(kept).toMatchObject({ source: 'database', relativePath: 'maps/Caf\u00e9.md' });
      expect((await getRepositories().docMountBlobs.readDataByFileId(kept!.fileId))!.toString()).toBe('OLD UPLOAD');
    });
  });
});
