/**
 * An archived character's vault takes nothing new (refactor 5.1, S10.P8, L196). The
 * vault of a character who is put away is still an open store, and nothing but the
 * writers' guard stands between it and a write. On a real instance: every way in that
 * adds something is refused and leaves the vault as it was; whatever takes something
 * out goes on; and what brings a vault back (a wake, an import, a restore) fills it.
 */

jest.unmock('@/lib/auth/session');
jest.unmock('@/lib/file-storage/manager');
jest.unmock('@/lib/file-storage/user-uploads-bridge');
jest.unmock('@/lib/file-storage/lantern-store-bridge');
jest.unmock('@/lib/file-storage/character-vault-bridge');
jest.unmock('@/lib/files/tag-inheritance');
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: () => true, waitForReady: async () => true, areMigrationsComplete: () => true,
    isPepperResolved: () => true, getPhase: () => 'complete', getPepperState: () => 'resolved',
    getStructuralProblems: () => [], getStartupStop: () => null, addMigrationWarning: () => undefined,
  },
}));
jest.mock('fontkit', () => ({}));
jest.mock('@/lib/services/markdown-render-html', () => ({}));
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));
// The watcher queues a store's chunks two seconds after a write, and would outlast the suite.
jest.mock('@/lib/mount-index/db-store-events', () => ({
  ...jest.requireActual('@/lib/mount-index/db-store-events'), onDocumentWritten: jest.fn(),
}));

import '../../../helpers/real-instance-mocks';
import fs from 'fs/promises';
import path from 'path';
import { createHash, randomUUID } from 'crypto';
import sharp from 'sharp';

import { whileReadsFail } from '../../../helpers/failing-reads';
import { withJobsHeld } from '../../../helpers/jobs-held';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { __resetProxyCacheForTesting, flushPendingWrites, getChildRepositoriesProxy, runWithJobScope } from '@/lib/background-jobs/child/child-repositories-proxy';
import { applyWritesUnsafe } from '@/lib/background-jobs/host/job-dispatcher';
import { createBackup } from '@/lib/backup/backup-service';
import { deleteUserData } from '@/lib/backup/restore/delete-service';
import { restore } from '@/lib/backup/restore/restore';
import { archiveCharacter, rehydrateCharacter } from '@/lib/characters/archive-service';
import { archivedVaultsAmong } from '@/lib/database/repositories/archived-vaults';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { linkMetaForGenerated } from '@/lib/files/generated-file-row';
import { deleteWithItsId } from '@/lib/file-storage/deleted-ids';
import { removeConversationSummariesFromVaults } from '@/lib/file-storage/conversation-summary-vault-bridge';
import { owedRemovals } from '@/lib/file-storage/removals-owed';
import { settleOwedRemovals } from '@/lib/file-storage/settle-removals';
import { writeCharacterAvatarToVault } from '@/lib/file-storage/character-vault-bridge';
import { historyStoreRefusal } from '@/lib/history/store';
import { executeImport } from '@/lib/import/quilltap-import-service';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { getInstanceSettings } from '@/lib/instance-settings';
import { archivedOwnerOf } from '@/lib/mount-index/archived-owner';
import { ensureBuiltInStores } from '@/lib/mount-index/built-in-stores';
import { readDatabaseDocument, writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { isStoreShut } from '@/lib/mount-index/file-op-error';
import { copyFile, linkFile, moveFile } from '@/lib/mount-index/file-ops';
import { scanMountPoint } from '@/lib/mount-index/scanner';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { copyFolder, moveFolder } from '@/lib/mount-index/folder-ops';
import { syncMountPoint } from '@/lib/mount-index/sync';
import { getRepositories, provideChildRepositories, _resetRepositoriesForTesting } from '@/lib/repositories/factory';
import { createAtlasEntry, updateAtlasEntry } from '@/lib/atlas/item-mutations';
import { resolveAtlasLocation } from '@/lib/atlas/location';
import { createDisguise, updateDisguise } from '@/lib/disguises/item-mutations';
import { resolveDisguiseLocation } from '@/lib/disguises/location';
import { createInventoryItem, updateInventoryItem } from '@/lib/inventory/item-mutations';
import { resolveInventoryLocation } from '@/lib/inventory/location';
import { transferWardrobeItem } from '@/lib/wardrobe/transfers';
import { resolveWardrobeLocation } from '@/lib/wardrobe/location';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';
import * as character from '@/server/routes/v1/characters/[id]/route';
import * as roll from '@/server/routes/v1/characters/[id]/avatar-rolls/[fileId]/route';
import * as photos from '@/server/routes/v1/characters/[id]/photos/route';
import * as chat from '@/server/routes/v1/chats/[id]/route';
import * as image from '@/server/routes/v1/images/[id]/route';
import * as project from '@/server/routes/v1/projects/[id]/route';
import * as message from '@/server/routes/v1/chats/[id]/messages/[messageId]/route';
import * as garment from '@/server/routes/v1/wardrobe/[itemId]/images/route';
import * as store from '@/server/routes/v1/mount-points/[id]/route';
import * as stores from '@/server/routes/v1/mount-points/route';
import * as blobs from '@/server/routes/v1/mount-points/[id]/blobs/route';
import * as file from '@/server/routes/v1/mount-points/[id]/files/[...path]/route';
import * as folders from '@/server/routes/v1/mount-points/[id]/folders/route';

let instance: RealInstance;
let counter = 0;
const repos = () => getRepositories();
const index = () => getRawMountIndexDatabase()!;
const SAID = /^Cannot .+ the document store ".+": it belongs to an archived character\. Rehydrate the character and try again\.$/;

interface World { id: string; name: string; vault: string; shelf: string; chatId: string; messageId: string; picture: string; rollId: string; kept: string }
let w: World;

const png = () => sharp({ create: { width: 16, height: 12, channels: 3, background: { r: ++counter % 256, g: (counter * 7) % 256, b: 90 } } }).png().toBuffer();

/** Everything the store has: its rows, and the texts, bytes, captions, tags and subjects of its files. */
function contentsOf(id: string): string {
  const all = (sql: string) => index().prepare(sql).all(id);
  const ofLinks = 'IN (SELECT id FROM doc_mount_file_links WHERE mountPointId = ?)';
  const ofFiles = 'IN (SELECT fileId FROM doc_mount_file_links WHERE mountPointId = ?)';
  return JSON.stringify([
    all('SELECT * FROM doc_mount_file_links WHERE mountPointId = ? ORDER BY id'),
    all('SELECT * FROM doc_mount_folders WHERE mountPointId = ? ORDER BY id'),
    all(`SELECT * FROM doc_mount_documents WHERE fileId ${ofFiles} ORDER BY id`),
    all(`SELECT id, sha256 FROM doc_mount_blobs WHERE fileId ${ofFiles} ORDER BY id`),
    all(`SELECT * FROM doc_mount_link_meta WHERE linkId ${ofLinks} ORDER BY linkId`),
    all(`SELECT * FROM doc_mount_link_subjects WHERE linkId ${ofLinks} ORDER BY linkId, subjectId`),
  ]);
}
const pathsIn = async (id: string) => (await repos().docMountFileLinks.findByMountPointId(id)).map((link) => link.relativePath).sort();
const metaOf = async (linkId: string) => (await repos().docMountLinkMeta.findByLinkIdsOrThrow([linkId])).get(linkId)!;
const vaultOf = async (id: string) => (await repos().characters.findByIdRaw(id))!.characterDocumentMountPointId!;

/** A store that is a folder on disk. */
async function diskStore(): Promise<{ id: string; basePath: string }> {
  const name = `Disk ${++counter}`;
  const basePath = path.join(instance.baseDir, name);
  await fs.mkdir(basePath);
  const { id } = await repos().docMountPoints.create({
    name, basePath, mountType: 'filesystem', storeType: 'documents', includePatterns: ['*.md'], excludePatterns: [], enabled: true,
    lastScannedAt: '2026-01-01T00:00:00.000Z', scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null, fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never);
  return { id, basePath };
}

type Handler = (request: Request, context?: unknown) => Promise<Response>;
async function ask(handler: unknown, method: string, path: string, params: object, body?: object | FormData) {
  const res = await (handler as Handler)(new Request(`http://localhost:3000/api/v1/${path}`, {
    method,
    ...(body instanceof FormData ? { body } : body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  }), { params: Promise.resolve(params) });
  return { status: res.status, body: await res.json() as Record<string, any> };
}
const form = async () => {
  const data = new FormData();
  data.append('file', new File([new Uint8Array(await png())], 'lamp.png', { type: 'image/png' }));
  data.append('path', 'papers/lamp.png');
  return data;
};

beforeAll(async () => {
  provideChildRepositories(getChildRepositoriesProxy);
  instance = await startRealInstance('archived-vault-writes', { template: true });
  if (!(await repos().users.findById(SINGLE_USER_ID))) {
    await repos().users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
  await getInstanceSettings();
  await ensureBuiltInStores();
}, 240_000);
afterAll(async () => { await instance?.stop(); });

/** A character with papers of his own, a shelf beside, and a chat that shows a picture of the shelf. */
beforeEach(async () => {
  const n = ++counter;
  const name = `Barnaby Quill ${n}`;
  const { id } = await repos().characters.create({ userId: SINGLE_USER_ID, name, description: 'Keeps the lamp.' } as never);
  const vault = await vaultOf(id);
  const shelf = (await repos().docMountPoints.create({
    name: `Shelf ${n}`, basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null, fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never)).id;
  await writeDatabaseDocument(shelf, 'tides.md', `# Tides ${n}\n`);
  await writeDatabaseDocument(vault, 'papers/letter.md', `A letter ${n}.`);
  const picture = (await storeMountFile({ mountPointId: shelf, relativePath: 'quay.png', originalMimeType: 'image/png', enqueueEmbedding: false, data: await png() })).linkId!;
  const { linkId: rollId } = await writeCharacterAvatarToVault({
    characterId: id, kind: 'history', filename: 'roll.png', content: await png(), contentType: 'image/png',
    ...linkMetaForGenerated({ userId: SINGLE_USER_ID, linkedTo: [id], tags: [id], generationKey: `key-${n}`, generation: { prompt: 'A portrait', model: 'm' } } as never),
  });
  // A face that a chat still draws, so the archive keeps it in the vault.
  await repos().characters.update(id, { defaultImageId: rollId } as never);
  const at = '2026-01-01T00:00:00.000Z';
  const chatId = (await repos().chats.create({
    userId: SINGLE_USER_ID, title: 'The harbour', tags: [],
    participants: [{ id: randomUUID(), type: 'CHARACTER', characterId: id, controlledBy: 'llm', status: 'active', displayOrder: 0, isActive: true, createdAt: at, updatedAt: at }],
  } as never)).id;
  const messageId = randomUUID();
  await repos().chats.addMessage(chatId, { type: 'message', id: messageId, role: 'USER', content: 'Look.', attachments: [picture], createdAt: at } as never);
  w = { id, name, vault, shelf, chatId, messageId, picture, rollId: rollId!, kept: 'Wardrobe/coat.md' };
});

/** A job's turn, whose writes the parent makes after the character was archived. */
async function lateJob(work: () => Promise<unknown>, putAway: () => Promise<unknown> = archive): Promise<void> {
  process.env.QUILLTAP_JOB_CHILD = '1';
  __resetProxyCacheForTesting();
  _resetRepositoriesForTesting();
  let writes: Awaited<ReturnType<typeof flushPendingWrites>>;
  try {
    writes = await runWithJobScope('job-late', async () => { await work(); return flushPendingWrites(); });
  } finally {
    delete process.env.QUILLTAP_JOB_CHILD;
    _resetRepositoriesForTesting();
  }
  await putAway();
  await applyWritesUnsafe('job-late', writes, 'AUTONOMOUS_ROOM_TURN', w.chatId);
}

/** Only the mark: the prune that follows it would take some of the files a test looks at. */
const mark = async () => { getRawDatabase()!.prepare('UPDATE characters SET archivedAt = ? WHERE id = ?').run('2026-01-02T00:00:00.000Z', w.id); };
const archive = async () => expect(await archiveCharacter(SINGLE_USER_ID, w.id)).toMatchObject({ archived: true, pruneComplete: true });

const ROUTES: Record<string, () => ReturnType<typeof ask>> = {
  'a picture saved from a chat': () => ask(chat.POST, 'POST', `chats/${w.chatId}?action=save-image`, { id: w.chatId }, { fileId: w.picture, mountPointId: w.vault }),
  'a picture saved from a message': () => ask(message.POST, 'POST', `chats/${w.chatId}/messages/${w.messageId}?action=save-image`, { id: w.chatId, messageId: w.messageId }, { fileId: w.picture, mountPointId: w.vault }),
  'a stored picture put in the character\'s album': () => ask(photos.POST, 'POST', `characters/${w.id}/photos`, { id: w.id }, { linkId: w.picture }),
  'a picture uploaded to the character\'s album': async () => ask(photos.POST, 'POST', `characters/${w.id}/photos`, { id: w.id }, await form()),
  'a portrait kept in the album': () => ask(roll.POST, 'POST', `characters/${w.id}/avatar-rolls/${w.rollId}?action=save-to-album`, { id: w.id, fileId: w.rollId }),
  'an old portrait made the portrait': () => ask(roll.POST, 'POST', `characters/${w.id}/avatar-rolls/${w.rollId}?action=set-avatar`, { id: w.id, fileId: w.rollId }),
  'a garment\'s picture': async () => {
    const coat = await (await resolveWardrobeLocation('general', null, repos()))!.create({ id: randomUUID(), title: `Coat ${++counter}`, types: ['top'], description: 'Green.' } as never);
    const pictures = (action: string, body: object | FormData) => ask(garment.POST, 'POST', `wardrobe/${coat.id}/images?action=${action}&scope=general`, { itemId: coat.id }, body);
    const { image } = (await pictures('upload', await form())).body;
    return pictures('save-to-store', { fileId: image.fileId, mountPointId: w.vault });
  },
  'a document that is written': () => ask(file.PUT, 'PUT', `mount-points/${w.vault}/files/papers/new.md`, { id: w.vault, path: ['papers', 'new.md'] }, { content: 'New.' }),
  'a document that is written over': () => ask(file.PUT, 'PUT', `mount-points/${w.vault}/files/description.md`, { id: w.vault, path: ['description.md'] }, { content: 'Changed.', force: true }),
  'an upload': async () => ask(blobs.POST, 'POST', `mount-points/${w.vault}/blobs`, { id: w.vault }, await form()),
  'a new folder': () => ask(folders.POST, 'POST', `mount-points/${w.vault}/folders`, { id: w.vault }, { path: 'Attic' }),
  'a file moved in': () => ask(store.POST, 'POST', `mount-points/${w.shelf}?action=move-file`, { id: w.shelf }, { sourcePath: 'tides.md', destMountPointId: w.vault, destPath: 'tides.md' }),
  'a file copied in': () => ask(store.POST, 'POST', `mount-points/${w.shelf}?action=copy-file`, { id: w.shelf }, { sourcePath: 'tides.md', destMountPointId: w.vault, destPath: 'tides.md' }),
};

describe('L196: once the character is archived, the vault refuses, with a 409 that says why', () => {
  it.each(Object.entries(ROUTES))('%s; and takes it when the character is back', async (_what, request) => {
    await archive();
    const before = [contentsOf(w.vault), contentsOf(w.shelf)];
    const refused = await request();
    expect([contentsOf(w.vault), contentsOf(w.shelf)]).toEqual(before);
    expect(refused).toMatchObject({ status: 409, body: { error: expect.stringMatching(SAID), storeShut: true } });

    await rehydrateCharacter(SINGLE_USER_ID, w.id);
    expect([200, 201]).toContain((await request()).status);
  });
});

describe('beneath the routes', () => {
  it.each([
    ['a document', () => writeDatabaseDocument(w.vault, 'note.md', 'New.')],
    ['a stored file', async () => storeMountFile({ mountPointId: w.vault, relativePath: 'a.png', originalMimeType: 'image/png', enqueueEmbedding: false, data: await png() })],
    ['a main portrait', async () => writeCharacterAvatarToVault({ characterId: w.id, kind: 'main', filename: 'a.png', content: await png(), contentType: 'image/png' })],
    ['a hard link', () => linkFile({ sourceMountPointId: w.shelf, sourcePath: 'tides.md', destMountPointId: w.vault, destPath: 'tides.md' })],
  ])('%s is refused as every other write to a store that takes none', async (_what, write) => {
    await archive();
    const before = contentsOf(w.vault);
    const refusal = await write().then(() => null, (error: unknown) => error as Error & { forCharacter?: string });
    expect(contentsOf(w.vault)).toBe(before);
    expect(refusal?.message).toMatch(SAID);
    expect(isStoreShut(refusal)).toBe(true);
    expect(refusal!.forCharacter).not.toContain(w.name);
  });

  it('a save elsewhere that a hard link would carry into the vault is refused, and changes neither', async () => {
    await linkFile({ sourceMountPointId: w.shelf, sourcePath: 'tides.md', destMountPointId: w.vault, destPath: 'Wardrobe/tides.md' });
    await archive();
    const before = [contentsOf(w.vault), contentsOf(w.shelf)];
    await expect(writeDatabaseDocument(w.shelf, 'tides.md', 'New tides.')).rejects.toMatchObject({
      name: 'ReachesElsewhereError', message: expect.stringMatching(/it belongs to an archived character/),
    });
    expect([contentsOf(w.vault), contentsOf(w.shelf)]).toEqual(before);
    await rehydrateCharacter(SINGLE_USER_ID, w.id);
    await writeDatabaseDocument(w.shelf, 'tides.md', 'New tides.');
    expect((await readDatabaseDocument(w.vault, 'Wardrobe/tides.md')).content).toBe('New tides.');
  });

  it('or the file is unlinked from its own side: it can be saved again, and the vault keeps the old text', async () => {
    await linkFile({ sourceMountPointId: w.shelf, sourcePath: 'tides.md', destMountPointId: w.vault, destPath: 'Wardrobe/tides.md' });
    await archive();
    const old = (await readDatabaseDocument(w.shelf, 'tides.md')).content;
    await expect(writeDatabaseDocument(w.shelf, 'tides.md', 'New tides.')).rejects.toThrow(/"Unlink from its twins"/);
    expect(await ask(store.POST, 'POST', `mount-points/${w.shelf}?action=unlink-file`, { id: w.shelf }, { path: 'tides.md' })).toMatchObject({ status: 200 });
    await writeDatabaseDocument(w.shelf, 'tides.md', 'New tides.');
    expect((await readDatabaseDocument(w.vault, 'Wardrobe/tides.md')).content).toBe(old);
  });

  it('a character is told that nothing was kept, without the name of the store', async () => {
    await archive();
    const before = contentsOf(w.vault);
    const kept = await executeDocEditTool('keep_image' as never, { uuid: w.picture } as never, { userId: SINGLE_USER_ID, characterId: w.id } as never);
    expect(kept).toMatchObject({ success: false });
    expect(JSON.stringify(kept)).not.toContain(w.name);
    expect(contentsOf(w.vault)).toBe(before);
  });

  it('a write that a job had made before the archive is left out, and a delete is made', async () => {
    await writeDatabaseDocument(w.vault, 'Wardrobe/old.md', 'Old.');
    const oldLink = (await repos().docMountFileLinks.findByMountPointAndPath(w.vault, 'Wardrobe/old.md'))!.id;
    await lateJob(async () => {
      await writeDatabaseDocument(w.vault, 'Wardrobe/late.md', 'Late.');
      await writeDatabaseDocument(w.shelf, 'late.md', 'Late.');
      await repos().docMountFileLinks.deleteWithGC(oldLink);
    });
    expect(await pathsIn(w.vault)).not.toContain('Wardrobe/late.md');
    expect(await pathsIn(w.vault)).not.toContain('Wardrobe/old.md');
    expect((await readDatabaseDocument(w.shelf, 'late.md')).content).toBe('Late.');
  });

  it('an owner that cannot be read refuses the write', async () => {
    const before = contentsOf(w.vault);
    const { hits, error } = await whileReadsFail(getRawDatabase()!, (sql) => /\bcharacters\b/.test(sql), () => writeDatabaseDocument(w.vault, 'note.md', 'New.'));
    expect(hits).toBeGreaterThan(0);
    expect(error).toMatchObject({ code: 'READ_FAILED' });
    expect(contentsOf(w.vault)).toBe(before);
    // Nobody else's store asks.
    const other = await whileReadsFail(getRawDatabase()!, (sql) => /\bcharacters\b/.test(sql), () => writeDatabaseDocument(w.shelf, 'note.md', 'New.'));
    expect(other).toMatchObject({ hits: 0 });
    expect(other.error).toBeUndefined();
  });
});

describe('what takes something out goes on', () => {
  it('a delete and a move out', async () => {
    await writeDatabaseDocument(w.vault, 'Wardrobe/one.md', 'One.');
    await writeDatabaseDocument(w.vault, 'Wardrobe/two.md', 'Two.');
    await archive();
    expect((await ask(file.DELETE, 'DELETE', `mount-points/${w.vault}/files/Wardrobe/one.md`, { id: w.vault, path: ['Wardrobe', 'one.md'] })).status).toBe(200);
    await moveFile({ sourceMountPointId: w.vault, sourcePath: 'Wardrobe/two.md', destMountPointId: w.shelf, destPath: 'two.md' });
    expect((await pathsIn(w.vault)).filter((path) => /one|two/.test(path))).toEqual([]);
    expect((await readDatabaseDocument(w.shelf, 'two.md')).content).toBe('Two.');
    await copyFile({ sourceMountPointId: w.vault, sourcePath: 'description.md', destMountPointId: w.shelf, destPath: 'description.md' });
  });

  it('the id of a deleted tag, the copy of a deleted chat\'s summary, and one that was owed', async () => {
    const tag = await repos().tags.create({ userId: SINGLE_USER_ID, name: `Fog ${counter}`, nameLower: `fog ${counter}` } as never);
    await repos().docMountLinkMeta.addTag(w.rollId, tag.id);
    const summary = (chatId: string) => `---\nconversationId: ${chatId}\n---\nThey spoke.`;
    await archive();
    // As a writer that did not ask could leave them.
    const late = [randomUUID(), randomUUID()];
    await repos().characters.update(w.id, { archivedAt: null } as never);
    for (const chatId of late) await writeDatabaseDocument(w.vault, `Conversation Summaries/${chatId}.md`, summary(chatId));
    getRawDatabase()!.prepare('UPDATE characters SET archivedAt = ? WHERE id = ?').run('2026-01-02T00:00:00.000Z', w.id);

    expect((await deleteWithItsId('tag', tag.id, () => repos().tags.delete(tag.id))).owedBy).toEqual([]);
    expect(contentsOf(w.vault)).not.toContain(tag.id);
    await removeConversationSummariesFromVaults({ chatId: late[0], participantCharacterIds: [w.id], chatDeleted: true });
    expect((await pathsIn(w.vault)).filter((path) => path.includes(late[0]))).toEqual([]);

    await repos().docMountPoints.update(w.vault, { enabled: false } as never);
    await removeConversationSummariesFromVaults({ chatId: late[1], participantCharacterIds: [w.id], chatDeleted: true });
    expect(owedRemovals().some((removal) => removal.mountPointId === w.vault)).toBe(true);
    await repos().docMountPoints.update(w.vault, { enabled: true } as never);
    await settleOwedRemovals();
    expect(owedRemovals().filter((removal) => removal.mountPointId === w.vault)).toEqual([]);
    expect((await pathsIn(w.vault)).filter((path) => path.includes(late[1]))).toEqual([]);
  });

  it('the prune, run again, and the delete of the character, which leaves the vault a store like any other', async () => {
    await archive();
    await archive();
    expect((await ask(character.DELETE, 'DELETE', `characters/${w.id}`, { id: w.id })).status).toBe(200);
    expect(await repos().characters.findByIdRaw(w.id)).toBeNull();
    await writeDatabaseDocument(w.vault, 'note.md', 'New.');
  });
});

describe('a file that a person moved out while the character was archived', () => {
  const moveOut = async (sourcePath: string, destPath: string) => expect((await ask(store.POST, 'POST', `mount-points/${w.vault}?action=move-file`, { id: w.vault },
    { sourcePath, destMountPointId: w.shelf, destPath })).status).toBe(200);
  const wake = () => ask(character.POST, 'POST', `characters/${w.id}?action=rehydrate`, { id: w.id });
  const textOf = async (id: string, path: string) => (await readDatabaseDocument(id, path)).content;

  it('stays where it was put, as it was left, and the wake says which file and where', async () => {
    await writeDatabaseDocument(w.vault, 'Wardrobe/coat.md', 'A green coat.');
    await writeDatabaseDocument(w.vault, 'Wardrobe/same-coat.md', 'A green coat.');
    await writeDatabaseDocument(w.vault, 'Wardrobe/hat.md', 'A tall hat.');
    await archive();
    await moveOut('Wardrobe/coat.md', 'coat.md');
    await moveOut('Wardrobe/hat.md', 'old hat.md');
    await writeDatabaseDocument(w.shelf, 'old hat.md', 'A short hat.');

    const { status, body } = await wake();
    expect(status).toBe(200);
    expect((await pathsIn(w.vault)).filter((path) => /coat|hat/.test(path))).toEqual(['Wardrobe/same-coat.md']);
    expect(await pathsIn(w.vault)).toContain('papers/letter.md');
    expect([await textOf(w.shelf, 'coat.md'), await textOf(w.shelf, 'old hat.md')]).toEqual(['A green coat.', 'A short hat.']);
    const shelf = (await repos().docMountPoints.findById(w.shelf))!.name;
    expect(body.warnings).toEqual([expect.stringMatching(new RegExp(`Wardrobe/coat\\.md.*Wardrobe/hat\\.md.*"${shelf}"`))]);
    // And the character can be archived and woken again.
    await archive();
    expect((await wake()).body.warnings).toEqual([]);
  });

  it('is still the portrait when it was that', async () => {
    const at = (await repos().docMountFileLinks.findByIdWithContent(w.rollId))!.relativePath;
    await archive();
    const tag = await repos().tags.create({ userId: SINGLE_USER_ID, name: `Mist ${counter}`, nameLower: `mist ${counter}` } as never);
    await moveOut(at, 'face.webp');
    await repos().docMountLinkMeta.addTag(w.rollId, tag.id);
    await repos().docMountLinkMeta.removeTag(w.rollId, w.id);
    await repos().docMountFileLinks.removeSubjects(w.rollId, [w.id]);
    const { status, body } = await wake();
    expect(status).toBe(200);
    expect(body.warnings).toEqual([expect.stringContaining(at)]);
    expect((await repos().characters.findByIdRaw(w.id))!.defaultImageId).toBe(w.rollId);
    expect(await repos().docMountFileLinks.findByIdWithContent(w.rollId)).toMatchObject({ mountPointId: w.shelf, relativePath: 'face.webp' });
    expect(await pathsIn(w.vault)).not.toContain(at);
    expect((await ask(character.GET, 'GET', `characters/${w.id}`, { id: w.id })).body.character.defaultImage).toMatchObject({ id: w.rollId });
    // What was filed beside it since is as the person left it.
    expect((await metaOf(w.rollId)).tags).toEqual([tag.id]);
    expect((await repos().docMountLinkMeta.findSubjectsByLinkIdsOrThrow([w.rollId])).get(w.rollId) ?? []).toEqual([]);
  });

  it('is no file of the character\'s when something else made it with that id: the wake refuses, as ever', async () => {
    await writeDatabaseDocument(w.vault, 'Wardrobe/coat.md', 'A green coat.');
    const { id: linkId } = (await repos().docMountFileLinks.findByMountPointAndPath(w.vault, 'Wardrobe/coat.md'))!;
    await archive();
    await repos().docMountFileLinks.deleteWithGC(linkId);
    const text = 'A list of ships.';
    await repos().docMountFileLinks.linkDocumentContent({
      mountPointId: w.shelf, relativePath: 'ships.md', fileName: 'ships.md', folderId: null, fileType: 'markdown',
      content: text, contentSha256: createHash('sha256').update(text).digest('hex'), plainTextLength: text.length, fileSizeBytes: text.length, linkId,
    } as never);
    const refused = await wake();
    expect(refused.status).toBe(400);
    const shelf = (await repos().docMountPoints.findById(w.shelf))!.name;
    expect(refused.body.error).toContain(`"ships.md" in the document store "${shelf}" has the place of "Wardrobe/coat.md" in this archive. If you want to keep it, copy it under another name. Then delete "ships.md" there and rehydrate the character again.`);
    expect(refused.body.error).not.toMatch(/Preserve IDs|[0-9a-f]{8}-[0-9a-f]{4}-/);
    // And the advice works.
    await copyFile({ sourceMountPointId: w.shelf, sourcePath: 'ships.md', destMountPointId: w.shelf, destPath: 'fleet.md' });
    expect((await ask(file.DELETE, 'DELETE', `mount-points/${w.shelf}/files/ships.md`, { id: w.shelf, path: ['ships.md'] })).status).toBe(200);
    expect((await wake()).status).toBe(200);
    expect([await textOf(w.shelf, 'fleet.md'), await textOf(w.vault, 'Wardrobe/coat.md')]).toEqual([text, 'A green coat.']);
  });

  it('comes back beside its copy when it went to a store that is a folder on disk, and a folder that went comes back empty', async () => {
    await writeDatabaseDocument(w.vault, 'Wardrobe/coat.md', 'A green coat.');
    await writeDatabaseDocument(w.vault, 'Wardrobe/Winter/muff.md', 'A muff.');
    const { id: disk, basePath } = await diskStore();
    await archive();
    await moveFile({ sourceMountPointId: w.vault, sourcePath: 'Wardrobe/coat.md', destMountPointId: disk, destPath: 'coat.md' });
    await moveFolder({ mountPointId: w.vault, fromPath: 'Wardrobe/Winter', destMountPointId: w.shelf, toPath: 'Winter' });
    expect((await wake()).body.warnings).toEqual([
      expect.stringContaining('Wardrobe/Winter/muff.md'),
      'Brought back from the archive, although no longer in the character\'s document store: "Wardrobe/coat.md". If you had moved it to a store that is a folder on disk, there are two of it now. Brought back as an empty folder: "Wardrobe/Winter".',
    ]);
    expect(await fs.readFile(path.join(basePath, 'coat.md'), 'utf8')).toBe('A green coat.');
    expect((await pathsIn(w.vault)).filter((at) => at.startsWith('Wardrobe/'))).toEqual(['Wardrobe/coat.md']);
    expect((await repos().docMountFolders.findByMountPointId(w.vault)).map((folder) => folder.path)).toContain('Wardrobe/Winter');
  });

  it('comes back from the bundle when it was deleted there', async () => {
    await writeDatabaseDocument(w.vault, 'Wardrobe/coat.md', 'A green coat.');
    await archive();
    await moveOut('Wardrobe/coat.md', 'coat.md');
    expect((await ask(file.DELETE, 'DELETE', `mount-points/${w.shelf}/files/coat.md`, { id: w.shelf, path: ['coat.md'] })).status).toBe(200);
    expect(await wake()).toMatchObject({ status: 200, body: { warnings: [expect.stringMatching(/^Brought back from the archive.*"Wardrobe\/coat\.md"/)] } });
    expect(await textOf(w.vault, 'Wardrobe/coat.md')).toBe('A green coat.');
  });
});

describe('a text that an older version kept as a document and as an upload at once', () => {
  const act = async (action: string) => ask(character.POST, 'POST', `characters/${w.id}?action=${action}`, { id: w.id });
  /** Empty files share one content row. Before #398 an empty upload joined it, and its bytes stand beside the text since. */
  const doubled = async () => {
    for (const at of ['manifesto.md', 'example-dialogues.md', 'papers/blank.md']) await writeDatabaseDocument(w.vault, at, '');
    await writeDatabaseDocument(w.vault, 'Wardrobe/coat.md', 'A green coat.');
    const link = (await repos().docMountFileLinks.findByMountPointAndPath(w.vault, 'papers/blank.md'))!;
    await repos().docMountFileLinks.updateDescription(link.id, link.fileId, 'Left blank on purpose.');
    if (!(await repos().docMountBlobs.findByFileId(link.fileId))) {
      const at = '2026-01-01T00:00:00.000Z';
      index().prepare('INSERT INTO doc_mount_blobs (id, fileId, sha256, sizeBytes, storedMimeType, data, createdAt, updatedAt) VALUES (?, ?, ?, 0, ?, ?, ?, ?)')
        .run(randomUUID(), link.fileId, link.sha256, 'application/octet-stream', Buffer.alloc(0), at, at);
    }
  };
  /** As it was before this was mended: the export lists each such file twice. Only the export: what is asked afterwards is as it is now. */
  const archiveAsBefore = async () => {
    const { docMountBlobs } = repos();
    const real = docMountBlobs.listByMountPoint.bind(docMountBlobs);
    const spy = jest.spyOn(docMountBlobs, 'listByMountPoint').mockImplementationOnce(async (id, options) => {
      const listed = await real(id, options);
      const has = new Set(listed.map((blob) => blob.linkId));
      const all = await Promise.all((await pathsIn(id)).map((at) => docMountBlobs.findByMountPointAndPath(id, at)));
      return [...listed, ...all.flatMap((blob) => (blob && !has.has(blob.linkId) ? [blob] : []))];
    });
    try { return await act('archive'); } finally { expect(spy).toHaveBeenCalled(); spy.mockRestore(); }
  };

  it.each([['an archive made now', () => act('archive')], ['an archive from before', archiveAsBefore]])('is one file in %s, and the character can be woken', async (_which, putAway) => {
    await doubled();
    const before = await pathsIn(w.vault);
    expect(await putAway()).toMatchObject({ status: 200, body: { archived: true, pruneComplete: true } });
    expect(await pathsIn(w.vault)).not.toContain('papers/blank.md');
    expect(await act('rehydrate')).toMatchObject({ status: 200, body: { warnings: [] } });
    expect(await pathsIn(w.vault)).toEqual(before);
    expect(await readDatabaseDocument(w.vault, 'papers/blank.md')).toMatchObject({ content: '' });
    expect(await repos().docMountFileLinks.findByMountPointAndPath(w.vault, 'papers/blank.md')).toMatchObject({ description: 'Left blank on purpose.', fileType: 'markdown' });
  });

  it('and a garment moved out of that vault meanwhile stays where it is, and is named', async () => {
    await doubled();
    await act('archive');
    await moveFile({ sourceMountPointId: w.vault, sourcePath: 'Wardrobe/coat.md', destMountPointId: w.shelf, destPath: 'moved-out-coat.md' });
    const { status, body } = await act('rehydrate');
    expect(status).toBe(200);
    expect(body.warnings).toEqual([expect.stringMatching(/"Wardrobe\/coat\.md" \(now "moved-out-coat\.md"\)\. It is in the document store "Shelf \d+", and stays there\./)]);
    expect(await pathsIn(w.vault)).not.toContain('Wardrobe/coat.md');
    expect(await pathsIn(w.vault)).toContain('papers/blank.md');
  });

  it('is listed once among the files of a store, and an upload of its own still is', async () => {
    await doubled();
    await ask(blobs.POST, 'POST', `mount-points/${w.vault}/blobs`, { id: w.vault }, await form());
    const listed = (await repos().docMountBlobs.listByMountPoint(w.vault)).map((blob) => blob.relativePath);
    expect(listed).toContain('papers/lamp.webp');
    expect(listed.filter((at) => at.endsWith('.md'))).toEqual([]);
  });
});

describe('the file without which a character cannot be woken', () => {
  const path = 'properties.json';
  const remove = () => ask(file.DELETE, 'DELETE', `mount-points/${w.vault}/files/${path}`, { id: w.vault, path: [path] });
  const move = (destPath: string) => ask(store.POST, 'POST', `mount-points/${w.vault}?action=move-file`, { id: w.vault }, { sourcePath: path, destMountPointId: w.shelf, destPath });
  const KEPT = /^Cannot (delete|move) "properties\.json" .+ it belongs to an archived character, who cannot be rehydrated without this file\./;

  it('stays in the vault until the character is back', async () => {
    await archive();
    const before = contentsOf(w.vault);
    for (const request of [remove, () => move('properties.json')]) {
      expect(await request()).toMatchObject({ status: 409, body: { storeShut: true, error: expect.stringMatching(KEPT) } });
    }
    expect(contentsOf(w.vault)).toBe(before);
    // Nothing leaves with a copy.
    await copyFile({ sourceMountPointId: w.vault, sourcePath: path, destMountPointId: w.shelf, destPath: 'copy.json' });
    await rehydrateCharacter(SINGLE_USER_ID, w.id);
    expect((await move('properties.json')).status).toBe(200);
    await moveFile({ sourceMountPointId: w.shelf, sourcePath: 'properties.json', destMountPointId: w.vault, destPath: path });
    const { content } = await readDatabaseDocument(w.vault, path);
    expect((await remove()).status).toBe(200);
    await writeDatabaseDocument(w.vault, path, content);
  });

  it('when it is missing already, the refusal does not send the person to a rehydrate that cannot work', async () => {
    await archive();
    await repos().docMountFileLinks.deleteWithGC((await repos().docMountFileLinks.findByMountPointAndPath(w.vault, path))!.id);
    const write = (at: string) => ask(file.PUT, 'PUT', `mount-points/${w.vault}/files/${at}`, { id: w.vault, path: [at] }, { content: '{}' });
    const MISSING = /"properties\.json".+ is missing, so the character cannot be rehydrated\. You can delete the character, or restore it from a backup\.$/;
    for (const request of [() => write(path), remove]) {
      const { status, body } = await request();
      expect({ status, storeShut: body.storeShut }).toEqual({ status: 409, storeShut: true });
      expect(body.error).toMatch(MISSING);
      expect(body.error).not.toMatch(/try again/);
    }
    // Of any other file the sentence is as it was.
    expect((await write('note.md')).body.error).toMatch(SAID);
    expect((await ask(character.POST, 'POST', `characters/${w.id}?action=rehydrate`, { id: w.id })).status).toBe(503);
    expect((await ask(character.DELETE, 'DELETE', `characters/${w.id}`, { id: w.id })).status).toBe(200);
    expect(await repos().characters.findByIdRaw(w.id)).toBeNull();
  });

  it('and a delete of it that a job had made before the archive is left out', async () => {
    const { id } = (await repos().docMountFileLinks.findByMountPointAndPath(w.vault, path))!;
    await lateJob(async () => { await repos().docMountFileLinks.deleteWithGC(id); });
    expect(await pathsIn(w.vault)).toContain(path);
    await rehydrateCharacter(SINGLE_USER_ID, w.id);
  });
});

const attic = async (id: string) => (await pathsIn(id)).filter((at) => at.startsWith('Attic/'));
/** Moves or copies the folder `Attic` from the vault to the shelf; in place of its second file `then` happens, and the disk is full. */
async function stopped(act: 'move' | 'copy', then: () => Promise<unknown>): Promise<Error | null> {
  const { docMountFileLinks } = repos();
  const method = act === 'move' ? 'moveLink' : 'addLinkAt';
  const real = (docMountFileLinks[method] as (...args: unknown[]) => Promise<unknown>).bind(docMountFileLinks);
  let calls = 0;
  const spy = jest.spyOn(docMountFileLinks, method).mockImplementation((async (...args: unknown[]) => {
    calls += 1;
    if (calls === 2) { await then(); throw new Error('the disk is full'); }
    return real(...args);
  }) as never);
  try {
    return await (act === 'move' ? moveFolder : copyFolder)({ mountPointId: w.vault, fromPath: 'Attic', destMountPointId: w.shelf, toPath: 'Attic' })
      .then(() => null, (error: Error) => error);
  } finally { spy.mockRestore(); }
}

describe('a folder\'s move into another store that stops part-way', () => {
  const three = ['Attic/a.md', 'Attic/b.md', 'Attic/c.md'];
  it('puts back what had gone from an archived character\'s vault', async () => {
    for (const path of three) await writeDatabaseDocument(w.vault, path, path);
    await mark();
    const error = await stopped('move', async () => undefined);
    expect(error?.message).toBe('the disk is full');
    expect(await attic(w.vault)).toEqual(three);
    expect(await attic(w.shelf)).toEqual([]);
  });

  it.each([['it leaves', () => w.vault], ['it goes to', () => w.shelf]] as const)('puts back what had gone when the store %s was frozen meanwhile', async (_which, which) => {
    for (const path of three) await writeDatabaseDocument(w.vault, path, path);
    const id = which();
    const error = await stopped('move', () => repos().docMountPoints.update(id, { enabled: false } as never));
    expect(error?.message).toBe('the disk is full');
    expect(await attic(w.vault)).toEqual(three);
    expect(await attic(w.shelf)).toEqual([]);
  });
});

describe('and what somebody has made of a file meanwhile', () => {
  const textOf = async (id: string, at: string) => (await readDatabaseDocument(id, at)).content;
  const freeze = (id: string) => repos().docMountPoints.update(id, { enabled: false } as never);
  const shelfPut = (text: string) => writeDatabaseDocument(w.shelf, 'Attic/a.md', text);
  beforeEach(async () => { for (const at of ['a', 'b', 'c']) await writeDatabaseDocument(w.vault, `Attic/${at}.md`, at); });

  it.each([
    ['edited, and the store it left frozen', () => shelfPut('My own words.'), () => freeze(w.vault)],
    ['edited, and the character it left archived', () => shelfPut('My own words.'), mark],
    ['captioned', async () => {
      const link = (await repos().docMountFileLinks.findByMountPointAndPath(w.shelf, 'Attic/a.md'))!;
      await repos().docMountFileLinks.updateDescription(link.id, link.fileId, 'My own words.');
    }, () => freeze(w.vault)],
    ['deleted for another of its name', async () => {
      await repos().docMountFileLinks.deleteWithGC((await repos().docMountFileLinks.findByMountPointAndPath(w.shelf, 'Attic/a.md'))!.id);
      await shelfPut('My own words.');
    }, () => freeze(w.vault)],
  ])('a moved file that was %s stays where it is, and the person is told', async (_what, change, shut) => {
    const error = await stopped('move', async () => { await change(); await shut(); });
    expect(await attic(w.vault)).toEqual(['Attic/b.md', 'Attic/c.md']);
    expect(await attic(w.shelf)).toEqual(['Attic/a.md']);
    const held = JSON.stringify(await repos().docMountFileLinks.findByMountPointAndPath(w.shelf, 'Attic/a.md')) + await textOf(w.shelf, 'Attic/a.md');
    expect(held).toContain('My own words.');
    expect(error?.message).toContain('Moved before the failure and not put back, because it changed meanwhile: "Attic/a.md".');
  });

  it('a file that was deleted where it had gone is named too', async () => {
    const error = await stopped('move', async () => repos().docMountFileLinks.deleteWithGC((await repos().docMountFileLinks.findByMountPointAndPath(w.shelf, 'Attic/a.md'))!.id));
    expect(error?.message).toContain('not put back, because it changed meanwhile: "Attic/a.md"');
  });

  it('one that cannot go back, its place being taken, is named', async () => {
    const error = await stopped('move', () => writeDatabaseDocument(w.vault, 'Attic/a.md', 'Another.'));
    expect(error?.message).toContain('Moved before the failure and not put back, because it could not be: "Attic/a.md".');
    expect([await textOf(w.vault, 'Attic/a.md'), await textOf(w.shelf, 'Attic/a.md')]).toEqual(['Another.', 'a']);
  });

  it('a copy that was edited in a store frozen since stays; one that was not goes', async () => {
    const error = await stopped('copy', async () => { await shelfPut('My own words.'); await freeze(w.shelf); });
    expect(await textOf(w.shelf, 'Attic/a.md')).toBe('My own words.');
    expect(error?.message).toContain('Copied before the failure and not removed, because it changed meanwhile: "Attic/a.md".');
    await repos().docMountPoints.update(w.shelf, { enabled: true } as never);
    await repos().docMountFileLinks.deleteWithGC((await repos().docMountFileLinks.findByMountPointAndPath(w.shelf, 'Attic/a.md'))!.id);
    await repos().docMountFolders.delete((await repos().docMountFolders.findByMountPointAndPath(w.shelf, 'Attic'))!.id);

    expect((await stopped('copy', () => freeze(w.shelf)))?.message).toBe('the disk is full');
    expect(await attic(w.shelf)).toEqual([]);
  });

  it('the copy of a file whose move from a folder on disk failed goes from a store frozen since, and stays if it was edited', async () => {
    const { id: loft, basePath } = await diskStore();
    const { docMountFileLinks } = repos();
    const real = docMountFileLinks.linkDocumentContent.bind(docMountFileLinks) as (...args: unknown[]) => Promise<unknown>;
    const tryMove = async (meanwhile: () => Promise<unknown>) => {
      await fs.writeFile(path.join(basePath, 'note.md'), 'A note.');
      const spy = jest.spyOn(docMountFileLinks, 'linkDocumentContent').mockImplementationOnce((async (...args: unknown[]) => {
        const written = await real(...args);
        // Saved again at the source: the move may not take it, and is undone.
        await fs.writeFile(path.join(basePath, 'note.md'), 'A newer note.');
        await meanwhile();
        return written;
      }) as never);
      try {
        return await moveFile({ sourceMountPointId: loft, sourcePath: 'note.md', destMountPointId: w.shelf, destPath: 'note.md' }).then(() => null, (error: Error) => error);
      } finally { spy.mockRestore(); }
    };
    expect((await tryMove(() => freeze(w.shelf)))?.message).toMatch(/was changed while it was being moved/);
    expect(await pathsIn(w.shelf)).not.toContain('note.md');
    await repos().docMountPoints.update(w.shelf, { enabled: true } as never);

    // Two files: the first has its copy, and somebody edits that while the second is copied.
    await fs.mkdir(path.join(basePath, 'Attic'));
    for (const at of ['a', 'b']) await fs.writeFile(path.join(basePath, 'Attic', `${at}.md`), at);
    await scanMountPoint((await repos().docMountPoints.findById(loft))!);
    let copies = 0;
    const spy = jest.spyOn(docMountFileLinks, 'linkDocumentContent').mockImplementation((async (...args: unknown[]) => {
      if ((args[0] as { content: string }).content !== 'b') { copies += 1; return real(...args); }
      await shelfPut('My own words.');
      await freeze(w.shelf);
      throw new Error('the disk is full');
    }) as never);
    let error: Error | null;
    try {
      error = await moveFolder({ mountPointId: loft, fromPath: 'Attic', destMountPointId: w.shelf, toPath: 'Attic' }).then(() => null, (thrown: Error) => thrown);
    } finally { spy.mockRestore(); }
    expect(copies).toBe(2);
    expect(error?.message).toContain('Copied before the failure and not removed, because it changed meanwhile: "Attic/a.md".');
    expect(await textOf(w.shelf, 'Attic/a.md')).toBe('My own words.');
    expect(await fs.readFile(path.join(basePath, 'Attic/a.md'), 'utf8')).toBe('a');
  });

  it('between two folders on disk the bytes say whether a file is what was moved', async () => {
    const [from, to] = [await diskStore(), await diskStore()];
    await fs.mkdir(path.join(from.basePath, 'Attic'));
    const { docMountFileLinks } = repos();
    const move = async (meanwhile: () => Promise<unknown>) => {
      for (const at of ['a', 'b']) await fs.writeFile(path.join(from.basePath, 'Attic', `${at}.md`), at);
      await scanMountPoint((await repos().docMountPoints.findById(from.id))!);
      const real = docMountFileLinks.moveLink.bind(docMountFileLinks);
      const spy = jest.spyOn(docMountFileLinks, 'moveLink').mockImplementationOnce(async (...args) => {
        const moved = await real(...args);
        await fs.rm(path.join(from.basePath, 'Attic/b.md'));
        await meanwhile();
        return moved;
      });
      try {
        return await moveFolder({ mountPointId: from.id, fromPath: 'Attic', destMountPointId: to.id, toPath: 'Attic' }).then(() => null, (error: Error) => error);
      } finally { spy.mockRestore(); }
    };
    expect((await move(() => freeze(from.id)))?.message).toMatch(/the store is frozen/);
    expect(await fs.readFile(path.join(from.basePath, 'Attic/a.md'), 'utf8')).toBe('a');
    await repos().docMountPoints.update(from.id, { enabled: true } as never);

    const error = await move(async () => { await fs.writeFile(path.join(to.basePath, 'Attic/a.md'), 'My own words.'); await freeze(from.id); });
    expect(error?.message).toContain('not put back, because it changed meanwhile: "Attic/a.md"');
    expect(await fs.readFile(path.join(to.basePath, 'Attic/a.md'), 'utf8')).toBe('My own words.');
    expect(await fs.readdir(path.join(from.basePath, 'Attic'))).toEqual([]);
  });
});

describe('the undo of a folder\'s move or copy brings nothing new, loses nothing, and says where each file is', () => {
  const freeze = (id: string) => repos().docMountPoints.update(id, { enabled: false } as never);
  const at = (id: string, where: string) => repos().docMountFileLinks.findByMountPointAndPath(id, where);
  const textOf = async (id: string, where: string) => (await readDatabaseDocument(id, where)).content;
  const nameOf = async (id: string) => (await repos().docMountPoints.findById(id))!.name;
  const subjectsOf = async (linkId: string) => (await repos().docMountLinkMeta.findSubjectsByLinkIdsOrThrow([linkId])).get(linkId) ?? [];
  const aTag = async () => (await repos().tags.create({ userId: SINGLE_USER_ID, name: `Fern ${++counter}`, nameLower: `fern ${counter}` } as never)).id;
  const project = async () => (await repos().projects.create({ userId: SINGLE_USER_ID, name: `Pier ${++counter}` } as never)).id;
  const rename = (id: string, from: string, to: string) => moveFile({ sourceMountPointId: id, sourcePath: from, destMountPointId: id, destPath: to });
  const failed = (work: Promise<unknown>) => work.then(() => null, (error: Error) => error);

  /** Two pictures in the vault, with the meta that an upload gives them. */
  const pictures = async () => {
    for (const name of ['a', 'b']) {
      const { linkId } = await storeMountFile({ mountPointId: w.vault, relativePath: `Attic/${name}.webp`, originalMimeType: 'image/webp', enqueueEmbedding: false, data: await sharp(await png()).webp().toBuffer() });
      await repos().docMountLinkMeta.upsertLinkMeta(linkId!, { meta: { category: 'IMAGE', source: 'UPLOADED', generationKey: `key-${name}`, tags: [w.id] } as never, subjects: [w.chatId] });
    }
  };
  const addTag = async (linkId: string, tagId: string) =>
    expect((await ask(image.POST, 'POST', `images/${linkId}?action=add-tag`, { id: linkId }, { tagType: 'THEME', tagId })).status).toBe(201);

  const SHUT = [['the character it left archived', () => mark()], ['the store it left frozen meanwhile', () => freeze(w.vault)]] as const;
  it.each(SHUT)('a moved picture that was tagged where it had gone stays there and is named, with %s', async (_which, shut) => {
    await pictures();
    const tagId = await aTag();
    const error = await stopped('move', async () => { await addTag((await at(w.shelf, 'Attic/a.webp'))!.id, tagId); await shut(); });
    expect(await attic(w.vault)).toEqual(['Attic/b.webp']);
    expect((await metaOf((await at(w.shelf, 'Attic/a.webp'))!.id)).tags).toContain(tagId);
    expect(contentsOf(w.vault)).not.toContain(tagId);
    expect(error?.message).toContain('Moved before the failure and not put back, because it changed meanwhile: "Attic/a.webp".');
  });

  const FILED: Record<string, (linkId: string) => Promise<unknown>> = {
    'filed in a project': async (linkId) => repos().docMountLinkMeta.addSubject(linkId, await project()),
    'taken off a tag': (linkId) => repos().docMountLinkMeta.removeTag(linkId, w.id),
    'given another record of how it was made': (linkId) => repos().docMountLinkMeta.upsertLinkMeta(linkId, { meta: { category: 'IMAGE', source: 'GENERATED', generationPrompt: 'A quay', tags: [w.id] } as never }),
    'hard-linked to another place': () => linkFile({ sourceMountPointId: w.shelf, sourcePath: 'Attic/a.webp', destMountPointId: w.shelf, destPath: 'again.webp' }),
    'given another date by a sync': (linkId) => repos().docMountFileLinks.setLinkTimestamps(linkId, { lastModified: '2025-05-05T00:00:00.000Z' }),
  };
  it.each(Object.entries(FILED))('so does one that was %s', async (_what, change) => {
    await pictures();
    const error = await stopped('move', async () => { await change((await at(w.shelf, 'Attic/a.webp'))!.id); await mark(); });
    expect(await attic(w.vault)).toEqual(['Attic/b.webp']);
    expect(error?.message).toContain('not put back, because it changed meanwhile: "Attic/a.webp"');
  });

  it('and one that nobody touched goes back with the tags, the subjects and the key it had', async () => {
    await pictures();
    await mark();
    const before = JSON.parse(contentsOf(w.vault));
    expect((await stopped('move', async () => undefined))?.message).toBe('the disk is full');
    const after = JSON.parse(contentsOf(w.vault));
    expect(after.slice(2)).toEqual(before.slice(2));
    expect(await attic(w.vault)).toEqual(['Attic/a.webp', 'Attic/b.webp']);
  });

  /** In place of the undo's own move of `a`, `then` happens, and the move follows at once. */
  const justBeforeTheUndo = async (then: () => Promise<unknown>) => {
    const { docMountFileLinks } = repos();
    const real = docMountFileLinks.moveLink.bind(docMountFileLinks);
    let calls = 0;
    const spy = jest.spyOn(docMountFileLinks, 'moveLink').mockImplementation(async (...args) => {
      calls += 1;
      if (calls === 2) throw new Error('the disk is full');
      if (calls === 3) await then();
      return real(...args);
    });
    try {
      return await failed(moveFolder({ mountPointId: w.vault, fromPath: 'Attic', destMountPointId: w.shelf, toPath: 'Attic' }));
    } finally { spy.mockRestore(); expect(calls).toBe(3); }
  };
  it.each([
    ['an edit', () => writeDatabaseDocument(w.shelf, 'Attic/a.md', 'My own words.')],
    ['a caption', async () => { const link = (await at(w.shelf, 'Attic/a.md'))!; await repos().docMountFileLinks.updateDescription(link.id, link.fileId, 'My own words.'); }],
    ['a filing', async () => repos().docMountLinkMeta.addSubject((await at(w.shelf, 'Attic/a.md'))!.id, await project())],
  ])('%s that lands just before the undo\'s transaction is seen inside it', async (_what, change) => {
    for (const name of ['a', 'b']) await writeDatabaseDocument(w.vault, `Attic/${name}.md`, name);
    await mark();
    const error = await justBeforeTheUndo(change);
    expect(await attic(w.vault)).toEqual(['Attic/b.md']);
    expect(await attic(w.shelf)).toEqual(['Attic/a.md']);
    expect(error?.message).toContain('not put back, because it changed meanwhile: "Attic/a.md"');
  });

  it('a copy that was tagged or filed stays and is named; its untouched neighbour goes', async () => {
    await pictures();
    const tagId = await aTag();
    const error = await stopped('copy', async () => addTag((await at(w.shelf, 'Attic/a.webp'))!.id, tagId));
    expect((await metaOf((await at(w.shelf, 'Attic/a.webp'))!.id)).tags).toContain(tagId);
    expect(error?.message).toContain('Copied before the failure and not removed, because it changed meanwhile: "Attic/a.webp".');
    await repos().docMountFileLinks.deleteWithGC((await at(w.shelf, 'Attic/a.webp'))!.id);
    await repos().docMountFolders.delete((await repos().docMountFolders.findByMountPointAndPath(w.shelf, 'Attic'))!.id);
    expect((await stopped('copy', async () => undefined))?.message).toBe('the disk is full');
    expect(await attic(w.shelf)).toEqual([]);
  });

  it('a file that was renamed where it had gone is named by the path it has now', async () => {
    for (const name of ['a', 'b']) await writeDatabaseDocument(w.vault, `Attic/${name}.md`, name);
    const moved = await stopped('move', () => rename(w.shelf, 'Attic/a.md', 'Attic/letter.md'));
    expect(moved?.message).toContain('"Attic/letter.md" (it was "Attic/a.md")');
    await rename(w.shelf, 'Attic/letter.md', 'old.md');
    await repos().docMountFolders.delete((await repos().docMountFolders.findByMountPointAndPath(w.shelf, 'Attic'))!.id);
    await repos().docMountFileLinks.deleteWithGC((await at(w.vault, 'Attic/b.md'))!.id);
    for (const name of ['a', 'b']) await writeDatabaseDocument(w.vault, `Attic/${name}.md`, name);

    const copied = await stopped('copy', () => rename(w.shelf, 'Attic/a.md', 'Attic/letter.md'));
    expect(copied?.message).toContain('Copied before the failure and not removed, because it changed meanwhile: "Attic/letter.md" (it was "Attic/a.md").');
    await repos().docMountFileLinks.deleteWithGC((await at(w.shelf, 'Attic/letter.md'))!.id);
    await repos().docMountFolders.delete((await repos().docMountFolders.findByMountPointAndPath(w.shelf, 'Attic'))!.id);

    // In a third store by now.
    const { id: loft } = await repos().docMountPoints.create({ ...(await repos().docMountPoints.findById(w.shelf))!, name: `Loft ${++counter}`, id: undefined } as never);
    const gone = await stopped('copy', () => moveFile({ sourceMountPointId: w.shelf, sourcePath: 'Attic/a.md', destMountPointId: loft, destPath: 'a.md' }));
    expect(gone?.message).toContain(`"a.md" (it was "Attic/a.md", and is in the document store "${await nameOf(loft)}")`);
    expect(gone?.message).not.toContain('Look in');
  });

  it('a copy that was deleted for another file with the same text is not that file, which stays', async () => {
    for (const name of ['a', 'b']) await writeDatabaseDocument(w.vault, `Attic/${name}.md`, name);
    await stopped('copy', async () => {
      await rename(w.shelf, 'Attic/a.md', 'Attic/letter.md');
      await writeDatabaseDocument(w.shelf, 'Attic/a.md', 'a');
    });
    expect(await attic(w.shelf)).toEqual(['Attic/a.md', 'Attic/letter.md']);
  });

  /** Two files in `Attic` of a folder on disk, and its move to `dest`; `then` happens once the first has gone. */
  const fromDisk = async (dest: string, act: 'move' | 'copy', then: (loft: { id: string; basePath: string }) => Promise<unknown>) => {
    const loft = await diskStore();
    await fs.mkdir(path.join(loft.basePath, 'Attic'));
    for (const name of ['a', 'b']) await fs.writeFile(path.join(loft.basePath, 'Attic', `${name}.md`), name);
    await scanMountPoint((await repos().docMountPoints.findById(loft.id))!);
    const { docMountFileLinks } = repos();
    const toDisk = (await repos().docMountPoints.findById(dest))!.mountType === 'filesystem';
    const method = !toDisk ? 'linkDocumentContent' : act === 'move' ? 'moveLink' : 'linkFilesystemFile';
    const real = (docMountFileLinks[method] as (...args: unknown[]) => Promise<unknown>).bind(docMountFileLinks);
    let calls = 0;
    const spy = jest.spyOn(docMountFileLinks, method).mockImplementation((async (...args: unknown[]) => {
      calls += 1;
      if (calls > 1 && !toDisk) { spy.mockImplementation(real as never); await then(loft); throw new Error('the disk is full'); }
      const answer = await real(...args);
      // The second file goes from the folder, and with it the rest of the act.
      if (calls === 1 && toDisk) { spy.mockImplementation(real as never); await fs.rm(path.join(loft.basePath, 'Attic/b.md')); hook = () => then(loft); }
      return answer;
    }) as never);
    let hook: (() => Promise<unknown>) | null = null;
    const { docMountPoints } = repos();
    const find = docMountPoints.findById.bind(docMountPoints);
    // The next question about the store is the second file's.
    const stores = jest.spyOn(docMountPoints, 'findById').mockImplementation(async (id) => {
      if (hook && id === loft.id) { const now = hook; hook = null; await now(); }
      return find(id);
    });
    try {
      return { loft, error: await failed((act === 'move' ? moveFolder : copyFolder)({ mountPointId: loft.id, fromPath: 'Attic', destMountPointId: dest, toPath: 'Attic' })) };
    } finally { spy.mockRestore(); stores.mockRestore(); }
  };

  it('a file moved between two folders on disk that was filed in a project meanwhile stays; so does a copy', async () => {
    for (const act of ['move', 'copy'] as const) {
      const to = await diskStore();
      const projectId = await project();
      const { loft, error } = await fromDisk(to.id, act, async (from) => {
        await repos().docMountLinkMeta.addSubject((await at(to.id, 'Attic/a.md'))!.id, projectId);
        await freeze(from.id);
      });
      expect(error?.message).toContain(`because it changed meanwhile: "Attic/a.md". Look in the document store "${await nameOf(to.id)}".`);
      expect(await subjectsOf((await at(to.id, 'Attic/a.md'))!.id)).toEqual([projectId]);
      expect(contentsOf(loft.id)).not.toContain(projectId);
      expect(await fs.readFile(path.join(to.basePath, 'Attic/a.md'), 'utf8')).toBe('a');
    }
  });

  it('an upload that a folder-backed store keeps in the database is asked inside the transaction too', async () => {
    const [from, to] = [await diskStore(), await diskStore()];
    for (const name of ['a', 'b']) {
      const data = await sharp(await png()).webp().toBuffer();
      await repos().docMountFileLinks.linkBlobContent({
        mountPointId: from.id, relativePath: `Attic/${name}.webp`, fileName: `${name}.webp`, folderId: null, originalFileName: `${name}.webp`,
        originalMimeType: 'image/webp', storedMimeType: 'image/webp', sha256: createHash('sha256').update(data).digest('hex'), data,
      } as never);
    }
    const { docMountFileLinks } = repos();
    const real = docMountFileLinks.moveLink.bind(docMountFileLinks);
    const projectId = await project();
    let calls = 0;
    const spy = jest.spyOn(docMountFileLinks, 'moveLink').mockImplementation(async (...args) => {
      calls += 1;
      if (calls === 2) { await freeze(from.id); throw new Error('the disk is full'); }
      if (calls === 3) await repos().docMountLinkMeta.addSubject((await at(to.id, 'Attic/a.webp'))!.id, projectId);
      return real(...args);
    });
    let error: Error | null;
    try { error = await failed(moveFolder({ mountPointId: from.id, fromPath: 'Attic', destMountPointId: to.id, toPath: 'Attic' })); } finally { spy.mockRestore(); }
    expect(calls).toBe(3);
    expect(error?.message).toContain('not put back, because it changed meanwhile: "Attic/a.webp"');
    expect(await attic(from.id)).toEqual(['Attic/b.webp']);
    expect(await attic(to.id)).toEqual(['Attic/a.webp']);
  });

  it('a copy made by a move from a folder on disk stays when it was filed, and is named where it is when it was renamed', async () => {
    const projectId = await project();
    const filed = await fromDisk(w.shelf, 'move', async () => repos().docMountLinkMeta.addSubject((await at(w.shelf, 'Attic/a.md'))!.id, projectId));
    expect(filed.error?.message).toContain('Copied before the failure and not removed, because it changed meanwhile: "Attic/a.md".');
    expect(await subjectsOf((await at(w.shelf, 'Attic/a.md'))!.id)).toEqual([projectId]);
    await rename(w.shelf, 'Attic/a.md', 'first.md');
    await repos().docMountFolders.delete((await repos().docMountFolders.findByMountPointAndPath(w.shelf, 'Attic'))!.id);

    const renamed = await fromDisk(w.shelf, 'move', () => rename(w.shelf, 'Attic/a.md', 'Attic/letter.md'));
    expect(renamed.error?.message).toContain('"Attic/letter.md" (it was "Attic/a.md")');
    expect(await textOf(w.shelf, 'Attic/letter.md')).toBe('a');
  });

  it.each(['move', 'copy'] as const)('a file on disk that another program renamed is found too (%s)', async (act) => {
    const to = await diskStore();
    const { error } = await fromDisk(to.id, act, () => fs.rename(path.join(to.basePath, 'Attic/a.md'), path.join(to.basePath, 'letter.md')));
    expect(error?.message).toContain('"letter.md" (it was "Attic/a.md")');
  });

  it('a file on disk that was given a second name meanwhile stays', async () => {
    const to = await diskStore();
    const { error } = await fromDisk(to.id, 'move', () => fs.link(path.join(to.basePath, 'Attic/a.md'), path.join(to.basePath, 'twin.md')));
    expect(error?.message).toContain('not put back, because it changed meanwhile: "Attic/a.md"');
  });

  it('a save that lands while a file on disk is put back is told of, with the file', async () => {
    const to = await diskStore();
    const disk = (jest.requireActual('fs') as typeof import('fs')).promises;
    const link = disk.link.bind(disk);
    let spy: jest.SpyInstance | undefined;
    const { loft, error } = await fromDisk(to.id, 'move', async (from) => {
      await freeze(from.id);
      spy = jest.spyOn(disk, 'link').mockImplementation(async (...names) => {
        if (String(names[0]).startsWith(to.basePath)) await fs.writeFile(names[0], 'My own words.');
        return link(...names);
      });
    }).finally(() => spy?.mockRestore());
    expect(spy).toBeDefined();
    expect(await fs.readFile(path.join(loft.basePath, 'Attic/a.md'), 'utf8')).toBe('My own words.');
    expect(error?.message).toContain(`Put back, and changed while it was being put back: "Attic/a.md" (in the document store "${await nameOf(loft.id)}").`);
    expect(error?.message).not.toContain('Look in');
  });

  it('when the store they went to was removed meanwhile, the sentence says where the files are', async () => {
    const to = await diskStore();
    const name = await nameOf(to.id);
    const { error } = await fromDisk(to.id, 'move', async () => expect((await ask(store.DELETE, 'DELETE', `mount-points/${to.id}`, { id: to.id })).status).toBe(200));
    expect(await fs.readFile(path.join(to.basePath, 'Attic/a.md'), 'utf8')).toBe('a');
    expect(error?.message).toContain(`"Attic/a.md". The document store "${name}" was removed meanwhile, and its folder on disk still holds it.`);
    expect(error?.message).not.toContain('Look in');
    expect(error?.message).not.toContain(to.basePath);

    for (const name of ['a', 'b']) await writeDatabaseDocument(w.vault, `Attic/${name}.md`, name);
    const shelf = await nameOf(w.shelf);
    const gone = await stopped('move', () => ask(store.DELETE, 'DELETE', `mount-points/${w.shelf}`, { id: w.shelf }));
    expect(gone?.message).toContain(`"Attic/a.md". The document store "${shelf}" was removed meanwhile, with everything in it.`);
  });
});

describe('a record that a job gave another name before the archive', () => {
  const userId = SINGLE_USER_ID;
  const FAMILIES: Record<string, () => Promise<() => Promise<unknown>>> = {
    'a garment': async () => {
      const own = () => resolveWardrobeLocation('character', w.id, repos());
      const { id } = await (await own())!.create({ id: randomUUID(), title: 'Green coat', types: ['top'], description: 'Green.' } as never);
      return async () => (await own())!.update(id, { title: 'Blue coat' });
    },
    'an object': async () => {
      const own = async () => (await resolveInventoryLocation('character', w.id, repos()))!;
      const { id } = await createInventoryItem(repos(), await own(), { title: 'Brass lamp', kind: 'item' } as never);
      return async () => updateInventoryItem(repos(), await own(), (await (await own()).findItem(id))!, { title: 'Tin lamp' } as never);
    },
    'an Atlas entry': async () => {
      const own = async () => (await resolveAtlasLocation('character', w.id, repos()))!;
      const { id } = await createAtlasEntry(await own(), { name: 'The old pier', content: 'Wet.' } as never);
      return async () => updateAtlasEntry(await own(), (await (await own()).findEntry(id))!, { name: 'The new pier' } as never);
    },
    'a disguise': async () => {
      const own = async () => (await resolveDisguiseLocation('character', w.id, repos()))!;
      const { id } = await createDisguise(await own(), { name: 'Captain Fogg' } as never);
      return async () => updateDisguise(await own(), (await (await own()).findDisguise(id))!, { name: 'Captain Mist' } as never);
    },
    'a scenario': async () => {
      const made = await repos().characters.addScenario(w.id, { title: 'The storm', content: 'Rain.' } as never);
      const { id } = made as { id: string };
      return () => repos().characters.updateScenario(w.id, id, { title: 'The calm' } as never);
    },
    'a system prompt': async () => {
      const made = await repos().characters.addSystemPrompt(w.id, { name: 'Plain', content: 'Speak plainly.', isDefault: true } as never);
      const { id } = made as { id: string };
      return () => repos().characters.updateSystemPrompt(w.id, id, { name: 'Ornate' } as never);
    },
  };
  const itemFiles = async () => (await pathsIn(w.vault)).filter((path) => /^(Wardrobe|Inventory|Atlas|Disguises|Scenarios|Prompts)\//.test(path));

  it.each(Object.entries(FAMILIES))('%s keeps its old file, and all it says', async (_family, make) => {
    const rename = await make();
    const before = await itemFiles();
    expect(before.length).toBeGreaterThan(0);
    const texts = async () => Promise.all((await itemFiles()).map(async (path) => (await readDatabaseDocument(w.vault, path)).content));
    const said = await texts();
    let changed = false;
    // The character's own prompts and scenarios are refused with the character: the turn is then not saved at all.
    await lateJob(async () => { await rename(); changed = true; }, mark).catch((error: Error) => expect(error.name).toBe('CharacterArchivedError'));
    expect(changed).toBe(true);
    expect(await itemFiles()).toEqual(before);
    expect(await texts()).toEqual(said);
  });

  it('a wardrobe that is still one file keeps it, when the files that were to take its place were not made', async () => {
    const coat = { id: randomUUID(), title: 'Green coat', types: ['top'], description: 'Green.', isDefault: false, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
    await writeDatabaseDocument(w.vault, 'wardrobe.json', JSON.stringify({ items: [coat] }));
    await lateJob(async () => {
      await (await resolveWardrobeLocation('character', w.id, repos()))!.create({ ...coat, id: randomUUID(), title: 'Tall hat' } as never);
    }, mark);
    expect(await pathsIn(w.vault)).toContain('wardrobe.json');
    expect(await itemFiles()).toEqual([]);
  });

  it('a garment moved to the wardrobe of everybody is there and not in the vault; one moved into the vault stays where it was', async () => {
    const own = async () => (await resolveWardrobeLocation('character', w.id, repos()))!;
    const general = async () => (await resolveWardrobeLocation('general', null, repos()))!;
    const out = await (await own()).create({ id: randomUUID(), title: `Cape ${counter}`, types: ['top'], description: 'Long.' } as never);
    const inTo = await (await general()).create({ id: randomUUID(), title: `Scarf ${counter}`, types: ['top'], description: 'Red.' } as never);
    await lateJob(async () => {
      const [mine, everybodys] = [{ scope: 'character', id: w.id }, { scope: 'general' }] as const;
      await transferWardrobeItem(repos(), userId, { action: 'move', itemId: out.id, source: mine, destination: everybodys });
      await transferWardrobeItem(repos(), userId, { action: 'move', itemId: inTo.id, source: everybodys, destination: mine });
    });
    const where = async (id: string) => [!!(await (await own()).findItem(id)), !!(await (await general()).findItem(id))];
    expect(await where(out.id)).toEqual([false, true]);
    expect(await where(inTo.id)).toEqual([false, true]);
  });
});

describe('a removal beside a picture that is in the vault', () => {
  it('a tag comes off, and a project lets go of it', async () => {
    const tag = await repos().tags.create({ userId: SINGLE_USER_ID, name: `Haze ${counter}`, nameLower: `haze ${counter}` } as never);
    const { id: projectId } = await repos().projects.create({ userId: SINGLE_USER_ID, name: `Harbour ${counter}` } as never);
    await repos().docMountLinkMeta.addTag(w.rollId, tag.id);
    await repos().docMountLinkMeta.addSubject(w.rollId, projectId);
    await archive();
    expect(await ask(image.POST, 'POST', `images/${w.rollId}?action=remove-tag`, { id: w.rollId }, { tagId: tag.id })).toMatchObject({ status: 200 });
    expect((await metaOf(w.rollId)).tags).not.toContain(tag.id);
    expect(await ask(project.DELETE, 'DELETE', `projects/${projectId}?action=remove-file`, { id: projectId }, { linkId: w.rollId })).toMatchObject({ status: 200 });
    expect((await repos().docMountLinkMeta.findSubjectsByLinkIdsOrThrow([w.rollId])).get(w.rollId) ?? []).not.toContain(projectId);
    // Adding one is something new.
    expect(await ask(image.POST, 'POST', `images/${w.rollId}?action=add-tag`, { id: w.rollId }, { tagType: 'THEME', tagId: tag.id })).toMatchObject({ status: 409, body: { storeShut: true } });
  });

  it('a portrait that is its own album copy stops being an old portrait', async () => {
    const link = (await repos().docMountFileLinks.findByIdWithContent(w.rollId))!;
    await repos().characters.update(w.id, { defaultImageId: null } as never);
    await moveFile({ sourceMountPointId: w.vault, sourcePath: link.relativePath, destMountPointId: w.vault, destPath: 'photos/roll.webp' });
    await mark();
    expect(await ask(roll.DELETE, 'DELETE', `characters/${w.id}/avatar-rolls/${w.rollId}`, { id: w.id, fileId: w.rollId })).toMatchObject({ status: 200 });
    expect((await metaOf(w.rollId)).generationKey).toBeNull();
    expect(await pathsIn(w.vault)).toContain('photos/roll.webp');
  });
});

it('a store that two characters point at takes nothing while either is archived, before the write and inside it', async () => {
  const other = await repos().characters.create({ userId: SINGLE_USER_ID, name: `Ottoline Marsh ${counter}` } as never);
  const point = (id: string, archivedAt: string | null) => getRawDatabase()!.prepare('UPDATE characters SET characterDocumentMountPointId = ?, archivedAt = ? WHERE id = ?').run(w.vault, archivedAt, id);
  const row = (await repos().docMountPoints.findById(w.vault))!;
  for (const [first, second] of [[w.id, other.id], [other.id, w.id]]) {
    point(first, '2026-01-02T00:00:00.000Z');
    point(second, null);
    expect((await archivedOwnerOf(row))?.id).toBe(first);
    expect([...archivedVaultsAmong([row])]).toEqual([w.vault]);
    await expect(writeDatabaseDocument(w.vault, 'note.md', 'New.')).rejects.toThrow(SAID);
  }
});

describe('what brings a vault back fills it', () => {
  it('a wake puts every file back; a vault that is frozen too stays shut until it is unfrozen', async () => {
    const before = await pathsIn(w.vault);
    expect(before).toContain('papers/letter.md');
    await archive();
    expect(await pathsIn(w.vault)).not.toContain('papers/letter.md');

    await repos().docMountPoints.update(w.vault, { enabled: false } as never);
    await expect(rehydrateCharacter(SINGLE_USER_ID, w.id)).rejects.toThrow(/the store is frozen/);
    await repos().docMountPoints.update(w.vault, { enabled: true } as never);

    const { warnings } = await rehydrateCharacter(SINGLE_USER_ID, w.id);
    expect(warnings).toEqual([]);
    expect(await pathsIn(w.vault)).toEqual(before);
    expect((await readDatabaseDocument(w.vault, 'papers/letter.md')).content).toMatch(/^A letter/);
    await repos().characters.update(w.id, { description: 'Keeps two lamps.' } as never);
  });

  it('a wake that could not be finished leaves the vault shut, and can be tried again', async () => {
    await archive();
    const { characters } = repos();
    const real = characters.update.bind(characters);
    const spy = jest.spyOn(characters, 'update').mockImplementationOnce(async () => { throw new Error('the disk is full'); });
    await expect(rehydrateCharacter(SINGLE_USER_ID, w.id)).rejects.toThrow('the disk is full');
    spy.mockImplementation(real as never);
    await expect(writeDatabaseDocument(w.vault, 'note.md', 'New.')).rejects.toThrow(SAID);
    spy.mockRestore();
    await rehydrateCharacter(SINGLE_USER_ID, w.id);
    await writeDatabaseDocument(w.vault, 'note.md', 'New.');
  });

  const options = { includeMemories: true, includeRelatedEntities: false, dates: 'kept' } as const;
  const exportOf = (type: 'characters' | 'document-stores', id: string) => assembleExportFromStream((async function* () {
    const selection = { type, scope: 'selected', selectedIds: [id], includeMemories: true } as const;
    for await (const record of streamExportRecords(selection as never)) yield JSON.parse(JSON.stringify(record));
  })() as never);

  it.each(['skip', 'overwrite'] as const)('an import of the vault as a store (%s) leaves it alone, and says why', async (conflictStrategy) => {
    const exported = await exportOf('document-stores', w.vault);
    await archive();
    const before = contentsOf(w.vault);
    const { warnings } = await executeImport(SINGLE_USER_ID, exported, { ...options, conflictStrategy });
    expect(contentsOf(w.vault)).toBe(before);
    expect(warnings.join(' ')).toMatch(/archived character/);

    await rehydrateCharacter(SINGLE_USER_ID, w.id);
    expect((await executeImport(SINGLE_USER_ID, exported, { ...options, conflictStrategy })).warnings.join(' ')).not.toMatch(/archived character/);
  });

  it('nor are its settings taken from a file that lists it as a folder', async () => {
    const exported = await exportOf('document-stores', w.vault);
    const [listed] = (exported.data as { mountPoints: Array<Record<string, unknown>> }).mountPoints;
    Object.assign(listed, { mountType: 'filesystem', basePath: '/srv/papers', includePatterns: ['*.changed'] });
    await archive();
    const before = await repos().docMountPoints.findById(w.vault);
    const { warnings } = await executeImport(SINGLE_USER_ID, exported, { ...options, conflictStrategy: 'overwrite' });
    expect(await repos().docMountPoints.findById(w.vault)).toEqual(before);
    expect(warnings.join(' ')).toMatch(/archived character/);
  });

  it('a store whose owner is archived while an import builds its new contents keeps the old ones', async () => {
    const exported = await exportOf('document-stores', w.vault);
    const create = repos().docMountPoints.create.bind(repos().docMountPoints);
    let before = '';
    const spy = jest.spyOn(repos().docMountPoints, 'create').mockImplementation(async (...args) => {
      const made = await create(...args);
      // Only the mark: the prune would change the files, which the swap sees already.
      getRawDatabase()!.prepare('UPDATE characters SET archivedAt = ? WHERE id = ?').run('2026-01-02T00:00:00.000Z', w.id);
      before = contentsOf(w.vault);
      return made;
    });
    let warnings: string[];
    try { ({ warnings } = await executeImport(SINGLE_USER_ID, exported, { ...options, conflictStrategy: 'overwrite' })); } finally { spy.mockRestore(); }
    expect(before).not.toBe('');
    expect(contentsOf(w.vault)).toBe(before);
    expect(warnings.join(' ')).toMatch(/archived character/);
  });

  it('an import of the character leaves it alone; one that makes the character brings the files', async () => {
    const exported = await exportOf('characters', w.id);
    await archive();
    const before = contentsOf(w.vault);
    await executeImport(SINGLE_USER_ID, exported, { ...options, conflictStrategy: 'skip' });
    await executeImport(SINGLE_USER_ID, exported, { ...options, conflictStrategy: 'overwrite' });
    expect(contentsOf(w.vault)).toBe(before);

    const { importedCharacterIds } = await executeImport(SINGLE_USER_ID, exported, { ...options, conflictStrategy: 'duplicate' });
    expect((await readDatabaseDocument(await vaultOf(importedCharacterIds[0]), 'papers/letter.md')).content).toMatch(/^A letter/);
  });

  it.each(['replace', 'new-account'] as const)('a restore (%s) brings the archived character back with the vault, still shut', async (mode) => {
    await archive();
    const before = await pathsIn(w.vault);
    const { zipPath } = await createBackup(SINGLE_USER_ID);
    try {
      if (mode === 'replace') await withJobsHeld(() => deleteUserData());
      const { warnings } = await restore(zipPath, { mode });
      expect(warnings.filter((warning) => warning.includes(w.name))).toEqual([]);
      const back = (await repos().characters.findAllRaw()).filter((row) => row.name.startsWith(w.name)).at(-1)!;
      expect(back.archivedAt).toBeTruthy();
      expect(await pathsIn(back.characterDocumentMountPointId!)).toEqual(before);
      await expect(writeDatabaseDocument(back.characterDocumentMountPointId!, 'note.md', 'New.')).rejects.toThrow(SAID);
    } finally {
      await fs.rm(zipPath, { force: true });
    }
  }, 240_000);
});

describe('whoever asks beforehand is told the same', () => {
  it('the store browser: nothing may be put in, and a file may be taken out', async () => {
    const shown = async () => (await ask(store.GET, 'GET', `mount-points/${w.vault}`, { id: w.vault })).body.mountPoint;
    const listed = async () => (await ask(stores.GET, 'GET', 'mount-points', {})).body.mountPoints.find((row: { id: string }) => row.id === w.vault);
    expect((await shown()).capabilities).toMatchObject({ canWrite: true });
    expect(await listed()).toMatchObject({ ownerArchived: false });
    await archive();
    expect(await shown()).toMatchObject({ ownerArchived: true, capabilities: { canWrite: false, canCreateFolder: false, canMoveIn: false, canDelete: true, canMoveOut: true } });
    expect(await listed()).toMatchObject({ ownerArchived: true });
  });

  it('a sync, a history, and the albums of a chat', async () => {
    const albums = async () => (await ask(chat.GET, 'GET', `chats/${w.chatId}?action=photo-albums`, { id: w.chatId })).body.albums.map((album: { mountPointId: string }) => album.mountPointId);
    expect(await albums()).toContain(w.vault);
    expect(await historyStoreRefusal(w.vault)).toBeNull();
    await archive();
    expect(await albums()).not.toContain(w.vault);
    expect(await historyStoreRefusal(w.vault)).toMatch(SAID);
    await expect(syncMountPoint((await repos().docMountPoints.findById(w.vault))!, { targetDir: instance.baseDir, direction: 'to-disk', dryRun: true } as never))
      .rejects.toMatchObject({ code: 'CHARACTER_ARCHIVED' });
  });

  it('a change of the character itself, as ever', async () => {
    await archive();
    expect((await ask(character.PUT, 'PUT', `characters/${w.id}`, { id: w.id }, { description: 'Changed.' })).status).toBe(409);
  });
});
