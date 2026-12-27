/**
 * An open document whose path ends in a symbolic link, or runs through one in a
 * project's legacy directory, follows its file when that is moved, and is closed
 * when it is deleted (#1151): it is never left open on a path that cannot be
 * read. A real instance, real folders and the real doors.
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

// Started and not waited for by a save, and it would outlive the suite.
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));

import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { getServerSession } from '@/lib/auth/session';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { STANDALONE_CHAT_ID } from '@/lib/chat-documents/constants';
import {
  newSweepLookups, openDocumentsBeforeMove, readDocument, sweepChatDocumentsAfterDelete,
  sweepChatDocumentsAfterFolderMove, sweepChatDocumentsAfterMove,
} from '@/lib/documents/core';
import { resolveOperatorDocPathInStore } from '@/lib/documents/operator-doc-actions';
import { moveFile } from '@/lib/mount-index/file-ops';
import { deleteFolder, moveFolder } from '@/lib/mount-index/folder-ops';
import { convertStoreToDatabase } from '@/lib/mount-index/store-admin';
import { deleteStoreFileAtPath } from '@/lib/files/delete-stored-file';
import { scanMountPoint } from '@/lib/mount-index/scanner';
import { syncMountPoint } from '@/lib/mount-index/sync';
import { projectArrayIntoVaultFolder } from '@/lib/mount-index/vault-projection';
import { writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { resolveScenarioLocation } from '@/lib/scenarios/location';
import { createCharacterSubprompt, deleteCharacterSubprompt } from '@/lib/subprompts/subprompts';
import { deleteHistoryDocument } from '@/lib/history/store';
import { discardLetter } from '@/lib/post-office/mailbox';
import { LANTERN_AESTHETICS_FILENAME, writeAestheticForMount } from '@/lib/image-gen/aesthetic';
import { writeWardrobeInstructionsFile } from '@/lib/wardrobe/wardrobe-instructions';
import { WARDROBE_INSTRUCTIONS_PATH } from '@/lib/mount-index/character-vault';
import { requireMainDb } from '@/lib/database/repositories/main-db';
import { deleteClosingDocuments } from '@/lib/documents/core';
import { startupState } from '@/lib/startup/startup-state';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';
import { closeDocumentsOfDeletedFile, closingOpenDocuments } from '@/lib/services/librarian-notifications/deleted-open-documents';
import { POST as DOCUMENTS_POST } from '@/server/routes/v1/documents/route';
import { handleDeleteDocument, handleRenameDocument, handleWriteDocument } from '@/server/routes/v1/chats/[id]/actions/documents';

let instance: RealInstance;
let root: string;
let shelf: string;
let shelfDir: string;
let counter = 0;

const repos = () => getRepositories();
const inShelf = (relativePath: string) => path.join(shelfDir, relativePath);

async function makeStore(name: string, basePath: string): Promise<string> {
  return (await repos().docMountPoints.create({
    name, basePath, mountType: basePath ? 'filesystem' : 'database', storeType: 'documents', includePatterns: [], excludePatterns: [],
    enabled: true, lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never)).id;
}

const makeChat = async (projectId: string | null = null): Promise<string> => (await repos().chats.create({
  title: 'The harbor office', participants: [], tags: [], contextSummary: null, projectId, documentMode: 'split',
} as never)).id;

const openIn = async (chatId: string, filePath: string, scope = 'document_store', mountPoint: string | null = shelf) =>
  (await repos().chatDocuments.openDocument(chatId, { filePath, scope, mountPoint, displayTitle: path.basename(filePath) })).id;
const openAs = async (filePath: string) => openIn(randomUUID(), filePath);
const row = (id: string) => repos().chatDocuments.findById(id);
const openAt = async (id: string) => (await row(id))?.filePath;
const readsAs = async (id: string) =>
  (await readDocument(await resolveOperatorDocPathInStore(shelf, (await openAt(id))!))).content;
const notices = async (chatId: string) => (await repos().chats.getMessages(chatId))
  .flatMap((m) => ('systemKind' in m && m.systemKind ? [m.systemKind] : []));

const tool = async (name: string, input: Record<string, unknown>, context: Record<string, unknown> = {}) => {
  expect(await executeDocEditTool(name, input as never, { userId: SINGLE_USER_ID, operatorOverride: true, ...context } as never))
    .toMatchObject({ success: true });
};
const moveWithTool = (from: string, to: string) =>
  tool('doc_move_file', { scope: 'document_store', mount_point: shelf, path: from, new_path: to });
const moveInBrowser = async (from: string, to: string, destMountPointId = shelf) => {
  await moveFile({ sourceMountPointId: shelf, sourcePath: from, destMountPointId, destPath: to });
};
const moveFolderInStore = (fromPath: string, toPath: string) => moveFolder({ mountPointId: shelf, fromPath, toPath });
const routeContext = () => ({ repos: repos(), user: { id: SINGLE_USER_ID } }) as never;
const post = (body: unknown) => new Request('http://localhost/', { method: 'POST', body: JSON.stringify(body) });

beforeAll(async () => {
  instance = await startRealInstance('open-documents-behind-links');
  // What the one route called through its handler asks for.
  Object.assign(startupState, { areMigrationsComplete: () => true });
  if (!(await repos().users.findById(SINGLE_USER_ID))) {
    await repos().users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
}, 240_000);

afterAll(async () => {
  await instance?.stop();
});

const canLinkSymbolically = process.platform !== 'win32';
(canLinkSymbolically ? describe : describe.skip)('a document open behind a symbolic link', () => {
  beforeEach(async () => {
    counter += 1;
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'open-behind-links-')));
    shelfDir = path.join(root, 'shelf');
    await fs.mkdir(inShelf('kept/maps'), { recursive: true });
    await fs.mkdir(inShelf('drafts'));
    await fs.writeFile(inShelf('kept/quay.md'), 'quay');
    await fs.writeFile(inShelf('kept/maps/pier.md'), 'pier');
    await fs.symlink('kept/quay.md', inShelf('alias.md'));
    shelf = await makeStore(`Shelf ${counter}`, shelfDir);
    await scanMountPoint((await repos().docMountPoints.findById(shelf))!);
  });

  afterEach(async () => {
    // A move's refresh of the index runs after it answers.
    await new Promise((resolve) => setTimeout(resolve, 250));
    await repos().docMountPoints.update(shelf, { enabled: false });
    await fs.rm(root, { recursive: true, force: true });
  });

  describe('to a file', () => {
    it.each([['doc_move_file', moveWithTool], ['the store browser', moveInBrowser]])(
      'follows the file when %s moves it', async (_door, move) => {
        await fs.symlink('alias.md', inShelf('twice.md'));
        const ids = [await openAs('alias.md'), await openAs('twice.md'), await openAs('kept/quay.md')];
        const link = await openAs('kept/maps/pier.md');
        await move('kept/quay.md', 'moved/quay.md');
        for (const id of ids) {
          expect(await row(id)).toMatchObject({ filePath: 'moved/quay.md', displayTitle: 'quay.md', isActive: true });
          expect(await readsAs(id)).toBe('quay');
        }
        expect(await openAt(link)).toBe('kept/maps/pier.md');
      });

    it('follows the file to another store', async () => {
      const annexDir = path.join(root, 'annex');
      await fs.mkdir(annexDir);
      const annex = await makeStore(`Annex ${counter}`, annexDir);
      const id = await openAs('alias.md');
      await moveInBrowser('kept/quay.md', 'quay.md', annex);
      expect(await row(id)).toMatchObject({ filePath: 'quay.md', mountPoint: annex });
      await repos().docMountPoints.update(annex, { enabled: false });
    });

    it('follows the file when the folder that holds it moves', async () => {
      const id = await openAs('alias.md');
      const elsewhere = await openAs('drafts/none.md');
      await moveFolderInStore('kept', 'store/kept');
      expect(await openAt(id)).toBe('store/kept/quay.md');
      expect(await readsAs(id)).toBe('quay');
      expect(await openAt(elsewhere)).toBe('drafts/none.md');
    });

    it('stays with a link that is in the moved folder and still leads to the file, and leaves one outside it that does not', async () => {
      await fs.symlink('../kept/quay.md', inShelf('drafts/kept.md'));
      await fs.symlink(inShelf('kept/quay.md'), inShelf('kept/maps/absolute.md'));
      const whole = await openAs('drafts/kept.md');
      const inside = await openAs('kept/maps/absolute.md');
      await moveFolderInStore('drafts', 'atlas');
      expect(await openAt(whole)).toBe('atlas/kept.md');
      await moveFolderInStore('kept', 'moved');
      expect(await openAt(inside)).toBe('moved/maps/absolute.md');
      expect(await readsAs(inside)).toBe('quay');
      expect(await openAt(whole)).toBe('moved/quay.md');
    });

    it('takes the new name of a link that moves, and the file\'s own path when that breaks a link to it', async () => {
      await fs.symlink('alias.md', inShelf('twice.md'));
      const byLink = await openAs('alias.md');
      const byTwo = await openAs('twice.md');
      const own = await openAs('kept/quay.md');
      await moveInBrowser('alias.md', 'drafts/other.md');
      expect(await openAt(byLink)).toBe('drafts/other.md');
      expect(await openAt(byTwo)).toBe('kept/quay.md');
      expect(await openAt(own)).toBe('kept/quay.md');
      for (const id of [byLink, byTwo, own]) expect(await readsAs(id)).toBe('quay');
    });

    it('gets the file\'s own path when the link moved and leads there no more', async () => {
      await fs.symlink('quay.md', inShelf('kept/near.md'));
      const id = await openAs('kept/near.md');
      const params = { scope: 'document_store', mountPoint: shelf, mountPointId: shelf };
      const before = await openDocumentsBeforeMove({ ...params, filePath: 'kept/near.md' });
      // As a link that could not be rewritten for its new folder.
      await fs.rename(inShelf('kept/near.md'), inShelf('drafts/near.md'));
      await sweepChatDocumentsAfterMove({ ...params, oldFilePath: 'kept/near.md', newFilePath: 'drafts/near.md', before });
      expect(await row(id)).toMatchObject({ filePath: 'kept/quay.md', displayTitle: 'quay.md' });
    });

    it('follows a rename in Document Mode in another chat', async () => {
      const chatId = await makeChat();
      const here = await openIn(chatId, 'kept/quay.md');
      const there = await openAs('alias.md');
      expect((await handleRenameDocument(post({ chatDocumentId: here, newTitle: 'harbor' }), chatId, routeContext())).status).toBe(200);
      for (const id of [here, there]) expect(await openAt(id)).toBe('kept/harbor.md');
    });

    it.each(['the file\'s tab', 'the link\'s tab opened last'])('leaves the renamed tab when the same chat has the file open by a link too (%s)', async (order) => {
      const chatId = await makeChat();
      const byLink = order.startsWith('the link') ? null : await openIn(chatId, 'alias.md');
      const own = await openIn(chatId, 'kept/quay.md');
      const alias = byLink ?? await openIn(chatId, 'alias.md');
      expect((await handleRenameDocument(post({ chatDocumentId: own, newTitle: 'harbor' }), chatId, routeContext())).status).toBe(200);
      expect(await row(own)).toMatchObject({ filePath: 'kept/harbor.md', isActive: true });
      expect(await row(alias)).toBeNull();
    });

    it('keeps one open tab of a chat that has the file open twice, and an open one before a closed one', async () => {
      const [both, closed] = [await makeChat(), await makeChat()];
      const alias = await openIn(both, 'alias.md');
      const own = await openIn(both, 'kept/quay.md');
      const closedAlias = await openIn(closed, 'alias.md');
      const open = await openIn(closed, 'kept/quay.md');
      await repos().chatDocuments.closeDocumentById(closed, closedAlias);
      await moveInBrowser('kept/quay.md', 'moved/quay.md');
      for (const id of [own, open]) expect(await row(id)).toMatchObject({ filePath: 'moved/quay.md', isActive: true });
      for (const id of [alias, closedAlias]) expect(await row(id)).toBeNull();
    });

    it('stays where a move of its folder to another store put it, when the store it left has the same path', async () => {
      await fs.symlink('../kept/quay.md', inShelf('drafts/quay.md'));
      await fs.writeFile(inShelf('kept/zebra.md'), 'zebra');
      await scanMountPoint((await repos().docMountPoints.findById(shelf))!);
      const archive = await makeStore(`Archive ${counter}`, '');
      const id = await openAs('drafts/quay.md');
      await moveFolder({ mountPointId: shelf, fromPath: 'kept', destMountPointId: archive, toPath: 'drafts' });
      expect(await row(id)).toMatchObject({ filePath: 'drafts/quay.md', mountPoint: archive });
    });

    it('is looked up with one listing of each folder, however many documents and files there are', async () => {
      const spy = jest.spyOn(fs, 'readdir');
      const params = { scope: 'document_store', mountPoint: shelf, mountPointId: shelf };
      try {
        for (let i = 0; i < 40; i++) await openAs(`kept/maps/chart-${i}.md`);
        const alias = await openAs('alias.md');
        spy.mockClear();
        const shared = newSweepLookups();
        for (const filePath of ['kept/quay.md', 'kept/maps/pier.md']) {
          const { throughLinks } = await openDocumentsBeforeMove({ ...params, filePath }, { shared });
          expect(throughLinks.map((open) => open.id)).toEqual([alias]);
        }
        const listed = spy.mock.calls.map(([folder]) => String(folder));
        expect(listed.sort()).toEqual([shelfDir, inShelf('kept'), inShelf('kept/maps')].sort());
      } finally {
        spy.mockRestore();
      }
    });

    it('is read from the database once for a folder of files, and again when anything has been written', async () => {
      const names = Array.from({ length: 12 }, (_, i) => `kept/maps/chart-${i}.md`);
      for (const name of names) await fs.writeFile(inShelf(name), name);
      await scanMountPoint((await repos().docMountPoints.findById(shelf))!);
      for (let i = 0; i < 5; i++) await openAs(`drafts/other-${i}.md`);
      const { chatDocuments } = repos();
      const reads: Array<ReturnType<typeof chatDocuments.findPlaces>> = [];
      const real = chatDocuments.findPlaces.bind(chatDocuments);
      const spy = jest.spyOn(chatDocuments, 'findPlaces').mockImplementation(() => { reads.push(real()); return reads.at(-1)!; });
      try {
        await deleteFolder({ mountPointId: shelf, relativePath: 'kept/maps', recursive: true, watchRemoval: closingOpenDocuments() });
      } finally {
        spy.mockRestore();
      }
      expect(reads.length).toBeGreaterThan(names.length);
      expect(new Set(await Promise.all(reads)).size).toBe(1);

      // Whoever writes, a repository or a statement of its own.
      const id = await openAs('drafts/late.md');
      const pathOf = async () => (await real()).find((place) => place.id === id)?.filePath;
      expect(await pathOf()).toBe('drafts/late.md');
      const db = requireMainDb('test');
      const rename = db.prepare('UPDATE chat_documents SET filePath = ? WHERE id = ?');
      rename.run('drafts/later.md', id);
      expect(await pathOf()).toBe('drafts/later.md');
      // Nor is what a transaction wrote and took back kept.
      db.exec('BEGIN');
      rename.run('drafts/never.md', id);
      expect(await pathOf()).toBe('drafts/never.md');
      db.exec('ROLLBACK');
      expect(await pathOf()).toBe('drafts/later.md');
    });

    it('is found when it was opened while the move was under way, by any link', async () => {
      await fs.symlink('kept', inShelf('folder'));
      const params = { scope: 'document_store', mountPoint: shelf, mountPointId: shelf };
      const before = await openDocumentsBeforeMove({ ...params, filePath: 'kept/quay.md' });
      const late = [await openAs('alias.md'), await openAs('folder/quay.md'), await openAs('kept/quay.md')];
      await fs.rename(inShelf('kept/quay.md'), inShelf('drafts/quay.md'));
      await sweepChatDocumentsAfterMove({ ...params, oldFilePath: 'kept/quay.md', newFilePath: 'drafts/quay.md', before });
      for (const id of late) expect(await openAt(id)).toBe('drafts/quay.md');
    });

    it('is left alone when it leads nowhere, or out of the store', async () => {
      await fs.writeFile(path.join(root, 'outside.md'), 'outside');
      await fs.symlink('../outside.md', inShelf('out.md'));
      await fs.symlink('gone.md', inShelf('broken.md'));
      const ids = [await openAs('out.md'), await openAs('broken.md')];
      await moveInBrowser('kept/quay.md', 'moved/quay.md');
      await moveFolderInStore('kept', 'store');
      expect([await openAt(ids[0]), await openAt(ids[1])]).toEqual(['out.md', 'broken.md']);
    });

    it('gets the file\'s own path when the store goes into the database', async () => {
      await fs.symlink('kept', inShelf('folder'));
      const ids = [await openAs('alias.md'), await openAs('folder/maps/pier.md'), await openAs('kept/quay.md')];
      await convertStoreToDatabase(shelf);
      expect(await Promise.all(ids.map(openAt))).toEqual(['kept/quay.md', 'kept/maps/pier.md', 'kept/quay.md']);
      expect(await Promise.all(ids.map(readsAs))).toEqual(['quay', 'pier', 'quay']);
    });

    it('is under photos/ with the rest of the album when photos was a link and the store goes into the database (#1158)', async () => {
      await fs.symlink('kept', inShelf('photos'));
      const ids = [await openAs('photos/maps/pier.md'), await openAs('kept/quay.md'), await openAs('alias.md')];
      await convertStoreToDatabase(shelf);
      expect(await Promise.all(ids.map(openAt))).toEqual(['photos/maps/pier.md', 'photos/quay.md', 'photos/quay.md']);
      expect(await Promise.all(ids.map(readsAs))).toEqual(['pier', 'quay', 'quay']);
      const paths = (await repos().docMountFileLinks.findByMountPointId(shelf)).map((link) => link.relativePath).sort();
      expect(paths).toEqual(['photos/maps/pier.md', 'photos/quay.md']);
      expect((await repos().docMountPoints.findById(shelf))?.conversionStatus).toBe('idle');
    });

    it('leaves an item folder of an owned store where it is when photos was a link to it (#1164)', async () => {
      await fs.mkdir(inShelf('Atlas'));
      await fs.writeFile(inShelf('Atlas/Old Town.md'), 'old town');
      await fs.symlink('Atlas', inShelf('photos'));
      await scanMountPoint((await repos().docMountPoints.findById(shelf))!);
      const project = await repos().projects.create({ name: `Harbor survey ${randomUUID()}`, description: '' } as never);
      // The write lands; reading the project back through a store with no `properties.json` is what it refuses.
      await repos().projects.update(project.id, { officialMountPointId: shelf } as never).catch(() => undefined);
      expect((await repos().projects.findByStorePointerRaw(shelf))?.id).toBe(project.id);
      const id = await openAs('Atlas/Old Town.md');
      await convertStoreToDatabase(shelf);
      const paths = (await repos().docMountFileLinks.findByMountPointId(shelf)).map((link) => link.relativePath).sort();
      expect(paths).toEqual(['Atlas/Old Town.md', 'kept/maps/pier.md', 'kept/quay.md']);
      expect(await openAt(id)).toBe('Atlas/Old Town.md');
      expect((await repos().docMountPoints.findById(shelf))?.conversionStatus).toBe('idle');
    });

    it('leaves an owned store\'s Tools folder where it is when photos was a link to it', async () => {
      await fs.mkdir(inShelf('Tools'));
      await fs.writeFile(inShelf('Tools/notes.md'), 'tools');
      await fs.symlink('Tools', inShelf('photos'));
      await scanMountPoint((await repos().docMountPoints.findById(shelf))!);
      const project = await repos().projects.create({ name: `Harbor tools ${randomUUID()}`, description: '' } as never);
      await repos().projects.update(project.id, { officialMountPointId: shelf } as never).catch(() => undefined);
      await convertStoreToDatabase(shelf);
      const paths = (await repos().docMountFileLinks.findByMountPointId(shelf)).map((link) => link.relativePath).sort();
      expect(paths).toEqual(['Tools/notes.md', 'kept/maps/pier.md', 'kept/quay.md']);
    });

    it('leaves the folder where it is when whose the store is could not be read', async () => {
      await fs.mkdir(inShelf('Atlas'));
      await fs.writeFile(inShelf('Atlas/Old Town.md'), 'old town');
      await fs.symlink('Atlas', inShelf('photos'));
      await scanMountPoint((await repos().docMountPoints.findById(shelf))!);
      const read = jest.spyOn(repos().projects, 'findByStorePointerRawOrThrow').mockRejectedValue(new Error('the database is busy'));
      try {
        await convertStoreToDatabase(shelf);
        expect(read).toHaveBeenCalled();
      } finally {
        read.mockRestore();
      }
      const paths = (await repos().docMountFileLinks.findByMountPointId(shelf)).map((link) => link.relativePath).sort();
      expect(paths).toEqual(['Atlas/Old Town.md', 'kept/maps/pier.md', 'kept/quay.md']);
      expect((await repos().docMountPoints.findById(shelf))?.conversionStatus).toBe('idle');
    });

    it('re-files a folder named like an item folder in a store that belongs to no one', async () => {
      await fs.mkdir(inShelf('Atlas'));
      await fs.writeFile(inShelf('Atlas/Old Town.md'), 'old town');
      await fs.symlink('Atlas', inShelf('photos'));
      await scanMountPoint((await repos().docMountPoints.findById(shelf))!);
      await convertStoreToDatabase(shelf);
      const paths = (await repos().docMountFileLinks.findByMountPointId(shelf)).map((link) => link.relativePath).sort();
      expect(paths).toEqual(['kept/maps/pier.md', 'kept/quay.md', 'photos/Old Town.md']);
    });

    it('moves no folder when photos led out of the store', async () => {
      // `photos` leads out of the store, so the store has no linked album.
      await fs.mkdir(path.join(root, 'elsewhere'));
      await fs.symlink('../elsewhere', inShelf('photos'));
      await convertStoreToDatabase(shelf);
      const paths = (await repos().docMountFileLinks.findByMountPointId(shelf)).map((link) => link.relativePath).sort();
      expect(paths).toEqual(['kept/maps/pier.md', 'kept/quay.md']);
    });
  });

  it('does not take a document open on a file for the upload whose folder became a link to it', async () => {
    const { storeMountFile } = await import('@/lib/mount-index/store-file');
    await storeMountFile({
      mountPointId: shelf, relativePath: 'ledger/quay.md', data: Buffer.from('ledger'), mimeType: 'text/markdown',
      assetStorage: 'database', collision: 'reject',
    } as never);
    await fs.rm(inShelf('ledger'), { recursive: true, force: true });
    await fs.symlink('kept', inShelf('ledger'));
    const file = await openAs('kept/quay.md');
    const params = { scope: 'document_store', mountPoint: shelf, mountPointId: shelf };
    const before = await openDocumentsBeforeMove({ ...params, filePath: 'ledger/quay.md' });
    expect(before.ownPath).toBe('ledger/quay.md');
    await sweepChatDocumentsAfterMove({ ...params, oldFilePath: 'ledger/quay.md', newFilePath: 'drafts/ledger.md', before });
    expect(await openAt(file)).toBe('kept/quay.md');
  });

  describe('on a file that is deleted', () => {
    it('is closed in every chat, by whichever path, and the other chats are told', async () => {
      await fs.symlink('kept', inShelf('folder'));
      const [here, there, untouched] = [await makeChat(), await makeChat(), await makeChat()];
      const own = await openIn(here, 'kept/quay.md');
      const rows = [own, await openIn(there, 'alias.md'), await openIn(there, 'folder/quay.md'), await openIn(STANDALONE_CHAT_ID, 'alias.md')];
      const other = await openIn(untouched, 'kept/maps/pier.md');

      expect((await handleDeleteDocument(post({ chatDocumentId: own }), here, routeContext())).status).toBe(200);

      for (const id of rows) expect((await row(id))?.isActive).toBe(false);
      expect((await row(other))?.isActive).toBe(true);
      expect(await notices(here)).toEqual(['deleted-by-user']);
      expect(await notices(there)).toEqual(['deleted-by-user']);
      expect(await notices(untouched)).toEqual([]);
      expect(await repos().chats.findById(there)).toMatchObject({ documentMode: 'normal' });
      expect(await repos().chats.findById(untouched)).toMatchObject({ documentMode: 'split' });
    });

    const deleteWithTool = (chatId: string) =>
      tool('doc_delete_file', { scope: 'document_store', mount_point: shelf, path: 'kept/quay.md' }, { chatId });
    const inLibrary = async () => {
      expect(await deleteStoreFileAtPath(shelf, 'kept/quay.md', { watchRemoval: closingOpenDocuments() })).toMatchObject({ status: 'deleted' });
    };
    it.each([
      ['doc_delete_file', deleteWithTool, ['deleted-by-user']],
      ['the Library', inLibrary, ['deleted-by-user']],
      ['the Library, before a scan has met it', async () => {
        const link = (await repos().docMountFileLinks.findByMountPointAndPath(shelf, 'kept/quay.md'))!;
        await repos().docMountFileLinks.deleteWithGC(link.id);
        expect(await deleteStoreFileAtPath(shelf, 'kept/quay.md', { watchRemoval: closingOpenDocuments() })).toMatchObject({ status: 'deleted-unindexed' });
      }, ['deleted-by-user']],
      ['a delete of its folder', async () => {
        await deleteFolder({ mountPointId: shelf, relativePath: 'kept', recursive: true, watchRemoval: closingOpenDocuments() });
      }, ['deleted-by-user']],
    ])('is closed in every chat by %s', async (_door, remove, told) => {
      const [here, there] = [await makeChat(), await makeChat()];
      const ids = [await openIn(here, 'alias.md'), await openIn(there, 'kept/quay.md')];
      await remove(here);
      for (const id of ids) expect((await row(id))?.isActive).toBe(false);
      for (const chatId of [here, there]) {
        expect(await notices(chatId)).toEqual(told);
        expect(await repos().chats.findById(chatId)).toMatchObject({ documentMode: 'normal' });
      }
    });

    it('is closed by doc_delete_blob', async () => {
      const { storeMountFile } = await import('@/lib/mount-index/store-file');
      await storeMountFile({ mountPointId: shelf, relativePath: 'seal.bin', data: Buffer.from([0, 1, 2]), assetStorage: 'database' } as never);
      const [here, there] = [await makeChat(), await makeChat()];
      const ids = [await openIn(here, 'seal.bin'), await openIn(there, 'seal.bin')];
      await tool('doc_delete_blob', { mount_point: shelf, path: 'seal.bin' }, { chatId: here });
      for (const id of ids) expect((await row(id))?.isActive).toBe(false);
      expect(await notices(there)).toEqual(['deleted-by-user']);
    });

    it('stays open when the store refuses the delete', async () => {
      const there = await makeChat();
      const id = await openIn(there, 'kept/quay.md');
      await repos().docMountPoints.update(shelf, { enabled: false });
      await expect(deleteStoreFileAtPath(shelf, 'kept/quay.md', { watchRemoval: closingOpenDocuments() })).rejects.toThrow();
      await repos().docMountPoints.update(shelf, { enabled: true });
      expect((await row(id))?.isActive).toBe(true);
      expect(await notices(there)).toEqual([]);
    });

    it('stays open by its own path when a linked folder it was open through is deleted', async () => {
      await fs.symlink('kept', inShelf('folder'));
      const id = await openAs('folder/maps/pier.md');
      await deleteFolder({ mountPointId: shelf, relativePath: 'folder', recursive: true });
      expect(await row(id)).toMatchObject({ filePath: 'kept/maps/pier.md', isActive: true });
      expect(await readsAs(id)).toBe('pier');
    });

    it('is closed in a chat when it is deleted in a tab with no chat', async () => {
      const there = await makeChat();
      const id = await openIn(there, 'alias.md');
      jest.mocked(getServerSession).mockResolvedValue({ user: { id: SINGLE_USER_ID } } as never);
      const response = await DOCUMENTS_POST(new Request('http://localhost/api/v1/documents?action=delete-document', {
        method: 'POST', body: JSON.stringify({ scope: 'document_store', mountPoint: shelf, filePath: 'kept/quay.md' }),
      }));
      expect(response.status).toBe(200);
      expect((await row(id))?.isActive).toBe(false);
      expect(await notices(there)).toEqual(['deleted-by-user']);
    });

    it('is open by the file\'s own path when only the link was deleted', async () => {
      const [here, there] = [await makeChat(), await makeChat()];
      const own = await openIn(here, 'alias.md');
      const other = await openIn(there, 'alias.md');
      expect((await handleDeleteDocument(post({ chatDocumentId: own }), here, routeContext())).status).toBe(200);
      expect((await row(own))?.isActive).toBe(false);
      expect(await row(other)).toMatchObject({ filePath: 'kept/quay.md', isActive: true });
      expect(await readsAs(other)).toBe('quay');
      expect(await notices(there)).toEqual([]);
    });

    it('keeps the tab of the file when the same chat deletes the link to it', async () => {
      const chatId = await makeChat();
      const alias = await openIn(chatId, 'alias.md');
      const own = await openIn(chatId, 'kept/quay.md');
      expect((await handleDeleteDocument(post({ chatDocumentId: alias }), chatId, routeContext())).status).toBe(200);
      expect(await row(own)).toMatchObject({ filePath: 'kept/quay.md', isActive: true });
      expect((await repos().chatDocuments.findOpenForChat(chatId)).map((open) => open.id)).toEqual([own]);
      expect(await repos().chats.findById(chatId)).toMatchObject({ documentMode: 'split' });
    });

    it.each([
      ['a link in Disguises', () => fs.symlink('../kept/quay.md', inShelf('Disguises/True Face.md')), 'Disguises/True Face.md'],
      ['a folder in Disguises that is a link', () => fs.symlink('../kept', inShelf('Disguises/faces')), 'Disguises/faces/quay.md'],
      ['a path that leads through Disguises', async () => {
        await fs.symlink('../kept/quay.md', inShelf('Disguises/True Face.md'));
        await fs.symlink('Disguises', inShelf('masks'));
      }, 'masks/True Face.md'],
    ])('says nothing to characters of %s that led to it', async (_what, link, openPath) => {
      await fs.mkdir(inShelf('Disguises'));
      await link();
      const [there, both] = [await makeChat(), await makeChat()];
      const ids = [await openIn(there, openPath), await openIn(both, 'alias.md'), await openIn(both, openPath)];
      const here = await makeChat();
      const own = await openIn(here, 'kept/quay.md');
      expect((await handleDeleteDocument(post({ chatDocumentId: own }), here, routeContext())).status).toBe(200);
      for (const id of ids) expect((await row(id))?.isActive).toBe(false);
      expect(await notices(there)).toEqual([]);
      expect(await notices(both)).toEqual(['deleted-by-user']);
      expect(JSON.stringify(await repos().chats.getMessages(both))).not.toMatch(/True Face|Disguises/);
    });

    it('leaves a document of a database store whose name differs in an accented letter\'s case', async () => {
      const archive = await makeStore(`Archive ${counter}`, '');
      const upper = await openIn(randomUUID(), 'CAFÉ.md', 'document_store', archive);
      const ascii = await openIn(randomUUID(), 'CAFé.md', 'document_store', archive);
      const params = { scope: 'document_store', mountPoint: archive, mountPointId: archive };
      const before = await openDocumentsBeforeMove({ ...params, filePath: 'Café.md' });
      await sweepChatDocumentsAfterMove({ ...params, oldFilePath: 'Café.md', newFilePath: 'Bistro.md', before });
      expect([await openAt(upper), await openAt(ascii)]).toEqual(['CAFÉ.md', 'Bistro.md']);
      const inFolder = await openIn(randomUUID(), 'ÉLAN/quay.md', 'document_store', archive);
      await sweepChatDocumentsAfterFolderMove({ ...params, oldFolderPath: 'élan', newFolderPath: 'inn' });
      expect(await openAt(inFolder)).toBe('ÉLAN/quay.md');
      expect((await sweepChatDocumentsAfterDelete({ ...params, deletedPath: 'café.md', before })).map((d) => d.id)).toEqual([]);
      expect((await row(upper))?.isActive).toBe(true);
    });

    it('leaves a document whose name differs in letter case where the disk keeps the two apart', async () => {
      await fs.writeFile(inShelf('kept/Quay.md'), 'other');
      if ((await fs.readdir(inShelf('kept'))).filter((name) => /quay/i.test(name)).length < 2) return; // one file on this disk
      await fs.symlink('kept/Quay.md', inShelf('other.md'));
      const ids = [await openAs('kept/Quay.md'), await openAs('other.md')];
      await fs.mkdir(inShelf('Kept'));
      await fs.writeFile(inShelf('Kept/quay.md'), 'third');
      ids.push(await openAs('Kept/quay.md'));
      await moveInBrowser('kept/quay.md', 'drafts/quay.md');
      await moveInBrowser('drafts/quay.md', 'kept/quay.md');
      const chatId = await makeChat();
      const own = await openIn(chatId, 'kept/quay.md');
      expect((await handleDeleteDocument(post({ chatDocumentId: own }), chatId, routeContext())).status).toBe(200);
      expect(await Promise.all(ids.map(openAt))).toEqual(['kept/Quay.md', 'other.md', 'Kept/quay.md']);
      for (const id of ids) expect((await row(id))?.isActive).toBe(true);
    });

    it('is open again when a pane that still held its text saves it', async () => {
      const [here, there] = [await makeChat(), await makeChat()];
      const own = await openIn(here, 'kept/quay.md');
      const other = await openIn(there, 'kept/quay.md');
      const closedByHand = await openIn(there, 'kept/maps/pier.md');
      await repos().chatDocuments.closeDocumentById(there, closedByHand);
      expect((await handleDeleteDocument(post({ chatDocumentId: own }), here, routeContext())).status).toBe(200);
      expect(await repos().chats.findById(there)).toMatchObject({ documentMode: 'normal' });

      const save = (filePath: string) => handleWriteDocument(
        post({ filePath, scope: 'document_store', mountPoint: shelf, content: 'typed since' }), there, routeContext());
      expect((await save('kept/quay.md')).status).toBe(200);
      expect((await row(other))?.isActive).toBe(true);
      expect(await repos().chats.findById(there)).toMatchObject({ documentMode: 'split' });
      expect((await save('kept/maps/pier.md')).status).toBe(200);
      expect((await row(closedByHand))?.isActive).toBe(false);
    });

    it('is found by a delete of many files without reading every open document again for each', async () => {
      const closed: string[] = [];
      for (let i = 0; i < 12; i++) {
        await fs.writeFile(inShelf(`kept/chart-${i}.md`), `chart ${i}`);
        if (i < 2) closed.push(await openAs(`kept/chart-${i}.md`));
        await openAs(`drafts/note-${i}.md`);
      }
      closed.push(await openAs('alias.md'));
      await scanMountPoint((await repos().docMountPoints.findById(shelf))!);
      const { chatDocuments } = repos();
      const [whole, places] = [jest.spyOn(chatDocuments, 'findAll'), jest.spyOn(chatDocuments, 'findPlaces')];
      try {
        await deleteFolder({ mountPointId: shelf, relativePath: 'kept', recursive: true, watchRemoval: closingOpenDocuments() });
        // Read whole for the files that were open, and for no other.
        expect(whole.mock.calls.length).toBeLessThanOrEqual(2 * closed.length);
        expect(places).toHaveBeenCalled();
      } finally {
        whole.mockRestore();
        places.mockRestore();
      }
      for (const id of closed) expect((await row(id))?.isActive).toBe(false);
      expect((await repos().chatDocuments.findUnderFolder('drafts')).filter((one) => one.mountPoint === shelf && one.isActive)).toHaveLength(12);
    });

    describe('that is a record, deleted on its own page', () => {
      let there: string;
      let vault: string;
      let characterId: string;
      beforeEach(async () => {
        there = await makeChat();
        characterId = (await repos().characters.create({ name: `Ottilie ${counter}` } as never)).id;
        vault = (await repos().characters.findById(characterId))!.characterDocumentMountPointId!;
      });
      const inVault = async (folder: string, text: string) =>
        (await repos().docMountDocuments.findManyByMountPointsInFolder([vault], folder, '.md')).find((doc) => doc.content.includes(text))!.relativePath;

      const records: Array<[string, () => Promise<{ path: string; store?: string; remove: () => Promise<unknown> }>]> = [
        ['a scenario', async () => {
          const location = (await resolveScenarioLocation('general', null, repos(), { ensure: true }))!;
          const { path: at } = await location.create({ filename: `The quay ${counter}`, body: 'At the quay.' } as never);
          return { path: at, store: location.mountPointId, remove: () => location.delete(at) };
        }],
        ['a subprompt', async () => {
          const { id, path: at } = await createCharacterSubprompt(characterId, { title: 'The lamp', content: 'Mind the lamp.' } as never) as { id: string; path: string };
          return { path: at, remove: () => deleteCharacterSubprompt(characterId, id) };
        }],
        ['a history entry', async () => {
          await writeDatabaseDocument(vault, 'History/2026-01-02.md', 'The lamp went out.');
          return { path: 'History/2026-01-02.md', remove: () => deleteHistoryDocument(vault, 'History/2026-01-02.md') };
        }],
        ['a file a projection no longer has', async () => {
          await writeDatabaseDocument(vault, 'Atlas/Stale.md', 'An entry that has gone.');
          return { path: 'Atlas/Stale.md', remove: () => projectArrayIntoVaultFolder(vault, 'Atlas', [], () => ({ fileName: '', content: '' }), characterId) };
        }],
        ['a letter', async () => {
          await writeDatabaseDocument(vault, 'Mail/The lamp.md', 'The lamp is out.');
          return { path: 'Mail/The lamp.md', remove: () => discardLetter(vault, 'Mail/The lamp.md') };
        }],
        ['a depiction or aesthetic file cleared in its editor', async () => {
          await writeAestheticForMount(vault, 'lantern', 'Gaslight.');
          return { path: LANTERN_AESTHETICS_FILENAME, remove: () => writeAestheticForMount(vault, 'lantern', ' ') };
        }],
        ['the dressing instructions, cleared in their editor', async () => {
          await writeWardrobeInstructionsFile(vault, 'You prefer oilskins.');
          return { path: WARDROBE_INSTRUCTIONS_PATH, remove: () => writeWardrobeInstructionsFile(vault, null) };
        }],
        ['a system prompt', async () => {
          await repos().characters.addSystemPrompt(characterId, { name: 'The keeper', content: 'Keep the lamp.', isDefault: true } as never);
          const kept = (await repos().characters.findById(characterId))!.systemPrompts!.find((one) => one.content.includes('Keep the lamp.'))!;
          return { path: await inVault('Prompts', 'Keep the lamp.'), remove: () => repos().characters.deleteSystemPrompt(characterId, kept.id) };
        }],
      ];

      it.each(records)('is closed when it is %s, and no note is posted', async (_what, make) => {
        const { path: at, store = vault, remove } = await make();
        const id = await openIn(there, at, 'document_store', store);
        await remove();
        expect((await row(id))?.isActive).toBe(false);
        expect(await repos().chats.findById(there)).toMatchObject({ documentMode: 'normal' });
        expect(await notices(there)).toEqual([]);
      });

      describe('renamed by a projection', () => {
        const entry = { name: 'New Quay', at: 'Atlas/Old Quay.md' };
        const projectAll = (all: Array<{ name: string; at?: string }>) => projectArrayIntoVaultFolder(
          vault, 'Atlas', all, (item) => ({ fileName: `${item.name}.md`, content: `The ${item.name}.` }), characterId,
          { currentPathOf: (item) => item.at ?? null });
        const project = (one = entry) => projectArrayIntoVaultFolder(
          vault, 'Atlas', [one], (item) => ({ fileName: `${item.name}.md`, content: 'The quay.' }), characterId,
          { currentPathOf: (item) => item.at });
        /** The projection as a character's tool runs it in an autonomous room: buffered, then applied by the parent. */
        const projectInJob = async (beforeApply: () => Promise<unknown>, turn: () => Promise<unknown> = () => project()) => {
          const { __resetProxyCacheForTesting, flushPendingWrites, getChildRepositoriesProxy, runWithJobScope } =
            await import('@/lib/background-jobs/child/child-repositories-proxy');
          const { provideChildRepositories, _resetRepositoriesForTesting } = await import('@/lib/repositories/factory');
          const { applyWritesUnsafe } = await import('@/lib/background-jobs/host/job-dispatcher');
          provideChildRepositories(getChildRepositoriesProxy);
          const saved = process.env.QUILLTAP_JOB_CHILD;
          process.env.QUILLTAP_JOB_CHILD = '1';
          // The container is kept once it is built: the next one asked for is the child's.
          _resetRepositoriesForTesting();
          let writes;
          try {
            writes = await runWithJobScope('job-1159', async () => {
              await turn();
              return flushPendingWrites();
            });
          } finally {
            if (saved === undefined) delete process.env.QUILLTAP_JOB_CHILD;
            else process.env.QUILLTAP_JOB_CHILD = saved;
            __resetProxyCacheForTesting();
            _resetRepositoriesForTesting();
          }
          await beforeApply();
          await applyWritesUnsafe('job-1159', writes, 'AUTONOMOUS_ROOM_TURN', there);
        };
        let renamed: string;
        let stale: string;
        beforeEach(async () => {
          await writeDatabaseDocument(vault, 'Atlas/Old Quay.md', 'The quay.');
          await writeDatabaseDocument(vault, 'Atlas/Stale.md', 'An entry that has gone.');
          renamed = await openIn(there, 'Atlas/Old Quay.md', 'document_store', vault);
          stale = await openIn(there, 'Atlas/Stale.md', 'document_store', vault);
        });

        it('follows the record to its new file, and one that has gone is closed', async () => {
          await project();
          expect(await row(renamed)).toMatchObject({ filePath: 'Atlas/New Quay.md', isActive: true });
          expect((await row(stale))?.isActive).toBe(false);
        });

        it('follows it at the end of a turn in an autonomous room (#1159)', async () => {
          await projectInJob(async () => {
            // Nothing is saved before the parent has made the writes.
            expect(await row(renamed)).toMatchObject({ filePath: 'Atlas/Old Quay.md', isActive: true });
          });
          expect(await row(renamed)).toMatchObject({ filePath: 'Atlas/New Quay.md', displayTitle: 'New Quay.md', isActive: true });
          expect((await row(stale))?.isActive).toBe(false);
          expect(await repos().chats.findById(there)).toMatchObject({ documentMode: 'split' });
        });

        it('follows it when another record takes its old file name in the same projection (#1163)', async () => {
          // Nothing is stale, so the projection buffers no delete.
          const all = [entry, { name: 'Old Quay' }, { name: 'Stale', at: 'Atlas/Stale.md' }];
          await projectInJob(async () => undefined, () => projectAll(all));
          expect(await row(renamed)).toMatchObject({ filePath: 'Atlas/New Quay.md', isActive: true });
          expect(await row(stale)).toMatchObject({ filePath: 'Atlas/Stale.md', isActive: true });
          const texts = await repos().docMountDocuments.findManyByMountPointsInFolder([vault], 'Atlas', '.md');
          expect(Object.fromEntries(texts.map((doc) => [doc.relativePath, doc.content]))).toEqual({
            'Atlas/New Quay.md': 'The New Quay.', 'Atlas/Old Quay.md': 'The Old Quay.', 'Atlas/Stale.md': 'The Stale.',
          });
        });

        it('follows a record renamed twice in one turn to its last file', async () => {
          await projectInJob(async () => undefined, async () => {
            await project();
            await project({ name: 'Newest Quay', at: 'Atlas/New Quay.md' });
          });
          expect(await row(renamed)).toMatchObject({ filePath: 'Atlas/Newest Quay.md', isActive: true });
        });
      });

      it('stays open when nothing was deleted', async () => {
        await writeDatabaseDocument(vault, 'Atlas/Kept.md', 'Kept.');
        const id = await openIn(there, 'Atlas/Kept.md', 'document_store', vault);
        expect(await deleteClosingDocuments({ mountPointId: vault, relativePath: 'Atlas/Kept.md' }, async () => false)).toBe(false);
        expect((await row(id))?.isActive).toBe(true);
      });
    });

    it('is closed when a sync takes the delete from a folder', async () => {
      const archive = await makeStore(`Archive ${counter}`, '');
      const mirror = path.join(root, 'mirror');
      await fs.mkdir(mirror);
      for (const name of ['quay.md', 'pier.md']) await writeDatabaseDocument(archive, name, name);
      const sync = async (dryRun = false) => syncMountPoint((await repos().docMountPoints.findById(archive))!, {
        targetPath: mirror, dryRun, direction: 'both', prefer: 'newer', propagateDeletes: true, useManifest: true,
      }, { watchRemoval: closingOpenDocuments() });
      await sync();
      const there = await makeChat();
      const [gone, kept] = [await openIn(there, 'quay.md', 'document_store', archive), await openIn(there, 'pier.md', 'document_store', archive)];
      await fs.rm(path.join(mirror, 'quay.md'));
      await sync(true);
      expect((await row(gone))?.isActive).toBe(true);
      expect((await sync()).summary).toMatchObject({ deleted: 1 });
      expect([(await row(gone))?.isActive, (await row(kept))?.isActive]).toEqual([false, true]);
      expect(await notices(there)).toEqual(['deleted-by-user']);
    });

    it('is closed without a word when the file was closed to characters', async () => {
      const there = await makeChat();
      const id = await openIn(there, 'alias.md');
      const params = { scope: 'document_store', mountPoint: shelf, mountPointId: shelf };
      const before = await openDocumentsBeforeMove({ ...params, filePath: 'kept/quay.md' });
      await fs.unlink(inShelf('kept/quay.md'));
      await closeDocumentsOfDeletedFile(
        { ...params, deletedPath: 'kept/quay.md', before }, { origin: { kind: 'by-user' }, hiddenFromCharacters: true });
      expect((await row(id))?.isActive).toBe(false);
      expect(await notices(there)).toEqual([]);
    });

    it('stays open when a file is at the path again', async () => {
      const id = await openAs('alias.md');
      const params = { scope: 'document_store', mountPoint: shelf, mountPointId: shelf };
      const before = await openDocumentsBeforeMove({ ...params, filePath: 'kept/quay.md' });
      expect(await sweepChatDocumentsAfterDelete({ ...params, deletedPath: 'kept/quay.md', before })).toEqual([]);
      expect((await row(id))?.isActive).toBe(true);
    });

    it('stays open in the job child when the delete in a database store is only buffered', async () => {
      const archive = await makeStore(`Archive ${counter}`, '');
      const id = await openIn(randomUUID(), 'quay.md', 'document_store', archive);
      const sweep = {
        scope: 'document_store', mountPoint: archive, mountPointId: archive,
        deletedPath: 'quay.md', before: { ownPath: 'quay.md', throughLinks: [] },
      };
      const { __resetProxyCacheForTesting, flushPendingWrites, getChildRepositoriesProxy, runWithJobScope } =
        await import('@/lib/background-jobs/child/child-repositories-proxy');
      const saved = process.env.QUILLTAP_JOB_CHILD;
      process.env.QUILLTAP_JOB_CHILD = '1';
      try {
        await runWithJobScope('job-1151', async () => {
          expect(await sweepChatDocumentsAfterDelete(sweep, { repos: getChildRepositoriesProxy() })).toEqual([]);
          expect(flushPendingWrites()).toEqual([]);
        });
      } finally {
        if (saved === undefined) delete process.env.QUILLTAP_JOB_CHILD;
        else process.env.QUILLTAP_JOB_CHILD = saved;
        __resetProxyCacheForTesting();
      }
      expect((await sweepChatDocumentsAfterDelete(sweep)).map((closed) => closed.id)).toEqual([id]);
    });
  });

  describe('in a project\'s legacy directory', () => {
    let projectId: string;
    let chatId: string;
    let legacyDir: string;

    const legacyProject = async (): Promise<string> => {
      const project = await repos().projects.create({ name: `Harbor works ${randomUUID()}`, description: '' } as never);
      // The write lands; reading the project back without a store is what it refuses.
      await repos().projects.update(project.id, { officialMountPointId: null } as never).catch(() => undefined);
      expect((await repos().projects.findByIdRaw(project.id))!.officialMountPointId ?? null).toBeNull();
      return project.id;
    };
    const openLegacy = (chat: string, filePath: string) => openIn(chat, filePath, 'project', null);

    beforeEach(async () => {
      projectId = await legacyProject();
      chatId = await makeChat(projectId);
      legacyDir = path.join(instance.baseDir, 'files', projectId);
      await fs.mkdir(path.join(legacyDir, 'kept'), { recursive: true });
      await fs.writeFile(path.join(legacyDir, 'kept/quay.md'), 'quay');
      await fs.symlink('kept', path.join(legacyDir, 'folder'));
      await fs.symlink('kept/quay.md', path.join(legacyDir, 'alias.md'));
    });

    it('follows a move that names the file by another path, and only in that project\'s chats', async () => {
      const second = await makeChat(projectId);
      const stranger = await makeChat(await legacyProject());
      const ids = [
        await openLegacy(chatId, 'folder/quay.md'), await openLegacy(second, 'alias.md'), await openLegacy(await makeChat(projectId), 'kept/quay.md'),
      ];
      const others = [await openLegacy(stranger, 'kept/quay.md'), await openLegacy(await makeChat(), 'folder/quay.md')];
      await tool('doc_move_file', { scope: 'project', path: 'kept/quay.md', new_path: 'moved/quay.md' }, { projectId, chatId });
      expect(await Promise.all(ids.map(openAt))).toEqual(['moved/quay.md', 'moved/quay.md', 'moved/quay.md']);
      expect(await Promise.all(others.map(openAt))).toEqual(['kept/quay.md', 'folder/quay.md']);
    });

    it('follows a folder that moves', async () => {
      const ids = [await openLegacy(chatId, 'folder/quay.md'), await openLegacy(chatId, 'alias.md'), await openLegacy(await makeChat(projectId), 'kept/quay.md')];
      const other = await openLegacy(await makeChat(await legacyProject()), 'kept/quay.md');
      await tool('doc_move_folder', { scope: 'project', path: 'kept', new_path: 'moved' }, { projectId, chatId });
      expect((await repos().chatDocuments.findByChatId(chatId)).map((d) => d.filePath)).toEqual(['moved/quay.md']);
      expect(await openAt(ids[2])).toBe('moved/quay.md');
      expect(await openAt(other)).toBe('kept/quay.md');
    });

    it('changes nothing in another chat when the project of the chat cannot be read', async () => {
      const stranger = await makeChat(await legacyProject());
      const second = await openLegacy(chatId, 'folder/quay.md');
      const own = await openLegacy(chatId, 'kept/quay.md');
      const other = await openLegacy(stranger, 'kept/quay.md');
      const broken = Object.create(repos(), { chats: { value: Object.create(repos().chats, { findById: { value: async () => null } }) } });
      const store = { scope: 'project', mountPoint: undefined, mountPointId: undefined };
      const before = await openDocumentsBeforeMove({ ...store, filePath: 'kept/quay.md' }, { chatId, repos: broken });
      await sweepChatDocumentsAfterMove({ ...store, oldFilePath: 'kept/quay.md', newFilePath: 'moved/quay.md', before }, { repos: broken });
      expect([await openAt(own), await openAt(other)]).toEqual(['moved/quay.md', 'kept/quay.md']);
      const closed = await sweepChatDocumentsAfterDelete({ ...store, deletedPath: 'kept/quay.md', before }, { repos: broken });
      expect(closed).toEqual([]);
      expect((await row(other))?.isActive).toBe(true);
      expect((await row(second))?.isActive).toBe(true);
    });

    it('keeps the file, by its own path, when the linked folder it was open through is deleted', async () => {
      const id = await openLegacy(chatId, 'folder/quay.md');
      await tool('doc_delete_folder', { scope: 'project', path: 'folder' }, { projectId, chatId });
      expect(await row(id)).toMatchObject({ filePath: 'kept/quay.md', isActive: true });
    });

    it('is closed when doc_delete_file deletes the file, in that project\'s chats only', async () => {
      const there = await makeChat(projectId);
      const ids = [await openLegacy(chatId, 'alias.md'), await openLegacy(there, 'folder/quay.md')];
      const other = await openLegacy(await makeChat(await legacyProject()), 'kept/quay.md');
      await tool('doc_delete_file', { scope: 'project', path: 'kept/quay.md' }, { projectId, chatId });
      for (const id of ids) expect((await row(id))?.isActive).toBe(false);
      expect((await row(other))?.isActive).toBe(true);
      expect(await notices(there)).toEqual(['deleted-by-user']);
      expect(await notices(chatId)).toEqual(['deleted-by-user']);
    });

    it('is closed when the file is deleted', async () => {
      const there = await makeChat(projectId);
      const own = await openLegacy(chatId, 'kept/quay.md');
      const other = await openLegacy(there, 'folder/quay.md');
      expect((await handleDeleteDocument(post({ chatDocumentId: own }), chatId, routeContext())).status).toBe(200);
      expect((await row(other))?.isActive).toBe(false);
      expect(await notices(there)).toEqual(['deleted-by-user']);
    });
  });
});
