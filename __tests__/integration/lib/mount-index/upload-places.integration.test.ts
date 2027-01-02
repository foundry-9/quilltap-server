/**
 * Where an upload is filed when a folder-backed store keeps its bytes in the
 * database, and what may be put beside it. Nothing on disk shows such an upload,
 * so a folder could be made at its path, which hid it (#1144), and it was filed
 * under a linked folder's path, where another file could take its place (#1145).
 * A real instance and real folders.
 */

jest.mock('@/lib/embedding/embedding-service', () => ({
  ...jest.requireActual('@/lib/embedding/embedding-service'),
  generateEmbeddingForUser: jest.fn(),
}));

import '../../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { failDiskReadsOf } from '../../../helpers/disk-fault';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { getRepositories } from '@/lib/repositories/factory';
import { logger } from '@/lib/logger';
import { createDocument, ensureDocument, readDocument, readDocumentBytes, renameDocument, writeDocument } from '@/lib/documents/core';
import { resolveOperatorDocPathInStore } from '@/lib/documents/operator-doc-actions';
import sharp from 'sharp';
import { saveImageToAlbum } from '@/lib/photos/save-image-to-album';
import { listUserGallery, removeFromUserGallery } from '@/lib/photos/user-gallery-service';
import { getPhotoLinkSummaryBySha256 } from '@/lib/photos/photo-link-summary';
import { getChatGallery } from '@/lib/photos/chat-gallery';
import { lookupPictures } from '@/lib/research/pictures';
import { collapseStaleChatAssets } from '@/lib/background-jobs/maintenance/collapse-stale-chat-assets';
import { generateEmbeddingForUser } from '@/lib/embedding/embedding-service';
import { invalidateMountPoint } from '@/lib/mount-index/mount-chunk-cache';
import { copyFile, deleteFile, linkFile, moveFile, writeFile } from '@/lib/mount-index/file-ops';
import { createFolder, deleteFolder, moveFolder } from '@/lib/mount-index/folder-ops';
import { scanMountPoint } from '@/lib/mount-index/scanner';
import { storeMountFile, type CollisionStrategy } from '@/lib/mount-index/store-file';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';

const belowUpload = { code: 'INVALID_PATH', message: expect.stringContaining('harbor.webp, which is part of its path, is an uploaded file') };
const taken = { code: 'DEST_EXISTS' };

let instance: RealInstance;
let root: string;
let shelfDir: string;
let shelf: string;
let cellar: string;
let counter = 0;

const makeStore = async (name: string, basePath: string) => (await getRepositories().docMountPoints.create({
  name, basePath, mountType: basePath ? 'filesystem' : 'database', storeType: 'documents',
  includePatterns: [], excludePatterns: [], enabled: true,
  lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
  fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
} as never)).id;

/** Store a picture the way the blob route does. */
const upload = (relativePath: string, text = 'the harbor', collisionStrategy: CollisionStrategy = 'overwrite', force = false) => storeMountFile({
  mountPointId: shelf, relativePath, data: Buffer.from(text), originalMimeType: 'image/webp',
  transcodeImages: false, extractText: false, assetStorage: 'database', collisionStrategy, force,
});

const inShelf = (relativePath: string) => path.join(shelfDir, relativePath);
const at = (relativePath: string) => resolveOperatorDocPathInStore(shelf, relativePath);
const bytesAt = async (relativePath: string) => (await readDocumentBytes(await at(relativePath))).data.toString();
const paths = async () => (await getRepositories().docMountFileLinks.findByMountPointId(shelf)).map((l) => l.relativePath).sort();
const folders = async () => (await getRepositories().docMountFolders.findByMountPointId(shelf)).map((f) => f.path).sort();
const isThere = (relativePath: string) => fs.lstat(inShelf(relativePath)).then(() => true, () => false);
const ends = (sourcePath: string, destPath: string, sourceMountPointId = shelf) =>
  ({ sourceMountPointId, sourcePath, destMountPointId: shelf, destPath });
const useTool = (name: string, input: object) => executeDocEditTool(
  name as never,
  { scope: 'document_store', mount_point: shelf, ...input } as never,
  { userId: 'user-1', operatorOverride: true } as never,
);

beforeAll(async () => {
  instance = await startRealInstance('upload-places');
}, 240_000);

afterAll(async () => {
  await instance?.stop();
});

(process.platform === 'win32' ? describe.skip : describe)('an upload whose bytes a folder-backed store keeps in the database', () => {
  beforeEach(async () => {
    counter += 1;
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'upload-places-')));
    shelfDir = path.join(root, 'shelf');
    await fs.mkdir(path.join(shelfDir, 'maps'), { recursive: true });
    await fs.writeFile(inShelf('tide.md'), 'The tide is out.');
    await fs.symlink('maps', inShelf('charts'));
    shelf = await makeStore(`Harbor Notes ${counter}`, shelfDir);
    cellar = await makeStore(`Cellar ${counter}`, '');
    await scanMountPoint((await getRepositories().docMountPoints.findById(shelf))!);
  });

  afterEach(async () => {
    for (const id of [shelf, cellar]) await getRepositories().docMountPoints.update(id, { enabled: false });
    await fs.rm(root, { recursive: true, force: true });
  });

  describe.each(['maps/harbor.webp', 'charts/harbor.webp'])('has nothing put below it, by the path %s (#1144)', (named) => {
    beforeEach(async () => {
      await upload('maps/harbor.webp');
      await storeMountFile({ mountPointId: cellar, relativePath: 'ebb.md', data: Buffer.from('ebb') });
    });

    it.each<[string, (below: string) => Promise<unknown>]>([
      ['written from the store browser', (below) => writeFile({ mountPointId: shelf, relativePath: below, data: Buffer.from('x') })],
      ['written from the store browser by force', (below) => writeFile({ mountPointId: shelf, relativePath: below, data: Buffer.from('x'), force: true })],
      ['uploaded to the folder', (below) => storeMountFile({ mountPointId: shelf, relativePath: below, data: Buffer.from('x'), collisionStrategy: 'overwrite' })],
      ['uploaded to the database', (below) => upload(below, 'x')],
      ['uploaded to the database under a free name', (below) => upload(below, 'x', 'unique-suffix')],
      ['made as a document', async (below) => createDocument(await at(below), 'x')],
      ['made as a blank document', async (below) => ensureDocument(await at(below))],
      ['written as a document', async (below) => writeDocument(await at(below), 'x')],
      ['copied there', (below) => copyFile(ends('tide.md', below))],
      ['hard-linked there', (below) => linkFile(ends('tide.md', below))],
      ['moved there', (below) => moveFile(ends('tide.md', below))],
      ['moved there from a database-backed store', (below) => moveFile(ends('ebb.md', below, cellar))],
      ['renamed to there', async (below) => renameDocument(await at('tide.md'), await at(below))],
    ])('not a file %s', async (_how, act) => {
      for (const below of [`${named}/notes.md`, `${named}/late/notes.md`]) {
        await expect(act(below)).rejects.toMatchObject(belowUpload);
      }

      expect(await isThere('maps/harbor.webp')).toBe(false);
      expect(await paths()).toEqual(['maps/harbor.webp', 'tide.md']);
      expect(await folders()).toEqual(['maps']);
      expect(await fs.readFile(inShelf('tide.md'), 'utf-8')).toBe('The tide is out.');
      expect(await getRepositories().docMountFileLinks.findByMountPointAndPath(cellar, 'ebb.md')).not.toBeNull();
      expect(await bytesAt('maps/harbor.webp')).toBe('the harbor');
      expect(await deleteFile({ mountPointId: shelf, relativePath: 'maps/harbor.webp' })).toMatchObject({ deleted: true });
    });

    it('and the document tools say why', async () => {
      const answers = [
        await useTool('doc_write_file', { path: `${named}/notes.md`, content: 'x' }),
        await useTool('doc_move_file', { path: 'tide.md', new_path: `${named}/notes.md` }),
      ];
      for (const answer of answers) {
        expect(answer).toMatchObject({ success: false, error: expect.stringContaining('harbor.webp, which is part of its path, is an uploaded file') });
      }
      expect(await isThere('maps/harbor.webp')).toBe(false);
    });
  });

  it.each([
    ['in other letter case', 'maps/CAF\u00c9.webp'],
    ['in another Unicode form', 'maps/Cafe\u0301.webp'],
    ['in both, through a linked folder', 'charts/CAFE\u0301.webp'],
  ])('has nothing put below its accented name %s (#1144)', async (_how, named) => {
    await upload('maps/Caf\u00e9.webp');
    const refused = { code: 'INVALID_PATH', message: expect.stringContaining('Caf\u00e9.webp, which is part of its path, is an uploaded file') };

    await expect(writeFile({ mountPointId: shelf, relativePath: `${named}/notes.md`, data: Buffer.from('x') })).rejects.toMatchObject(refused);
    await expect(createDocument(await at(`${named}/late/notes.md`), 'x')).rejects.toMatchObject(refused);
    await expect(createFolder({ mountPointId: shelf, relativePath: named })).rejects.toMatchObject(refused);

    expect(await fs.readdir(inShelf('maps'))).toEqual([]);
    expect(await bytesAt('maps/Caf\u00e9.webp')).toBe('the harbor');
    await writeFile({ mountPointId: shelf, relativePath: 'maps/Caf\u00e9s.webp/notes.md', data: Buffer.from('x') });
    expect(await isThere('maps/Caf\u00e9s.webp/notes.md')).toBe(true);
  });

  it('does not keep a file from being saved in a folder that already took its name', async () => {
    await upload('maps/harbor.webp');
    await fs.mkdir(inShelf('maps/harbor.webp'));
    await fs.writeFile(inShelf('maps/harbor.webp/notes.md'), 'old');

    await writeDocument(await at('maps/harbor.webp/notes.md'), 'new');
    expect((await readDocument(await at('maps/harbor.webp/notes.md'))).content).toBe('new');
    await writeFile({ mountPointId: shelf, relativePath: 'maps/harbor.webp/notes.md', data: Buffer.from('newer'), force: true });
    expect(await fs.readFile(inShelf('maps/harbor.webp/notes.md'), 'utf-8')).toBe('newer');
  });

  it('is not stored below a file on disk', async () => {
    await expect(upload('tide.md/quay.webp')).rejects.toMatchObject({ code: 'INVALID_PATH' });
    expect(await paths()).toEqual(['tide.md']);
    expect(await folders()).toEqual([]);
  });

  it('is not stored where a file or a folder has the path, and takes the next free name', async () => {
    // A picture on disk has no index entry, so only the disk shows it.
    await fs.writeFile(inShelf('maps/pier.webp'), 'on disk');
    await upload('Albums.webp/one.webp');
    await fs.mkdir(inShelf('maps/old.webp'));

    for (const named of ['maps/pier.webp', 'charts/pier.webp', 'Albums.webp', 'maps/old.webp']) {
      await expect(upload(named)).rejects.toMatchObject(taken);
      await expect(upload(named, 'x', 'error-if-exists', true)).rejects.toMatchObject(taken);
    }
    expect(await fs.readFile(inShelf('maps/pier.webp'), 'utf-8')).toBe('on disk');

    await fs.writeFile(inShelf('maps/pier (2).webp'), 'on disk too');
    expect(await upload('charts/pier.webp', 'new', 'unique-suffix')).toMatchObject({ relativePath: 'maps/pier (3).webp' });
    expect(await upload('charts/pier.webp', 'newer', 'unique-suffix')).toMatchObject({ relativePath: 'maps/pier (4).webp' });
    expect(await bytesAt('maps/pier (3).webp')).toBe('new');
  });

  describe('whose folder is now a link to another folder', () => {
    const linkRow = (relativePath: string) => getRepositories().docMountFileLinks.findByMountPointAndPath(shelf, relativePath);

    it.each<[string, (from: string, to: string) => Promise<unknown>]>([
      ['the store browser', (from, to) => moveFile(ends(from, to))],
      ['the document core', async (from, to) => renameDocument(await at(from), await at(to))],
    ])('is what %s moves, and the file of its name there stays', async (_door, move) => {
      const latin = Buffer.from([0x63, 0x61, 0x66, 0xe9]);
      for (const name of ['quay.txt', 'quay.webp']) {
        await storeMountFile({
          mountPointId: shelf, relativePath: `old/${name}`, data: latin, originalMimeType: 'application/octet-stream',
          transcodeImages: false, extractText: false, assetStorage: 'database',
        });
        await fs.writeFile(inShelf(`maps/${name}`), `another ${name}`);
      }
      await fs.symlink('maps', inShelf('old'));
      await scanMountPoint((await getRepositories().docMountPoints.findById(shelf))!);

      for (const name of ['quay.txt', 'quay.webp']) {
        const { id } = (await linkRow(`old/${name}`))!;
        const other = await linkRow(`maps/${name}`);
        const to = `moved${path.extname(name)}`;
        await move(`old/${name}`, to);

        expect(await linkRow(to)).toMatchObject({ id, source: 'database' });
        expect((await readDocumentBytes(await at(to))).data.equals(latin)).toBe(true);
        expect(await fs.readFile(inShelf(`maps/${name}`), 'utf-8')).toBe(`another ${name}`);
        expect((await linkRow(`maps/${name}`))?.id).toBe(other?.id);
        expect(await linkRow(`old/${name}`)).toBeNull();
      }
    });

    it('is what a copy is made of', async () => {
      await upload('old/quay.webp');
      await fs.writeFile(inShelf('maps/quay.webp'), 'another');
      await fs.symlink('maps', inShelf('old'));
      await copyFile(ends('old/quay.webp', 'copy.webp'));
      expect(await fs.readFile(inShelf('copy.webp'), 'utf-8')).toBe('the harbor');
    });
  });

  describe('in a folder that is moved to a database-backed store', () => {
    const moveAlbum = () => moveFolder({ mountPointId: shelf, fromPath: 'album', destMountPointId: cellar, toPath: 'album' });
    const uploadRow = () => getRepositories().docMountFileLinks.findByMountPointAndPath(shelf, 'album/a.webp');
    const inCellar = async () => (await getRepositories().docMountFileLinks.findByMountPointId(cellar)).map((l) => l.relativePath).sort();
    let before: Awaited<ReturnType<typeof uploadRow>>;

    beforeEach(async () => {
      await storeMountFile({
        mountPointId: shelf, relativePath: 'album/a.webp', data: Buffer.from('the harbor'), originalMimeType: 'image/webp',
        description: 'The harbor at dusk', transcodeImages: false, extractText: false, assetStorage: 'database',
      });
      await fs.mkdir(inShelf('album'), { recursive: true });
      for (const name of ['b.md', 'c.md']) await fs.writeFile(inShelf(`album/${name}`), `# ${name}`);
      await scanMountPoint((await getRepositories().docMountPoints.findById(shelf))!);
      before = await uploadRow();
      expect(before).toMatchObject({ description: 'The harbor at dusk' });
    });

    it('goes with its caption', async () => {
      await expect(moveAlbum()).resolves.toMatchObject({ files: 3 });
      expect(await inCellar()).toEqual(['album/a.webp', 'album/b.md', 'album/c.md']);
      expect(await getRepositories().docMountFileLinks.findByMountPointAndPath(cellar, 'album/a.webp')).toMatchObject({ description: 'The harbor at dusk' });
      expect(await paths()).toEqual(['tide.md']);
      expect(await isThere('album')).toBe(false);
    });

    it('stays as it was when a later file cannot be moved', async () => {
      // One that cannot be read, whoever runs the test.
      const readFile = fs.readFile.bind(fs);
      const spy = jest.spyOn(fs, 'readFile').mockImplementation((async (file: string, ...rest: never[]) => {
        if (String(file).endsWith('/c.md')) throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
        return readFile(file, ...rest);
      }) as never);
      try {
        await expect(moveAlbum()).rejects.toMatchObject({ code: 'EACCES' });
      } finally {
        spy.mockRestore();
      }
      expect(await uploadRow()).toEqual(before);
      expect(await bytesAt('album/a.webp')).toBe('the harbor');
      expect(await paths()).toEqual(['album/a.webp', 'album/b.md', 'album/c.md', 'tide.md']);
      expect(await isThere('album/b.md')).toBe(true);
      expect(await inCellar()).toEqual([]);
    });

    it('is named as moved when a later file cannot be taken away', async () => {
      const unlink = fs.unlink.bind(fs);
      const spy = jest.spyOn(fs, 'unlink').mockImplementation(async (file) => {
        if (String(file).endsWith('/c.md')) throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
        return unlink(file);
      });
      try {
        await expect(moveAlbum()).rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('album/a.webp') });
      } finally {
        spy.mockRestore();
      }
      // Every file is in one of the two stores, and none in both.
      expect(await inCellar()).toEqual(['album/a.webp', 'album/b.md']);
      expect(await paths()).toEqual(['album/c.md', 'tide.md']);
    });
  });

  it('is no folder: moving or deleting one at its path finds none', async () => {
    await upload('maps/harbor.webp');
    await expect(moveFolder({ mountPointId: shelf, fromPath: 'maps/harbor.webp', toPath: 'zz' })).rejects.toMatchObject({ code: 'SOURCE_NOT_FOUND' });
    await expect(deleteFolder({ mountPointId: shelf, relativePath: 'maps/harbor.webp' })).rejects.toMatchObject({ code: 'SOURCE_NOT_FOUND' });
    expect(await bytesAt('maps/harbor.webp')).toBe('the harbor');
  });

  describe('saved to an album whose photos folder is a link (#1145)', () => {
    const picture = async (name: string, r: number) => (await storeMountFile({
      mountPointId: cellar, relativePath: `${name}.png`, originalMimeType: 'image/png', enqueueEmbedding: false,
      data: await sharp({ create: { width: 32, height: 24, channels: 3, background: { r, g: 20, b: 90 } } }).png().toBuffer(),
    })).linkId!;
    const save = (fileId: string, caption: string) => saveImageToAlbum({
      mountPointId: shelf, fileId, caption, attribution: { name: 'You', id: 'user-1', role: 'user' },
    });

    it('is filed where the folder really is, known for saved, and shown in the gallery', async () => {
      await fs.symlink('maps', inShelf('photos'));
      const quay = await picture('quay', 200);
      const saved = await save(quay, 'The quay');
      expect(saved.relativePath).toMatch(/^maps\/.+\.webp$/);
      expect((await paths()).filter((p) => p !== 'tide.md')).toEqual([saved.relativePath]);
      expect(await folders()).toEqual(['maps']);
      await expect(save(quay, 'The quay again')).rejects.toMatchObject({ code: 'ALREADY_SAVED', existingRelativePath: saved.relativePath });

      const repos = getRepositories();
      const { entries } = await listUserGallery({ mountPointId: shelf, userId: 'user-1', repos });
      expect(entries.map((entry) => entry.relativePath)).toEqual([saved.relativePath]);
      const { linkers } = await getPhotoLinkSummaryBySha256(saved.sha256, repos);
      expect(linkers.find((linker) => linker.linkId === saved.linkId)).toMatchObject({ isPhotoAlbum: true });
      expect(await removeFromUserGallery({ linkId: saved.linkId, userId: 'user-1', repos })).toMatchObject({ deleted: true });
    });

    // One look fails, as in a moment's trouble with the drive: the looks after it, for a place to file the picture, succeed.
    it('L345: is not saved a second time when the link could not be read to see what is there', async () => {
      await fs.symlink('maps', inShelf('photos'));
      const quay = await picture('quay', 140);
      const saved = await save(quay, 'The quay');
      failDiskReadsOf(inShelf('photos'), { times: 1 });
      try {
        await expect(save(quay, 'The quay again')).rejects.toMatchObject({ code: 'EIO' });
      } finally {
        jest.restoreAllMocks();
      }
      expect((await paths()).filter((p) => p !== 'tide.md')).toEqual([saved.relativePath]);
      await expect(save(quay, 'The quay again')).rejects.toMatchObject({ code: 'ALREADY_SAVED' });
    });

    it("refuses a save in the store's own words while its folder is away", async () => {
      await fs.symlink('maps', inShelf('photos'));
      const quay = await picture('quay', 150);
      await fs.rename(shelfDir, `${shelfDir}-away`);
      try {
        await expect(save(quay, 'The quay')).rejects.toMatchObject({
          name: 'FileOpError', code: 'CONFLICT', message: expect.stringContaining("The store's folder"),
        });
      } finally {
        await fs.rename(`${shelfDir}-away`, shelfDir);
      }
    });

    it('is known for an album picture by the clean-up, the gallery search, the chat gallery and the research tool', async () => {
      // The clean-up takes backdrops, so the album is where a backdrop could be.
      await fs.mkdir(inShelf('restored/story-backgrounds'), { recursive: true });
      await fs.symlink('restored/story-backgrounds', inShelf('photos'));
      const repos = getRepositories();
      const saved = await save(await picture('ferry', 60), 'The ferry');
      const direction = new Float32Array([1, 0, 0]);
      for (const chunk of await repos.docMountChunks.findByLinkId(saved.linkId)) await repos.docMountChunks.updateEmbedding(chunk.id, direction);
      invalidateMountPoint(shelf);
      jest.mocked(generateEmbeddingForUser).mockResolvedValue({ embedding: direction, model: 'test', dimensions: 3, provider: 'test' } as never);

      const found = await listUserGallery({ mountPointId: shelf, userId: 'user-1', query: 'a boat', repos });
      expect(found.entries.map((entry) => entry.linkId)).toEqual([saved.linkId]);
      expect(await lookupPictures({ query: 'a boat', place: 'my-photos' }, { userId: 'user-1' })).toMatchObject({ ok: true, data: { count: 1 } });
      expect(await lookupPictures({ picture: saved.linkId }, { userId: 'user-1' }))
        .toMatchObject({ ok: true, text: expect.stringContaining('My Photos (the album in') });

      const long = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000).toISOString();
      const { id: chatId } = await repos.chats.create({ userId: 'user-1', title: 'The crossing', participants: [] } as never, { createdAt: long, updatedAt: long } as never);
      await repos.chats.addMessage(chatId, {
        type: 'message', id: randomUUID(), role: 'USER', content: 'Look.', attachments: [saved.linkId], createdAt: long,
      } as never);
      expect((await getChatGallery(chatId, repos)).entries).toEqual([expect.objectContaining({ id: saved.linkId, source: 'kept' })]);

      // Filed for the chat as its generated pictures are, beside one that is a leftover.
      const left = (await upload('imported/story-backgrounds/left.webp', 'a leftover')).linkId!;
      for (const linkId of [saved.linkId, left]) {
        await repos.docMountLinkMeta.upsertLinkMeta(linkId, { meta: { source: 'GENERATED', category: 'IMAGE' } as never, subjects: [chatId] });
        getRawMountIndexDatabase()!.prepare("UPDATE doc_mount_file_links SET originalFileName = 'story_background_1700000000000.webp' WHERE id = ?").run(linkId);
      }
      // Two days on: what was stored within the day is left alone.
      expect(await collapseStaleChatAssets(Date.now() + 2 * 24 * 60 * 60 * 1000)).toMatchObject({ filesDeleted: 1, notDoneBecause: [] });
      expect(await repos.docMountFileLinks.findByIdWithContent(saved.linkId)).not.toBeNull();
      expect(await repos.docMountFileLinks.findByIdWithContent(left)).toBeNull();
    });

    it('takes a name nothing on disk has there', async () => {
      await fs.symlink('maps', inShelf('photos'));
      jest.useFakeTimers({ now: new Date('2026-05-14T07:22:33.000Z'), doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'setInterval', 'queueMicrotask', 'clearTimeout', 'clearInterval', 'clearImmediate', 'performance', 'hrtime'] });
      try {
        const first = await save(await picture('dusk', 90), 'The pier');
        await deleteFile({ mountPointId: shelf, relativePath: first.relativePath });
        await fs.writeFile(inShelf(first.relativePath), 'a file on disk');
        const second = await save(await picture('dawn', 30), 'The pier');
        expect(second.relativePath).not.toBe(first.relativePath);
        expect(second.relativePath).toMatch(/^maps\//);
      } finally {
        jest.useRealTimers();
      }
    });

    it('is an ordinary album where photos is a folder', async () => {
      const saved = await save(await picture('mole', 10), 'The mole');
      expect(saved.relativePath).toMatch(/^photos\//);
      expect((await listUserGallery({ mountPointId: shelf, userId: 'user-1', repos: getRepositories() })).entries).toHaveLength(1);
    });
  });

  describe('through a linked folder (#1145)', () => {
    it('is filed where the folder really is, and holds its path there', async () => {
      const stored = await upload('charts/quay.webp');

      expect(stored.relativePath).toBe('maps/quay.webp');
      expect(await paths()).toEqual(['maps/quay.webp', 'tide.md']);
      expect(await folders()).toEqual(['maps']);
      for (const relativePath of ['maps/quay.webp', 'charts/quay.webp']) {
        await expect(writeFile({ mountPointId: shelf, relativePath, data: Buffer.from('another') })).rejects.toMatchObject(taken);
        await expect(upload(relativePath, 'another', 'error-if-exists')).rejects.toMatchObject(taken);
        expect(await bytesAt(relativePath)).toBe('the harbor');
      }
    });

    it('and a character cannot store or delete one in a closed folder by a link to it', async () => {
      await fs.mkdir(inShelf('Disguises'));
      await fs.symlink('Disguises', inShelf('masks'));
      await upload('Disguises/portrait.webp');
      const character = {
        userId: 'user-1', characterId: 'char-1',
        mountPool: { participantMountPointIds: [], groupMountPointIds: [], projectMountPointIds: [shelf], globalMountPointId: null },
      };
      const blobTool = (tool: 'doc_write_blob' | 'doc_delete_blob', at: string, context: object) => executeDocEditTool(
        tool as never,
        { mount_point: shelf, path: at, ...(tool === 'doc_write_blob' ? { data_base64: Buffer.from('x').toString('base64'), mime_type: 'application/octet-stream' } : {}) } as never,
        context as never,
      );

      for (const [tool, named, refusal] of [
        ['doc_write_blob', 'masks/portrait.webp', 'That path cannot be written: '],
        ['doc_write_blob', 'masks/new.bin', 'That path cannot be written: '],
        ['doc_delete_blob', 'masks/portrait.webp', 'Blob not found: '],
      ] as const) {
        expect(await blobTool(tool, named, character)).toMatchObject({ success: false, error: expect.stringContaining(`${refusal}${named}`) });
      }
      expect(await paths()).toEqual(['Disguises/portrait.webp', 'tide.md']);
      expect(await bytesAt('Disguises/portrait.webp')).toBe('the harbor');

      expect(await blobTool('doc_write_blob', 'charts/new.bin', character)).toMatchObject({ success: true, result: { relative_path: 'maps/new.bin' } });
      expect(logger.warn).not.toHaveBeenCalledWith(expect.stringContaining('the gates did not check'), expect.anything());
    });

    it('replaces the upload there, by either path', async () => {
      const first = await upload('maps/quay.webp');
      expect(await upload('charts/quay.webp', 'at dusk')).toMatchObject({ relativePath: 'maps/quay.webp', linkId: first.linkId });
      expect(await upload('charts/quay.webp', 'at dawn', 'error-if-exists', true)).toMatchObject({ linkId: first.linkId });
      expect(await bytesAt('maps/quay.webp')).toBe('at dawn');
      expect(await paths()).toEqual(['maps/quay.webp', 'tide.md']);
    });

    it('replaces one an earlier version filed under the link where that one is', async () => {
      await fs.unlink(inShelf('charts'));
      const old = await upload('charts/quay.webp');
      await fs.symlink('maps', inShelf('charts'));

      expect(await upload('charts/quay.webp', 'at dusk')).toMatchObject({ relativePath: 'charts/quay.webp', linkId: old.linkId });
      expect(await bytesAt('charts/quay.webp')).toBe('at dusk');
      expect(await paths()).toEqual(['charts/quay.webp', 'tide.md']);
    });

    it('is refused where the folder leaves the store', async () => {
      await fs.mkdir(path.join(root, 'outside'));
      await fs.symlink(path.join(root, 'outside'), inShelf('away'));
      await expect(upload('away/quay.webp')).rejects.toMatchObject({ code: 'INVALID_PATH' });
      expect(await paths()).toEqual(['tide.md']);
    });
  });
});
