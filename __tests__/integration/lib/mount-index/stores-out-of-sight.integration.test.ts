/**
 * A folder store that is switched off and that no scan has finished here is out of
 * sight (refactor 5.1, S9.P33, #1512): every reader of a store's bytes asks the read
 * door, and answers nothing of the folder. An upload that the database holds for such
 * a store is served. Making a store and unfreezing one start the scan after which it
 * is read, and a restore puts a folder store that arrives switched off out of sight.
 */

jest.unmock('@/lib/auth/session');
jest.unmock('@/lib/file-storage/character-vault-bridge');
jest.unmock('@/lib/file-storage/user-uploads-bridge');
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: () => true, waitForReady: async () => true, areMigrationsComplete: () => true,
    isPepperResolved: () => true, getPhase: () => 'complete', getPepperState: () => 'resolved',
    getStructuralProblems: () => [], getStartupStop: () => null, addMigrationWarning: () => undefined,
  },
}));
// ESM only, and reached through the routes' imports.
jest.mock('fontkit', () => ({}));
jest.mock('@/lib/services/markdown-render-html', () => ({}));
jest.mock('@/lib/background-jobs/processor', () => ({ ...jest.requireActual('@/lib/background-jobs/processor'), ensureProcessorRunning: jest.fn() }));
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));
jest.mock('@/lib/mount-index/db-store-events', () => ({
  ...jest.requireActual('@/lib/mount-index/db-store-events'), onDocumentWritten: jest.fn(),
}));
// The watcher of a store that is made here would outlast it.
jest.mock('@/lib/mount-index/watcher', () => ({
  ...jest.requireActual('@/lib/mount-index/watcher'), attachMountPoint: jest.fn(async () => undefined), refreshMountPoint: jest.fn(async () => undefined),
}));
// What the describer is handed is what matters; no model is asked.
jest.mock('@/lib/chat/file-attachment-fallback', () => ({
  ...jest.requireActual('@/lib/chat/file-attachment-fallback'),
  generateImageDescription: jest.fn(async () => ({ type: 'image_description', imageDescription: 'A lantern on a quay.' })),
}));

import '../../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import sharp from 'sharp';

import { looksUnder, withoutALookUnder } from '../../../helpers/disk-looks';
import { withJobsHeld } from '../../../helpers/jobs-held';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { createBackup } from '@/lib/backup/backup-service';
import { deleteUserData } from '@/lib/backup/restore/delete-service';
import { restore } from '@/lib/backup/restore/restore';
import { generateImageDescription } from '@/lib/chat/file-attachment-fallback';
import { loadChatFilesForLLM } from '@/lib/chat-files';
import { buildTurnDocReferences, collectDocReferenceSources } from '@/lib/chat/context/doc-references-section';
import { describeConsoleAttachments } from '@/lib/console-engine/attachments';
import { createNdjsonStream } from '@/lib/export/ndjson-writer';
import { findStoredFilesByLinkIds } from '@/lib/files/stored-file-records';
import { getBuiltInStoreIdOrThrow } from '@/lib/instance-settings';
import { listAllReadableStores } from '@/lib/documents/operator-doc-actions';
import { ensureBuiltInStores } from '@/lib/mount-index/built-in-stores';
import { storeOutOfSight } from '@/lib/mount-index/capabilities';
import { searchDocumentFiles } from '@/lib/mount-index/document-file-search';
import { searchDocumentText } from '@/lib/mount-index/document-text-search';
import { beginStoreBuild, dropStoreBuild } from '@/lib/mount-index/store-builds';
import { backfillUploadBlobText } from '@/lib/mount-index/backfill-upload-blob-text';
import { scanAllMountPoints } from '@/lib/mount-index/scan-runner';
import { scanMountPoint } from '@/lib/mount-index/scanner';
import { settleInterruptedStoreWork } from '@/lib/mount-index/store-admin';
import { removeLeftStoreBuilds } from '@/lib/mount-index/store-builds';
import { startMountWatchers, stopMountWatchers } from '@/lib/mount-index/watcher';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { listToolsFolderFiles } from '@/lib/pascal/custom-tools';
import { listChatGallery } from '@/lib/photos/chat-gallery';
import { getRepositories } from '@/lib/repositories/factory';
import { lookupPictures } from '@/lib/research/pictures';
import { attachDocReferences, loadAndProcessFiles, rehydrateUserAttachments } from '@/lib/services/chat-message/context-builder.service';
import { extractFileContent } from '@/lib/services/file-content-extractor';
import { loadProsperoProjectContext } from '@/lib/services/prospero-notifications/writer';
import { backfillCharacterVaults } from '@/lib/startup/backfill-character-vaults';
import { backfillGroupStores } from '@/lib/startup/backfill-group-stores';
import { backfillProjectStores } from '@/lib/startup/backfill-project-stores';
import { requeueUnembeddedChunks } from '@/lib/startup/requeue-unembedded-chunks';
import { settleLegacyFileReferences } from '@/lib/startup/settle-legacy-file-references';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';
import { collectScriptorium } from '@/lib/tools/almanack/phase4-scriptorium';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import * as chatFilesRoute from '@/server/routes/v1/chats/[id]/files/route';
import * as qtapTargetRoute from '@/server/routes/v1/chats/[id]/qtap-target/route';
import * as chatRoute from '@/server/routes/v1/chats/[id]/route';
import * as fileRoute from '@/server/routes/v1/files/[id]/route';
import * as blobRoute from '@/server/routes/v1/mount-points/[id]/blobs/[...path]/route';
import * as storeFilesRoute from '@/server/routes/v1/mount-points/[id]/files/route';
import * as storeFileRoute from '@/server/routes/v1/mount-points/[id]/files/[...path]/route';
import * as storeRoute from '@/server/routes/v1/mount-points/[id]/route';
import * as storesRoute from '@/server/routes/v1/mount-points/route';
import * as photoRoute from '@/server/routes/v1/photos/[id]/route';
import * as photosRoute from '@/server/routes/v1/photos/route';

const MARK = 'The harbour master keeps the seventh key.';
const SAID = /has not been scanned here yet/;

let instance: RealInstance;
let root: string, folder: string, shelf: string, characterId: string, vault: string, chatId: string;
let pictureId: string, noteId: string;
let picture: Buffer;
let counter = 0;
const repos = () => getRepositories();
const row = async (id: string) => (await repos().docMountPoints.findById(id))!;
const setStore = (id: string, patch: object) => repos().docMountPoints.update(id, patch as never);

const makeStore = async (name: string, over: object = {}) => (await repos().docMountPoints.create({
  name, basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [],
  enabled: true, lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
  fileCount: 0, chunkCount: 0, totalSizeBytes: 0, ...over,
} as never)).id;

type Handler = (request: Request, context?: unknown) => Promise<Response>;
const call = async (handler: unknown, at: string, params?: object, init?: RequestInit) => {
  const res = await (handler as Handler)(new Request(`http://localhost:3000/api/v1/${at}`, init), params ? { params: Promise.resolve(params) } : undefined);
  return { status: res.status, bytes: Buffer.from(await res.arrayBuffer()) };
};
const post = (body: object): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const useTool = (name: string, input: object) => executeDocEditTool(name as never, input as never,
  { userId: SINGLE_USER_ID, chatId: '', characterId } as never) as Promise<{ success: boolean; error?: string; formattedText?: string }>;

/** The library's "send to the chat" for a file of the folder store. */
const attach = (relativePath: string) => call(chatFilesRoute.POST, `chats/${chatId}/files?action=attach-mount-file`, { id: chatId }, post({ mountPointId: folder, relativePath }));
const say = (over: object) => repos().chats.addMessage(chatId, {
  id: randomUUID(), type: 'message', role: 'USER', content: 'Look at this.', attachments: [], createdAt: '2026-01-02T00:00:00.000Z', ...over,
} as never);

async function until(check: () => Promise<boolean>, what: string) {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Waited in vain for ${what}`);
}

/** The entry of a file on disk, which a store has that was indexed and never finished a scan. */
async function entryFor(relativePath: string, bytes: Buffer, fileType: string): Promise<string> {
  await repos().docMountFileLinks.linkFilesystemFile({
    mountPointId: folder, relativePath, fileName: path.posix.basename(relativePath), fileType,
    sha256: sha256OfBuffer(bytes), fileSizeBytes: bytes.length, lastModified: new Date().toISOString(),
  } as never);
  return (await repos().docMountFileLinks.findByMountPointAndPath(folder, relativePath))!.id;
}

beforeAll(async () => {
  instance = await startRealInstance('stores-out-of-sight', { template: true });
  if (!(await repos().users.findById(SINGLE_USER_ID))) {
    await repos().users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
  await ensureBuiltInStores();
}, 240_000);

afterAll(async () => { await instance?.stop(); });

beforeEach(async () => {
  counter += 1;
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'out-of-sight-')));
  picture = await sharp({ create: { width: 4, height: 4, channels: 3, background: { r: counter, g: 80, b: 120 } } }).webp().toBuffer();
  await fs.mkdir(path.join(root, 'Tools'));
  await fs.mkdir(path.join(root, 'Seventh'));
  await fs.writeFile(path.join(root, 'marked.md'), MARK);
  await fs.writeFile(path.join(root, 'no-entry.md'), MARK);
  await fs.writeFile(path.join(root, 'marked.webp'), picture);
  await fs.writeFile(path.join(root, 'Tools/seventh.tool.json'), '{}');
  folder = await makeStore(`Cellar ${counter}`, { basePath: root, mountType: 'filesystem' });
  shelf = await makeStore(`Shelf ${counter}`);
  pictureId = await entryFor('marked.webp', picture, 'blob');
  // A caption that is no description, so that `look` goes to the picture itself.
  await repos().docMountFileLinks.update(pictureId, { description: 'Story background for: the quay' } as never);
  await repos().docMountLinkMeta.upsertLinkMeta(pictureId, { meta: { category: 'IMAGE', source: 'UPLOADED' } } as never);
  noteId = await entryFor('marked.md', Buffer.from(MARK), 'markdown');
  const character = await repos().characters.create({ userId: SINGLE_USER_ID, name: `Ottoline ${counter}`, description: 'Keeps the lamp.' } as never);
  characterId = character.id;
  vault = (await repos().characters.findByIdRaw(characterId))!.characterDocumentMountPointId!;
  chatId = (await repos().chats.create({
    userId: SINGLE_USER_ID, title: 'The harbour', tags: [],
    participants: [{
      id: randomUUID(), type: 'CHARACTER', characterId, controlledBy: 'user', status: 'active', displayOrder: 0, isActive: true,
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    }],
  } as never)).id;
  jest.mocked(generateImageDescription).mockClear();
}, 120_000);

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

/** Each answers with everything it handed out; `holds` is in it while the store may be read. */
const BYTES: Record<string, { read: () => Promise<Buffer>; holds: () => Buffer }> = {
  'keep_image': {
    read: async () => {
      await useTool('keep_image', { uuid: pictureId });
      return Buffer.concat(await Promise.all((await repos().docMountFileLinks.findByMountPointId(vault))
        .filter((link) => link.fileType === 'blob').map(async (link) => (await repos().docMountBlobs.readDataByFileId(link.fileId)) ?? Buffer.alloc(0))));
    },
    holds: () => picture,
  },
  'describe_image, a fresh look': {
    read: async () => {
      await useTool('describe_image', { uuid: pictureId, look: true });
      return Buffer.concat(jest.mocked(generateImageDescription).mock.calls.map(([file]) => Buffer.from(file.data ?? '', 'base64')));
    },
    holds: () => picture,
  },
  'GET files/<id>, a picture': { read: async () => (await call(fileRoute.GET, `files/${pictureId}`, { id: pictureId })).bytes, holds: () => picture },
  'GET files/<id>, a document': { read: async () => (await call(fileRoute.GET, `files/${noteId}`, { id: noteId })).bytes, holds: () => Buffer.from(MARK) },
  'GET mount-points/<id>/files/<path>': {
    read: async () => (await call(storeFileRoute.GET, `mount-points/${folder}/files/marked.md`, { id: folder, path: ['marked.md'] })).bytes, holds: () => Buffer.from(MARK),
  },
  'GET mount-points/<id>/files/<path>?raw=1': {
    read: async () => (await call(storeFileRoute.GET, `mount-points/${folder}/files/marked.md?raw=1`, { id: folder, path: ['marked.md'] })).bytes, holds: () => Buffer.from(MARK),
  },
  'the same, for a file that has no entry': {
    read: async () => Buffer.concat([
      (await call(storeFileRoute.GET, `mount-points/${folder}/files/no-entry.md`, { id: folder, path: ['no-entry.md'] })).bytes,
      (await call(storeFileRoute.GET, `mount-points/${folder}/files/no-entry.md?raw=1`, { id: folder, path: ['no-entry.md'] })).bytes,
    ]),
    holds: () => Buffer.from(MARK),
  },
  'the list of the store\'s folders': {
    read: async () => (await call(storeFilesRoute.GET, `mount-points/${folder}/files`, { id: folder })).bytes, holds: () => Buffer.from('Seventh'),
  },
  'a copy of a file into another store': {
    read: async () => {
      await call(storeRoute.POST, `mount-points/${folder}?action=copy-file`, { id: folder }, post({ sourcePath: 'marked.md', destMountPointId: shelf, destPath: 'taken.md' }));
      return Buffer.from((await repos().docMountDocuments.findByMountPointId(shelf)).map((doc) => doc.content).join());
    },
    holds: () => Buffer.from(MARK),
  },
  'a copy of a folder into another store': {
    read: async () => (await call(storeRoute.POST, `mount-points/${folder}?action=copy-folder`, { id: folder }, post({ fromPath: 'Tools', toPath: 'Taken', destMountPointId: shelf }))).bytes,
    holds: () => Buffer.from('seventh'),
  },
  'the files of its Tools folder': {
    read: async () => Buffer.from(JSON.stringify(await listToolsFolderFiles(await row(folder)).catch(() => []))), holds: () => Buffer.from('seventh'),
  },
};

describe('every reader of a store\'s bytes asks the read door', () => {
  it.each(Object.entries(BYTES))('%s: open and frozen it is read, out of sight it is refused', async (_name, { read, holds }) => {
    await setStore(folder, { enabled: false });
    expect((await withoutALookUnder(root, read)).includes(holds())).toBe(false);
    await setStore(folder, { enabled: false, lastScannedAt: '2026-01-01T00:00:00.000Z' });
    expect((await read()).includes(holds())).toBe(true);
  });

  it('a route says why, and names neither the store nor its folder', async () => {
    await setStore(folder, { enabled: false });
    for (const at of ['marked.md', 'no-entry.md', 'not-there.md']) {
      const answer = await call(storeFileRoute.GET, `mount-points/${folder}/files/${at}`, { id: folder, path: [at] });
      expect(answer.status).toBe(409);
      const said = answer.bytes.toString();
      expect(said).toMatch(SAID);
      expect(said).not.toMatch(/import/);
      expect(said).not.toContain(root);
      expect(said).not.toContain('Cellar');
    }
  });

  it('serves an upload that the database holds for the store to a person, by each address, and to nobody else', async () => {
    const held = await sharp({ create: { width: 4, height: 4, channels: 3, background: { r: counter, g: 200, b: 10 } } }).webp().toBuffer();
    await storeMountFile({
      mountPointId: folder, relativePath: 'held.webp', data: held, originalMimeType: 'image/webp',
      transcodeImages: false, extractText: false, assetStorage: 'database', collisionStrategy: 'overwrite',
    });
    const { id } = (await repos().docMountFileLinks.findByMountPointAndPath(folder, 'held.webp'))!;
    await setStore(folder, { enabled: false });
    const at = { id: folder, path: ['held.webp'] };
    await withoutALookUnder(root, async () => {
      expect((await call(blobRoute.GET, `mount-points/${folder}/blobs/held.webp`, at)).bytes).toEqual(held);
      expect((await call(storeFileRoute.GET, `mount-points/${folder}/files/held.webp?raw=1`, at)).bytes).toEqual(held);
      expect((await call(fileRoute.GET, `files/${id}`, { id })).bytes).toEqual(held);
      expect((await call(fileRoute.GET, `files/${id}?action=thumbnail`, { id })).status).toBe(200);

      expect(await loadChatFilesForLLM([id], {})).toEqual([]);
      expect(await loadChatFilesForLLM([id], { operatorReach: true })).toEqual([]);
      expect(await attach('held.webp')).toMatchObject({ status: 409 });
      expect(await useTool('keep_image', { uuid: id })).toMatchObject({ success: false });
      expect(await useTool('describe_image', { uuid: id, look: true })).toMatchObject({ success: false });
      await call(storeRoute.POST, `mount-points/${folder}?action=copy-file`, { id: folder }, post({ sourcePath: 'held.webp', destMountPointId: shelf, destPath: 'taken.webp' }));
      expect(await repos().docMountFileLinks.findByMountPointId(shelf)).toEqual([]);
    });
    expect(generateImageDescription).not.toHaveBeenCalled();
  });

  it('refuses a store that an import is still building', async () => {
    const id = await beginStoreBuild(`Shelf ${counter}`);
    try {
      await repos().docMountFileLinks.linkDocumentContent({
        mountPointId: id, relativePath: 'marked.md', fileName: 'marked.md', folderId: null, fileType: 'markdown', content: MARK,
        contentSha256: sha256OfBuffer(Buffer.from(MARK)), plainTextLength: MARK.length, fileSizeBytes: MARK.length,
      } as never);
      const at = { id, path: ['marked.md'] };
      for (const answer of [
        await call(storeFileRoute.GET, `mount-points/${id}/files/marked.md`, at),
        await call(blobRoute.GET, `mount-points/${id}/blobs/marked.md`, at),
        await call(storeRoute.POST, `mount-points/${id}?action=copy-file`, { id }, post({ sourcePath: 'marked.md', destMountPointId: shelf, destPath: 'taken.md' })),
      ]) {
        expect(answer.status).toBe(409);
        expect(answer.bytes.toString()).not.toContain(MARK);
      }
    } finally {
      dropStoreBuild(id);
    }
  });
});

describe('a scan is what opens a folder store', () => {
  const patch = (id: string, body: object) => call(storeRoute.PATCH, `mount-points/${id}`, { id }, { ...post(body), method: 'PATCH' });
  const scanned = (id: string) => until(async () => { const store = await row(id); return !!store.lastScannedAt && store.scanStatus === 'idle'; }, 'the scan');

  it('making one that is on starts it, so the store is read once it is frozen', async () => {
    const answer = await call(storesRoute.POST, 'mount-points', undefined, post({ name: `Loft ${counter}`, basePath: root, mountType: 'filesystem' }));
    const { mountPoint } = JSON.parse(answer.bytes.toString());
    await scanned(mountPoint.id);
    expect((await patch(mountPoint.id, { enabled: false })).status).toBe(200);
    expect(storeOutOfSight(await row(mountPoint.id))).toBeNull();
    expect((await call(storeFileRoute.GET, `mount-points/${mountPoint.id}/files/marked.md?raw=1`, { id: mountPoint.id, path: ['marked.md'] })).bytes.toString()).toBe(MARK);
  });

  it('unfreezing one starts it, and it finds what changed meanwhile', async () => {
    await setStore(folder, { enabled: false });
    await fs.writeFile(path.join(root, 'later.md'), 'Written while it was frozen.');
    expect((await patch(folder, { enabled: true })).status).toBe(200);
    await scanned(folder);
    expect(await repos().docMountFileLinks.findByMountPointAndPath(folder, 'later.md')).not.toBeNull();
    await setStore(folder, { enabled: false });
    expect(storeOutOfSight(await row(folder))).toBeNull();
  });
});

describe('the album of a frozen store can be looked into, and is no place to save to', () => {
  const albums = async (answer: { bytes: Buffer }) => {
    const body = JSON.parse(answer.bytes.toString());
    return (body.albums ?? body.data?.albums) as Array<{ mountPointId: string; frozen?: true; isDefault?: boolean; isUserCharacter?: boolean }>;
  };

  it('in the selector of the Photos page', async () => {
    await setStore(shelf, { enabled: false });
    await setStore(folder, { enabled: false });
    const listed = await albums(await call(photosRoute.GET, 'photos?action=albums'));
    expect(listed.find((album) => album.mountPointId === shelf)).toMatchObject({ frozen: true });
    expect(listed.map((album) => album.mountPointId)).not.toContain(folder);
  });

  it('in the albums of a chat, where the default is one that takes a picture', async () => {
    const ask = async () => albums(await call(chatRoute.GET, `chats/${chatId}?action=photo-albums`, { id: chatId }));
    expect((await ask()).find((album) => album.isDefault)).toMatchObject({ mountPointId: vault });
    await setStore(vault, { enabled: false });
    const frozen = await ask();
    expect(frozen.find((album) => album.mountPointId === vault)).toMatchObject({ frozen: true, isUserCharacter: true });
    expect(frozen.filter((album) => album.isDefault)).toHaveLength(1);
    expect(frozen.find((album) => album.isDefault)!.mountPointId).not.toBe(vault);
  });
});

const CLOSED = `---
character_read: false
---
${MARK}`;
const at = (relativePath: string) => path.join(root, relativePath);

/** What the folder may hold where the index has `ask.md` and `Pictures/ask.webp`. */
const ON_DISK: Record<string, () => Promise<void>> = {
  'nothing': async () => undefined,
  'the file': async () => { await fs.writeFile(at('ask.md'), MARK); await fs.mkdir(at('Pictures')); await fs.writeFile(at('Pictures/ask.webp'), picture); },
  'a file that is closed to characters': async () => { await fs.writeFile(at('ask.md'), CLOSED); await fs.mkdir(at('Pictures')); await fs.writeFile(at('Pictures/ask.webp'), CLOSED); },
  'other bytes': async () => { await fs.writeFile(at('ask.md'), 'Other words.'); await fs.mkdir(at('Pictures')); await fs.writeFile(at('Pictures/ask.webp'), 'other'); },
  'a file that cannot be read': async () => { await fs.writeFile(at('ask.md'), MARK, { mode: 0o000 }); await fs.mkdir(at('Pictures')); await fs.writeFile(at('Pictures/ask.webp'), picture, { mode: 0o000 }); },
  'a folder': async () => { await fs.mkdir(at('ask.md')); await fs.mkdir(at('Pictures/ask.webp'), { recursive: true }); },
  'a link to another file': async () => { await fs.writeFile(at('real.md'), MARK); await fs.symlink('real.md', at('ask.md')); },
  'a photos folder that is a link': async () => { await fs.mkdir(at('Pictures')); await fs.symlink('Pictures', at('photos')); await fs.writeFile(at('Pictures/ask.webp'), picture); },
  'the file under another name too': async () => { await fs.writeFile(at('ask.md'), MARK); await fs.link(at('ask.md'), at('twin.md')); },
};

describe('no answer about a store that is out of sight differs by what its folder holds', () => {
  let askId: string, askPictureId: string;
  const text = ({ status, bytes }: { status: number; bytes: Buffer }) => `${status} ${bytes.toString()}`;
  const askAt = () => ({ id: folder, path: ['ask.md'] });

  const DOORS: Record<string, { ask: () => Promise<unknown>; says: RegExp }> = {
    'keep_image, a text': { ask: () => useTool('keep_image', { uuid: askId }), says: /"success":false/ },
    'keep_image, a picture': { ask: () => useTool('keep_image', { uuid: askPictureId }), says: /"success":false/ },
    'describe_image': { ask: () => useTool('describe_image', { uuid: askPictureId, look: true }), says: /"success":false/ },
    'an attachment that a model would read': { ask: () => loadChatFilesForLLM([askId, askPictureId], {}), says: /^\[\]$/ },
    'an attachment of a console': { ask: () => loadChatFilesForLLM([askId, askPictureId], { operatorReach: true }), says: /^\[\]$/ },
    'POST chats/<id>/files?action=attach-mount-file': { ask: async () => text(await attach('ask.md')), says: /^"409 .*has not been scanned here yet/ },
    'the same, for a picture': { ask: async () => text(await attach('Pictures/ask.webp')), says: /^"409 .*has not been scanned here yet/ },
    'DELETE mount-points/<id>/files/<path>': {
      ask: async () => text(await call(storeFileRoute.DELETE, `mount-points/${folder}/files/ask.md`, askAt(), { method: 'DELETE' })), says: /^"409 .*frozen/,
    },
    'DELETE of a path that has no entry': {
      ask: async () => text(await call(storeFileRoute.DELETE, `mount-points/${folder}/files/twin.md`, { id: folder, path: ['twin.md'] }, { method: 'DELETE' })), says: /^"409 .*frozen/,
    },
    'GET mount-points/<id>/files/<path>?action=links': {
      ask: async () => text(await call(storeFileRoute.GET, `mount-points/${folder}/files/ask.md?action=links`, askAt())), says: /^"200 .*locations/,
    },
    'the same, through a folder that may be a link': {
      ask: async () => text(await call(storeFileRoute.GET, `mount-points/${folder}/files/photos/ask.webp?action=links`, { id: folder, path: ['photos', 'ask.webp'] })), says: /^"/,
    },
    'DELETE through a folder that may be a link': {
      ask: async () => text(await call(storeFileRoute.DELETE, `mount-points/${folder}/files/photos/ask.webp`, { id: folder, path: ['photos', 'ask.webp'] }, { method: 'DELETE' })), says: /^"409 .*frozen/,
    },
    'GET photos/<linkId>': { ask: async () => text(await call(photoRoute.GET, `photos/${askPictureId}`, { id: askPictureId })), says: /^"404 / },
    'DELETE photos/<linkId>': {
      ask: async () => text(await call(photoRoute.DELETE, `photos/${askPictureId}`, { id: askPictureId }, { method: 'DELETE' })), says: /^"4\d\d /,
    },
    'the gallery of a chat': { ask: () => listChatGallery(chatId, repos()), says: /^\[\]$|"source":"attachment"/ },
    'GET files/<id>': { ask: async () => text(await call(fileRoute.GET, `files/${askId}`, { id: askId })), says: /^"409 .*has not been scanned here yet/ },
    'GET files/<id>?action=thumbnail': {
      ask: async () => text(await call(fileRoute.GET, `files/${pictureId}?action=thumbnail`, { id: pictureId })), says: /^"409 .*has not been scanned here yet/,
    },
    'GET chats/<id>/qtap-target': {
      ask: async () => text(await call(qtapTargetRoute.GET, `chats/${chatId}/qtap-target?scope=document_store&mountPoint=${folder}&filePath=ask.md`, { id: chatId })),
      says: /^"409 .*has not been scanned here yet/,
    },
    'GET mount-points/<id>/files/<path>': {
      ask: async () => text(await call(storeFileRoute.GET, `mount-points/${folder}/files/ask.md`, askAt())), says: /^"409 .*has not been scanned here yet/,
    },
  };

  /** The other readers, and the writes that are refused. What each says is its own affair; that it is one thing is not. */
  const act = (action: string, body: object) => async () => text(await call(storeRoute.POST, `mount-points/${folder}?action=${action}`, { id: folder }, post(body)));
  const OTHERS: Record<string, () => Promise<unknown>> = {
    'GET mount-points/<id>': async () => text(await call(storeRoute.GET, `mount-points/${folder}`, { id: folder })),
    'GET mount-points/<id>/files': async () => text(await call(storeFilesRoute.GET, `mount-points/${folder}/files`, { id: folder })),
    'GET mount-points/<id>/blobs/<path>, a file on disk': async () => text(await call(blobRoute.GET, `mount-points/${folder}/blobs/ask.md`, askAt())),
    'GET mount-points/<id>/blobs/<path>, an upload': async () => text(await call(blobRoute.GET, `mount-points/${folder}/blobs/Pictures/ask.webp`, { id: folder, path: ['Pictures', 'ask.webp'] })),
    'PUT mount-points/<id>/files/<path>': async () => text(await call(storeFileRoute.PUT, `mount-points/${folder}/files/ask.md`, askAt(), { ...post({ content: 'New.', force: true }), method: 'PUT' })),
    'PATCH mount-points/<id>/files/<path>': async () => text(await call(storeFileRoute.PATCH, `mount-points/${folder}/files/Pictures/ask.webp`, { id: folder, path: ['Pictures', 'ask.webp'] }, { ...post({ description: 'A quay.' }), method: 'PATCH' })),
    'move-file': act('move-file', { sourcePath: 'ask.md', destPath: 'moved.md' }),
    'move-file into another store': async () => act('move-file', { sourcePath: 'ask.md', destMountPointId: shelf, destPath: 'moved.md' })(),
    'copy-file': async () => act('copy-file', { sourcePath: 'ask.md', destMountPointId: shelf, destPath: 'taken.md' })(),
    'link-file': async () => act('link-file', { sourcePath: 'ask.md', destMountPointId: shelf, destPath: 'linked.md' })(),
    'unlink-file': act('unlink-file', { path: 'ask.md' }),
    'copy-folder': async () => act('copy-folder', { fromPath: 'Pictures', toPath: 'Taken', destMountPointId: shelf })(),
    'move-folder': act('move-folder', { fromPath: 'Pictures', toPath: 'Moved' }),
    'delete-folder': act('delete-folder', { path: 'Pictures' }),
    'reindex': act('reindex', {}),
    'embed': act('embed', {}),
    'scan': act('scan', {}),
    'convert': act('convert', {}),
    'My Photos': async () => text(await call(photosRoute.GET, 'photos')),
    'the album of the store': async () => text(await call(photosRoute.GET, `photos?mountPointId=${folder}`)),
    'the picture lookup of a console': () => lookupPictures({ picture: askPictureId }, { userId: SINGLE_USER_ID }),
    'the pictures of a chat, for a console': () => lookupPictures({ conversation: chatId }, { userId: SINGLE_USER_ID }),
    'doc_read_blob': () => useTool('doc_read_blob', { mount_point: folder, path: 'Pictures/ask.webp' }),
    'doc_list_blobs': () => useTool('doc_list_blobs', { mount_point: folder }),
    'doc_open_document': () => executeDocEditTool('doc_open_document' as never, { mount_point: folder, path: 'ask.md' } as never, { userId: SINGLE_USER_ID, chatId, characterId } as never),
    'the text of a file for the AI import': async () => Promise.all((await findStoredFilesByLinkIds([askId, askPictureId], repos())).map((file) => extractFileContent(file).catch((error: Error) => error.message))),
    'the chips of a console': async () => [...await describeConsoleAttachments([askId, askPictureId])],
    'an export of the store': async () => text({ status: 0, bytes: Buffer.from((await new Response(createNdjsonStream({ type: 'document-stores', scope: 'selected', selectedIds: [folder] } as never)).text())
      .split('\n').filter((line) => !line.includes('__envelope__')).join('\n')) }),
    'the system report': () => collectScriptorium(SINGLE_USER_ID, 0),
  };

  beforeEach(async () => {
    askId = await entryFor('ask.md', Buffer.from(MARK), 'markdown');
    // The bytes of a picture in the index, so that the gallery lists it.
    await storeMountFile({
      mountPointId: folder, relativePath: 'Pictures/ask.webp', data: picture, originalMimeType: 'image/webp',
      transcodeImages: false, extractText: false, assetStorage: 'database', collisionStrategy: 'overwrite',
    });
    askPictureId = (await repos().docMountFileLinks.findByMountPointAndPath(folder, 'Pictures/ask.webp'))!.id;
    await say({ attachments: [askPictureId] });
    await setStore(folder, { enabled: false });
  });

  it.each([...Object.entries(DOORS), ...Object.entries(OTHERS).map(([name, ask]) => [name, { ask, says: /./ }] as const)])('%s', async (_name, { ask, says }) => {
    const answers: Record<string, string> = {};
    const looked: string[] = [];
    for (const [state, make] of Object.entries(ON_DISK)) {
      if (state === 'a file that cannot be read' && process.getuid?.() === 0) continue;
      for (const old of ['ask.md', 'real.md', 'twin.md', 'photos', 'Pictures']) await fs.rm(at(old), { recursive: true, force: true });
      await make();
      const { answer, looks } = await looksUnder(root, ask);
      answers[state] = JSON.stringify(answer);
      looked.push(...looks);
    }
    expect(answers.nothing).toMatch(says);
    expect(answers).toEqual(Object.fromEntries(Object.keys(answers).map((state) => [state, answers.nothing])));
    expect([...new Set(looked)]).toEqual([]);
    expect(await repos().docMountFileLinks.findById(askId)).not.toBeNull();
  });
});

describe('a file with several names on disk, one of them in a store that is out of sight', () => {
  let desk: string, deskRoot: string, elsewhere: string;
  const put = (relativePath: string, body: string | object) =>
    call(storeFileRoute.PUT, `mount-points/${desk}/files/${relativePath}`, { id: desk, path: relativePath.split('/') }, { ...post(typeof body === 'string' ? { content: body, force: true } : body), method: 'PUT' });

  beforeEach(async () => {
    deskRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'desk-')));
    elsewhere = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'no-store-')));
    desk = await makeStore(`Desk ${counter}`, { basePath: deskRoot, mountType: 'filesystem' });
    await setStore(folder, { enabled: false });
  });
  afterEach(async () => {
    await fs.chmod(at('Private'), 0o700).catch(() => undefined);
    for (const dir of [deskRoot, elsewhere]) await fs.rm(dir, { recursive: true, force: true });
    await repos().docMountPoints.delete(desk);
  });

  const saysOnlyTheStore = (said: string) => {
    expect(said).toContain(`Cellar ${counter}`);
    expect(said).toMatch(/[Uu]nfreeze/);
    for (const hidden of ['Private', 'secret', root]) expect(said).not.toContain(hidden);
  };

  it('a write in place is refused, in words that name the store and no path in it', async () => {
    await fs.writeFile(path.join(deskRoot, 'letter.md'), 'Dear Ottoline.');
    await fs.mkdir(at('Private'));
    await fs.link(path.join(deskRoot, 'letter.md'), at('Private/secret.md'));
    await scanMountPoint(await row(desk));
    const { answer, looks } = await looksUnder(root, () => put('letter.md', 'Changed.'));
    expect(answer.status).toBe(409);
    saysOnlyTheStore(answer.bytes.toString());
    expect(await fs.readFile(at('Private/secret.md'), 'utf-8')).toBe('Dear Ottoline.');
    // The exception: names are listed and compared, and nothing is opened.
    expect(looks.length).toBeGreaterThan(0);
    expect(looks.map((look) => look.split(' ')[0]).filter((name) => !/^(promises\.)?(readdir|opendir|lstat|stat|realpath)(Sync)?$/.test(name))).toEqual([]);
  });

  it('a write is refused in the same way when a folder of that store cannot be looked at', async () => {
    if (process.getuid?.() === 0) return; // root reads everything
    await fs.writeFile(path.join(deskRoot, 'letter.md'), 'Dear Ottoline.');
    await fs.link(path.join(deskRoot, 'letter.md'), path.join(elsewhere, 'copy.md'));
    await fs.mkdir(at('Private'), { mode: 0o000 });
    await scanMountPoint(await row(desk));
    const answer = await put('letter.md', 'Changed.');
    expect(answer.status).toBe(409);
    saysOnlyTheStore(answer.bytes.toString());
  });

  it('a file whose names are all in stores that may be read is written with no look at the other', async () => {
    await fs.writeFile(path.join(deskRoot, 'letter.md'), 'Dear Ottoline.');
    await fs.link(path.join(deskRoot, 'letter.md'), path.join(deskRoot, 'copy.md'));
    await scanMountPoint(await row(desk));
    expect((await withoutALookUnder(root, () => put('letter.md', 'Changed.'))).status).toBe(200);
    expect(await fs.readFile(path.join(deskRoot, 'copy.md'), 'utf-8')).toBe('Changed.');
  });

  it('the Markdown name of a closed file is not removed while its other name is there, and nothing there is opened', async () => {
    await fs.writeFile(path.join(deskRoot, 'letter.md'), CLOSED);
    await scanMountPoint(await row(desk));
    await fs.mkdir(at('Private'));
    await fs.link(path.join(deskRoot, 'letter.md'), at('Private/secret.txt'));
    const { answer, looks } = await looksUnder(root, () =>
      call(storeFileRoute.DELETE, `mount-points/${desk}/files/letter.md`, { id: desk, path: ['letter.md'] }, { method: 'DELETE' }));
    expect(answer.status).toBe(409);
    for (const hidden of ['Private', 'secret', root]) expect(answer.bytes.toString()).not.toContain(hidden);
    expect(await fs.readFile(path.join(deskRoot, 'letter.md'), 'utf-8')).toBe(CLOSED);
    expect(looks.filter((look) => /^(promises\.)?(open|readFile|createReadStream)/.test(look))).toEqual([]);
  });

  it('a read and a scan do not look for the names there, and answer one way wherever the other name is', async () => {
    const answers: string[] = [];
    for (const [counted, other] of [at('letter.md'), at('letter.txt.bak'), path.join(elsewhere, 'letter.md')].entries()) {
      const name = `letter-${counted}.txt`;
      await fs.writeFile(path.join(deskRoot, name), `${CLOSED} ${counted}`);
      await fs.link(path.join(deskRoot, name), other);
      const answer = await withoutALookUnder(root, async () => {
        await scanMountPoint(await row(desk));
        return [
          await call(storeFileRoute.GET, `mount-points/${desk}/files/${name}?raw=1`, { id: desk, path: [name] }).then(({ status }) => status),
          (await useTool('doc_read_file', { mount_point: desk, path: name })).success,
          (await searchDocumentText('seventh', { limit: 50 })).results.filter((hit) => hit.mountPointId === desk && hit.relativePath === name).length,
        ];
      });
      answers.push(JSON.stringify(answer));
    }
    expect(answers).toEqual([answers[0], answers[0], answers[0]]);
  });
});

describe('what runs by itself does not look into the folder', () => {
  beforeEach(async () => {
    // Everything that could lead a pass there: an unfinished scan and conversion, chunks with no vector, an upload with no text.
    await storeMountFile({
      mountPointId: folder, relativePath: 'held.webp', data: picture, originalMimeType: 'image/webp',
      transcodeImages: false, extractText: false, assetStorage: 'database', collisionStrategy: 'overwrite',
    });
    await setStore(folder, { enabled: false, scanStatus: 'scanning', conversionStatus: 'converting' });
  });

  it('a start of the server', async () => {
    const deskRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'desk-')));
    const desk = await makeStore(`Desk ${counter}`, { basePath: deskRoot, mountType: 'filesystem' });
    await fs.writeFile(path.join(deskRoot, 'letter.txt'), CLOSED);
    await fs.link(path.join(deskRoot, 'letter.txt'), at('letter.md'));
    await fs.writeFile(path.join(deskRoot, 'open.md'), 'Nothing to hide.');
    try {
      await withoutALookUnder(root, async () => {
        removeLeftStoreBuilds();
        await settleInterruptedStoreWork();
        await ensureBuiltInStores();
        await backfillCharacterVaults();
        await repos().docMountFileLinks.settleChunkCounts();
        await scanAllMountPoints({ only: 'database' });
        await backfillUploadBlobText();
        await scanAllMountPoints({ only: 'filesystem' });
        await repos().docMountFileLinks.sweepOrphanedStoreChildren();
        await backfillProjectStores();
        await backfillGroupStores();
        await settleLegacyFileReferences();
        await requeueUnembeddedChunks({ act: true });
        await startMountWatchers();
      });
      expect((await row(desk)).lastScannedAt).toBeTruthy();
      expect(await repos().docMountFileLinks.findByMountPointAndPath(desk, 'open.md')).not.toBeNull();
      expect(await row(folder)).toMatchObject({ enabled: false, scanStatus: 'idle' });
      expect((await row(folder)).lastScannedAt ?? null).toBeNull();
    } finally {
      stopMountWatchers();
      await repos().docMountPoints.delete(desk);
      await fs.rm(deskRoot, { recursive: true, force: true });
    }
  }, 120_000);

  it('a turn of a chat whose messages name and carry its files', async () => {
    await setStore(folder, { scanStatus: 'idle', conversionStatus: 'idle' });
    const project = await repos().projects.create({ name: `Harbour Survey ${counter}`, allowAnyCharacter: true } as never);
    await repos().projectDocMountLinks.link(project.id, folder);
    const heldId = (await repos().docMountFileLinks.findByMountPointAndPath(folder, 'held.webp'))!.id;
    const chat = (await repos().chats.findById(chatId))!;
    const participantId = chat.participants[0].id;
    await say({ content: `See #[marked.md](qtap://${folder}/marked.md) and #[no-entry.md](qtap://${folder}/no-entry.md).`, attachments: [pictureId, noteId, heldId] });
    const messages = await repos().chats.getMessages(chatId) as never as Parameters<typeof rehydrateUserAttachments>[0]['messages'];
    const connectionProfile = { id: randomUUID(), provider: 'OPENAI', modelName: 'none' } as never;
    const common = { connectionProfile, repos: repos(), userId: SINGLE_USER_ID, chatId };

    const told = await withoutALookUnder(root, async () => {
      const sources = collectDocReferenceSources({ messages: messages as never, respondingParticipantId: participantId, isMultiCharacter: false });
      expect(sources).toHaveLength(1);
      const references = await Promise.all([true, false].map((docReadOffered) =>
        buildTurnDocReferences({ sources, docReadOffered, operatorName: 'Operator', repos: repos(), chatId, projectId: project.id, participantId })));
      return [
        references,
        await attachDocReferences({ ...common, toAttach: references.flatMap(({ toAttach }) => toAttach) }),
        // As if a reference had been settled while the store could still be read.
        await attachDocReferences({ ...common, toAttach: [{ messageId: null, reference: { linkId: noteId, uri: `qtap://${folder}/marked.md` } as never }] }),
        await loadAndProcessFiles(repos(), chatId, SINGLE_USER_ID, connectionProfile, [pictureId, noteId, heldId]).then(({ fileAttachments, messageContentPrefix, attachmentsToSend }) =>
          ({ fileAttachments, messageContentPrefix, attachmentsToSend })),
        await rehydrateUserAttachments({ ...common, messages, characterParticipantId: participantId, isMultiCharacter: false, historyCutoff: null })
          .then(({ rehydratedContentByMessageId, rehydratedAttachmentsToKeep }) => [[...rehydratedContentByMessageId], rehydratedAttachmentsToKeep]),
        await loadProsperoProjectContext(project.id),
        await useTool('doc_read_file', { uri: `qtap://${folder}/marked.md` }),
      ];
    });
    const said = JSON.stringify(told);
    expect(said).not.toContain('seventh');
    expect(said).not.toContain(picture.toString('base64'));
    expect(JSON.stringify(told.slice(0, 5))).toBe(JSON.stringify([
      [{ section: '', toAttach: [] }, { section: '', toAttach: [] }],
      { newMessagePrefix: '', prefixByMessageId: {}, attachmentsToKeep: [] },
      { newMessagePrefix: '', prefixByMessageId: {}, attachmentsToKeep: [] },
      { fileAttachments: [], messageContentPrefix: '', attachmentsToSend: [] },
      [[], []],
    ]));
    expect(generateImageDescription).not.toHaveBeenCalled();
  }, 120_000);

  it('a first scan that finds its store frozen when it ends leaves it out of sight', async () => {
    await setStore(folder, { enabled: true, scanStatus: 'idle', conversionStatus: 'idle', lastScannedAt: null });
    const { docMountPoints } = repos();
    const end = docMountPoints.updateLastScanned.bind(docMountPoints);
    const spy = jest.spyOn(docMountPoints, 'updateLastScanned').mockImplementationOnce(async (...given) => {
      await setStore(folder, { enabled: false });
      return end(...given);
    });
    try {
      await scanMountPoint(await row(folder));
    } finally {
      spy.mockRestore();
    }
    const after = await row(folder);
    expect(after).toMatchObject({ enabled: false, scanStatus: 'idle' });
    expect(after.lastScannedAt ?? null).toBeNull();
    expect(storeOutOfSight(after)).toBe('never-opened');
    // A store that had been scanned before keeps being read.
    await setStore(folder, { enabled: false, lastScannedAt: '2026-01-01T00:00:00.000Z' });
    await docMountPoints.updateLastScanned(folder, null);
    expect(storeOutOfSight(await row(folder))).toBeNull();
  });
});

describe('a restore', () => {
  it.each(['replace', 'new-account'] as const)('(%s) puts a folder store that was frozen out of sight, and leaves a database store frozen and readable', async (mode) => {
    await setStore(folder, { enabled: false, lastScannedAt: '2026-01-01T00:00:00.000Z' });
    await setStore(shelf, { enabled: false });
    const { zipPath } = await createBackup(SINGLE_USER_ID);
    try {
      if (mode === 'replace') await withJobsHeld(() => deleteUserData());
      const before = new Set((await repos().docMountPoints.findAll()).map((store) => store.id));
      const summary = await restore(zipPath, { mode });
      const arrived = (await repos().docMountPoints.findAll()).filter((store) => !before.has(store.id));
      const cellar = arrived.find((store) => store.name.startsWith(`Cellar ${counter}`))!;
      expect(cellar).toMatchObject({ enabled: false, basePath: root });
      expect(cellar.lastScannedAt ?? null).toBeNull();
      expect(arrived.find((store) => store.name.startsWith(`Shelf ${counter}`))).toMatchObject({ enabled: false });
      const readable = (await repos().docMountPoints.findReadable()).map((store) => store.name);
      expect(readable.filter((name) => name.startsWith(`Shelf ${counter}`))).not.toHaveLength(0);
      const said = summary.warnings.filter((warning) => warning.includes(`"${cellar.name}"`) && /can be read yet/.test(warning));
      expect(said).toHaveLength(1);

      const at = { id: cellar.id, path: ['marked.md'] };
      const seen = async () => JSON.stringify([
        (await listAllReadableStores(repos())).filter((store) => store.mountPointId === cellar.id),
        (await searchDocumentFiles('marked', { limit: 50 })).results.filter((hit) => hit.mountPointId === cellar.id),
        (await searchDocumentText('seventh', { limit: 50 })).results.filter((hit) => hit.mountPointId === cellar.id),
        (await albumsOf()).filter((id) => id === cellar.id),
        [(await call(storeFileRoute.GET, `mount-points/${cellar.id}/files/marked.md?raw=1`, at)).status].filter((status) => status === 200),
      ]);
      const albumsOf = async () => {
        const body = JSON.parse((await call(photosRoute.GET, 'photos?action=albums')).bytes.toString());
        return ((body.albums ?? body.data.albums) as Array<{ mountPointId: string }>).map((album) => album.mountPointId);
      };
      expect(await seen()).toBe('[[],[],[],[],[]]');

      // Unfrozen and scanned, it is a store like any other, frozen again or not.
      await call(storeRoute.PATCH, `mount-points/${cellar.id}`, { id: cellar.id }, { ...post({ enabled: true }), method: 'PATCH' });
      await until(async () => !!(await row(cellar.id)).lastScannedAt, 'the scan');
      await setStore(cellar.id, { enabled: false });
      const now = JSON.parse(await seen()) as unknown[][];
      expect(now.map((list) => list.length > 0)).toEqual([true, true, true, true, true]);
    } finally {
      await fs.rm(zipPath, { force: true });
    }
  }, 240_000);

  it('a built-in store that is in a folder waits for a person like the others', async () => {
    const id = (await getBuiltInStoreIdOrThrow('lanternBackgroundsMountPointId'))!;
    await setStore(id, { mountType: 'filesystem', basePath: root, enabled: false, lastScannedAt: '2026-01-01T00:00:00.000Z' });
    const { zipPath } = await createBackup(SINGLE_USER_ID);
    try {
      await withJobsHeld(() => deleteUserData());
      await restore(zipPath, { mode: 'replace' });
      expect(storeOutOfSight(await row(id))).toBe('never-opened');
    } finally {
      await fs.rm(zipPath, { force: true });
      await setStore(id, { mountType: 'database', basePath: '', enabled: true });
    }
  }, 240_000);
});
