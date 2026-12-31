/**
 * What a document store that is switched off (refactor 5.1, S9.P32, #1507) does to
 * work that is more than one write: a save of several files, one of which is a hard
 * link into such a store, is made whole or not at all, by a person, a character
 * and a replayed job; what a job files beside a picture is asked about again; a
 * description nobody could keep is not paid for; a built-in store is adopted as it
 * is; and the copy of a deleted chat's summary goes once the vault is on again.
 */

jest.unmock('@/lib/auth/session');
jest.unmock('@/lib/file-storage/character-vault-bridge');
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: () => true, waitForReady: async () => true, areMigrationsComplete: () => true,
    isPepperResolved: () => true, getPhase: () => 'complete', getPepperState: () => 'resolved',
    getStructuralProblems: () => [], getStartupStop: () => null, addMigrationWarning: () => undefined,
  },
}));
jest.mock('@/lib/background-jobs/child/host-rpc-client', () => ({ callHost: jest.fn() }));
jest.mock('@/lib/services/markdown-render-html', () => ({}));
jest.mock('@/lib/chat/file-attachment-fallback', () => ({
  ...jest.requireActual('@/lib/chat/file-attachment-fallback'), generateImageDescription: jest.fn(),
}));
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));
jest.mock('@/lib/mount-index/db-store-events', () => ({
  ...jest.requireActual('@/lib/mount-index/db-store-events'), onDocumentWritten: jest.fn(),
}));

import '../../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import {
  __resetProxyCacheForTesting, flushPendingWrites, getChildRepositoriesProxy, runWithJobScope,
} from '@/lib/background-jobs/child/child-repositories-proxy';
import { applyWritesUnsafe } from '@/lib/background-jobs/host/job-dispatcher';
import { generateImageDescription } from '@/lib/chat/file-attachment-fallback';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { writeConversationSummaryToVaults } from '@/lib/file-storage/conversation-summary-vault-bridge';
import { guardBackdropStore } from '@/lib/file-storage/backdrop-store';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { executeImport } from '@/lib/import/quilltap-import-service';
import { getBuiltInStoreIdOrThrow } from '@/lib/instance-settings';
import { deleteInstanceSettingSync, readInstanceSettingTextSync, writeInstanceSettingTextSync } from '@/lib/instance-settings/raw-sync';
import { ensureBuiltInStores } from '@/lib/mount-index/built-in-stores';
import { listDatabaseFiles, readDatabaseDocument, writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { addInventoryItemImage, resolveInventoryItemHome } from '@/lib/inventory/item-images';
import { createInventoryItem, deleteInventoryItem, instantiate } from '@/lib/inventory/item-mutations';
import { resolveInventoryLocation } from '@/lib/inventory/location';
import { isStoreShut } from '@/lib/mount-index/file-op-error';
import { linkFile } from '@/lib/mount-index/file-ops';
import { updateStore } from '@/lib/mount-index/store-admin';
import { provideParentCaller } from '@/lib/process/parent-call';
import { getRepositories, provideChildRepositories, _resetRepositoriesForTesting } from '@/lib/repositories/factory';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';
import { createAtlasEntry, deleteAtlasEntry } from '@/lib/atlas/item-mutations';
import { resolveAtlasLocation } from '@/lib/atlas/location';
import { createDisguise, deleteDisguise } from '@/lib/disguises/item-mutations';
import { resolveDisguiseLocation } from '@/lib/disguises/location';
import { transferInventoryItem } from '@/lib/inventory/transfers';
import { resolveScenarioLocation, type StoreScenarioLocation } from '@/lib/scenarios/location';
import { fileItemsToFolder } from '@/lib/wardrobe/folder-filing';
import { transferWardrobeItem } from '@/lib/wardrobe/transfers';
import * as wardrobeItem from '@/server/routes/v1/characters/[id]/wardrobe/[itemId]/route';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import { addWardrobeItemImage, deleteWardrobeItemImage, listWardrobeItemImages, resolveWardrobeItemHome } from '@/lib/wardrobe/item-images';
import { resolveWardrobeLocation } from '@/lib/wardrobe/location';
import { toolErrorMessage } from '@/lib/tool-failure';

let instance: RealInstance;
let annex: string;
let counter = 0;
const repos = () => getRepositories();
const index = () => getRawMountIndexDatabase()!;
const describer = jest.mocked(generateImageDescription);

const makeStore = async (name: string, over: object = {}) => (await repos().docMountPoints.create({
  name, basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [],
  enabled: true, lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
  fileCount: 0, chunkCount: 0, totalSizeBytes: 0, ...over,
} as never)).id;
const switchOff = (store: string) => repos().docMountPoints.update(store, { enabled: false } as never);

/** The rows and texts of a store, and what is filed beside its files. */
const contentsOf = (store: string) => {
  const all = (sql: string) => index().prepare(sql).all(store);
  const ofLinks = 'IN (SELECT id FROM doc_mount_file_links WHERE mountPointId = ?)';
  return JSON.stringify({
    links: all('SELECT * FROM doc_mount_file_links WHERE mountPointId = ? ORDER BY id'),
    folders: all('SELECT * FROM doc_mount_folders WHERE mountPointId = ? ORDER BY id'),
    texts: all('SELECT * FROM doc_mount_documents WHERE fileId IN (SELECT fileId FROM doc_mount_file_links WHERE mountPointId = ?) ORDER BY id'),
    meta: all(`SELECT * FROM doc_mount_link_meta WHERE linkId ${ofLinks} ORDER BY linkId`),
    subjects: all(`SELECT * FROM doc_mount_link_subjects WHERE linkId ${ofLinks} ORDER BY linkId, subjectId`),
  });
};
const rowOf = (table: string, id: string) => getRawDatabase()!.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);

/** File a document of a store in the annex too. */
const linkIntoAnnex = (store: string, path: string) =>
  linkFile({ sourceMountPointId: store, sourcePath: path, destMountPointId: annex, destPath: `${counter}-${path.split('/').pop()}` });

/** Do `work` with a trigger on the index: something that happens in the middle of it. */
async function whileTrigger<T>(trigger: string, work: () => Promise<T>): Promise<T> {
  index().exec(`CREATE TEMP TRIGGER meanwhile ${trigger}`);
  try {
    return await work();
  } finally {
    index().exec('DROP TRIGGER meanwhile');
  }
}

/** What `work` throws; it must be the refusal of a store that takes no write. */
async function refusalOf(work: () => Promise<unknown>): Promise<string> {
  const error = await work().then(() => null, (thrown: unknown) => thrown);
  expect(isStoreShut(error)).toBe(true);
  return (error as Error).message;
}

function be(role: 'parent' | 'child') {
  if (role === 'child') process.env.QUILLTAP_JOB_CHILD = '1';
  else delete process.env.QUILLTAP_JOB_CHILD;
  _resetRepositoriesForTesting();
}

/** Run a turn in the job child, do `between`, then make its writes in the parent. */
async function turn(work: () => Promise<unknown>, between: () => Promise<unknown>) {
  be('child');
  let writes;
  try {
    writes = await runWithJobScope('job-turn', async () => { await work(); return flushPendingWrites(); });
  } finally {
    be('parent');
  }
  await between();
  await applyWritesUnsafe('job-turn', writes, 'AUTONOMOUS_ROOM_TURN', randomUUID());
  return writes;
}

const pictureIn = async (store: string, path = 'lamp.png') => {
  const data = Buffer.from(`a picture ${counter}`);
  return (await repos().docMountFileLinks.linkBlobContent({
    mountPointId: store, relativePath: path, fileName: path, folderId: null, originalFileName: path, normalizeImages: false,
    originalMimeType: 'image/png', storedMimeType: 'image/png', sha256: sha256OfBuffer(data), description: '', data,
    linkMeta: { meta: { category: 'IMAGE', source: 'UPLOADED', tags: [] }, subjects: [] },
  } as never)).link.id;
};

beforeAll(async () => {
  provideChildRepositories(getChildRepositoriesProxy);
  provideParentCaller(async () => { throw new Error('no call to the parent in these turns'); });
  instance = await startRealInstance('switched-off-store-all-or-nothing', { template: true });
  if (!(await repos().users.findById(SINGLE_USER_ID))) {
    await repos().users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
  await ensureBuiltInStores();
}, 240_000);

afterAll(async () => {
  delete process.env.QUILLTAP_JOB_CHILD;
  provideParentCaller(null);
  await instance?.stop();
});

beforeEach(async () => {
  counter += 1;
  __resetProxyCacheForTesting();
  be('parent');
  annex = await makeStore(`Annex ${counter}`);
  describer.mockReset();
  describer.mockResolvedValue({ type: 'image_description', imageDescription: 'A brass lamp in fog.' } as never);
});

describe('a save of several files, one of them a hard link into a store that is switched off', () => {
  const newProject = async () => {
    const { id } = await repos().projects.create({ name: `Survey ${counter}`, description: 'The bay.', instructions: 'Mind the tide.', color: '#111111' } as never);
    const store = (await repos().projects.findByIdRaw(id))!.officialMountPointId!;
    await linkIntoAnnex(store, 'instructions.md');
    return { id, store };
  };
  const change = { description: 'The whole coast.', instructions: 'Mind the rocks.', color: '#222222' } as never;

  it('a project: nothing is saved, and the message is true', async () => {
    const { id, store } = await newProject();
    await switchOff(annex);
    const before = [contentsOf(store), contentsOf(annex), rowOf('projects', id)];
    expect(await refusalOf(() => repos().projects.update(id, change))).toMatch(/Nothing was written\.$/);
    expect([contentsOf(store), contentsOf(annex), rowOf('projects', id)]).toEqual(before);
    // What does not touch the linked file is saved.
    await repos().projects.update(id, { description: 'The whole coast.' } as never);
    expect(await repos().projects.findById(id)).toMatchObject({ description: 'The whole coast.', instructions: 'Mind the tide.' });
  });

  it('a project changed by a job: refused at the tool', async () => {
    const { id } = await newProject();
    await switchOff(annex);
    let said = '';
    expect(await turn(async () => { said = await refusalOf(() => repos().projects.update(id, change)); }, async () => undefined)).toEqual([]);
    expect(said).toMatch(/Nothing was written/);
  });

  it('a project changed by a job, the other store switched off before the replay: nothing is saved', async () => {
    const { id, store } = await newProject();
    let before: unknown[] = [];
    const writes = await turn(() => repos().projects.update(id, change), async () => {
      await switchOff(annex);
      before = [contentsOf(store), contentsOf(annex), rowOf('projects', id)];
    });
    expect(writes).toHaveLength(1);
    expect([contentsOf(store), contentsOf(annex), rowOf('projects', id)]).toEqual(before);
  });

  it('a group', async () => {
    const { id } = await repos().groups.create({ name: `Guild ${counter}`, description: 'Lamplighters.', instructions: 'Be civil.' } as never);
    const store = (await repos().groups.findByIdRaw(id))!.officialMountPointId!;
    await linkIntoAnnex(store, 'instructions.md');
    await switchOff(annex);
    const before = [contentsOf(store), rowOf('groups', id)];
    await refusalOf(() => repos().groups.update(id, { description: 'Wreckers.', instructions: 'Be rude.' } as never));
    expect([contentsOf(store), rowOf('groups', id)]).toEqual(before);
  });

  const newCharacter = async () => {
    const { id } = await repos().characters.create({ userId: SINGLE_USER_ID, name: `Ottoline Marsh ${counter}`, description: 'Keeps the lamp.', personality: 'Brisk.' } as never);
    return { id, vault: (await repos().characters.findByIdRaw(id))!.characterDocumentMountPointId! };
  };

  it('a character: its fields, and the name in its row', async () => {
    const { id, vault } = await newCharacter();
    await linkIntoAnnex(vault, 'personality.md');
    await switchOff(annex);
    const before = [contentsOf(vault), rowOf('characters', id)];
    await refusalOf(() => repos().characters.update(id, { name: 'Another', description: 'Sells it.', personality: 'Slow.' } as never));
    expect([contentsOf(vault), rowOf('characters', id)]).toEqual(before);
  });

  it('a character\'s prompts, when the default passes from one to another', async () => {
    const { id, vault } = await newCharacter();
    const brisk = (await repos().characters.addSystemPrompt(id, { name: 'Brisk', content: 'Be brisk.', isDefault: true } as never))!;
    const slow = (await repos().characters.addSystemPrompt(id, { name: 'Slow', content: 'Be slow.', isDefault: false } as never))!;
    await linkIntoAnnex(vault, 'Prompts/Slow.md');
    await switchOff(annex);
    const before = contentsOf(vault);
    await refusalOf(() => repos().characters.updateSystemPrompt(id, slow.id, { isDefault: true } as never));
    await refusalOf(() => repos().characters.deleteSystemPrompt(id, brisk.id));
    expect(contentsOf(vault)).toBe(before);
  });

  it('a wardrobe item and its picture', async () => {
    const { id, vault } = await newCharacter();
    const location = (await resolveWardrobeLocation('character', id, repos()))!;
    const now = '2026-01-01T00:00:00.000Z';
    const coat = await location.create({
      id: randomUUID(), characterId: id, title: 'Coat', types: ['top'], componentItemIds: [], description: 'Green.', createdAt: now, updatedAt: now,
    } as never);
    const home = async () => (await resolveWardrobeItemHome(repos(), 'character', id, coat.id))!;
    const add = async (text: string) => addWardrobeItemImage(repos(), await home(), { userId: SINGLE_USER_ID, kind: 'uploaded', content: Buffer.from(text), contentType: 'image/svg+xml' });
    const first = await add('<svg xmlns="http://www.w3.org/2000/svg"/>');
    await linkIntoAnnex(vault, 'Wardrobe/Coat.md');
    await switchOff(annex);
    const before = contentsOf(vault);
    await refusalOf(() => add('<svg xmlns="http://www.w3.org/2000/svg" width="2"/>'));
    await refusalOf(async () => deleteWardrobeItemImage(repos(), await home(), first.linkId));
    expect(contentsOf(vault)).toBe(before);
    expect(await listWardrobeItemImages(repos(), coat.id)).toHaveLength(1);
  });

  it('an Inventory object and its picture, and an archetype deleted with its instances in two stores', async () => {
    const { id, vault } = await newCharacter();
    const general = (await resolveInventoryLocation('general', null, repos()))!;
    const own = (await resolveInventoryLocation('character', id, repos()))!;
    const lamp = await createInventoryItem(repos(), general, { title: `The lamp of the pier ${counter}`, kind: 'item', isArchetype: true } as never);
    await instantiate(repos(), general, lamp.id);
    const { record } = await instantiate(repos(), own, lamp.id);
    const file = (await listDatabaseFiles(vault, { folder: 'Inventory' })).find((entry) => entry.relativePath.endsWith('.json'))!;
    await linkIntoAnnex(vault, file.relativePath);
    await switchOff(annex);
    const before = [contentsOf(vault), contentsOf(general.mountPointId)];
    const svg = { userId: SINGLE_USER_ID, kind: 'uploaded' as const, content: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), contentType: 'image/svg+xml' };
    await refusalOf(async () => addInventoryItemImage(repos(), (await resolveInventoryItemHome(repos(), 'character', id, record.id))!, svg));
    await refusalOf(() => deleteInventoryItem(repos(), general, lamp, { force: true }));
    expect([contentsOf(vault), contentsOf(general.mountPointId)]).toEqual(before);
  });
});

describe('a garment that an outfit names, whose file is a hard link into a store that is switched off', () => {
  const at = '2026-01-01T00:00:00.000Z';
  const garment = (characterId: string, title: string, componentItemIds: string[] = []) => ({
    id: randomUUID(), characterId, title, types: ['top'], componentItemIds, description: 'Green.', createdAt: at, updatedAt: at,
  }) as never;
  /** A vault with a coat and an outfit of it, the outfit's file in the annex as well, the coat worn in a chat. */
  async function world() {
    const { id: characterId } = await repos().characters.create({ userId: SINGLE_USER_ID, name: `Ottoline Marsh ${counter}` } as never);
    const own = (await resolveWardrobeLocation('character', characterId, repos()))!;
    const general = (await resolveWardrobeLocation('general', null, repos(), { ensure: true }))!;
    const coat = await own.create(garment(characterId, `Coat ${counter}`));
    const outfit = await own.create(garment(characterId, `Storm dress ${counter}`, [coat.id]));
    await linkIntoAnnex(own.mountPointId, `Wardrobe/Storm dress ${counter}.md`);
    const chatId = (await repos().chats.create({ userId: SINGLE_USER_ID, title: 'The pier', participants: [], tags: [] } as never)).id;
    await repos().chats.setEquippedOutfit(chatId, characterId, { top: [coat.id], bottom: [], footwear: [], accessories: [] } as never);
    return { characterId, own, general, coat, outfit, chatId };
  }
  const worn = async (chatId: string, characterId: string) => (await repos().chats.getEquippedOutfit(chatId))![characterId].top;
  const deleteCoat = (characterId: string, itemId: string) => (wardrobeItem.DELETE as unknown as (request: Request, context: unknown) => Promise<Response>)(
    new Request(`http://localhost:3000/api/v1/characters/${characterId}/wardrobe/${itemId}`, { method: 'DELETE' }), { params: Promise.resolve({ id: characterId, itemId }) });

  it('is not deleted, and stays worn; both go once the store is on', async () => {
    const w = await world();
    await switchOff(annex);
    const before = contentsOf(w.own.mountPointId);
    expect((await deleteCoat(w.characterId, w.coat.id)).status).toBe(409);
    expect(contentsOf(w.own.mountPointId)).toBe(before);
    expect(await worn(w.chatId, w.characterId)).toEqual([w.coat.id]);
    await repos().docMountPoints.update(annex, { enabled: true } as never);
    expect((await deleteCoat(w.characterId, w.coat.id)).status).toBe(200);
    expect(await worn(w.chatId, w.characterId)).toEqual([]);
  });

  const move = (w: Awaited<ReturnType<typeof world>>) => transferWardrobeItem(repos(), SINGLE_USER_ID, {
    action: 'move', itemId: w.coat.id, source: { scope: 'character', id: w.characterId }, destination: { scope: 'general' },
  });

  it('is not moved to another tier; it is in one place, and moves once the store is on', async () => {
    const w = await world();
    await switchOff(annex);
    const before = [contentsOf(w.own.mountPointId), contentsOf(w.general.mountPointId)];
    expect(await refusalOf(() => move(w))).toMatch(/Nothing was written\.$/);
    expect([contentsOf(w.own.mountPointId), contentsOf(w.general.mountPointId)]).toEqual(before);
    await repos().docMountPoints.update(annex, { enabled: true } as never);
    await move(w);
    expect(await w.own.findItem(w.coat.id)).toBeNull();
    expect(await w.general.findItem(w.coat.id)).not.toBeNull();
  });

  it('is taken back when the store is switched off after the move had begun', async () => {
    const w = await world();
    await whileTrigger(`AFTER INSERT ON doc_mount_file_links WHEN NEW.mountPointId = '${w.general.mountPointId}' BEGIN UPDATE doc_mount_points SET enabled = 0 WHERE id = '${annex}'; END`,
      () => refusalOf(() => move(w)));
    expect(await w.own.findItem(w.coat.id)).not.toBeNull();
    expect(await w.general.findItem(w.coat.id)).toBeNull();
  });

  it('an outfit filed with copies of its pieces leaves no copy behind where it stands, and moves to a new file elsewhere', async () => {
    const w = await world();
    await switchOff(annex);
    const before = [contentsOf(w.own.mountPointId), contentsOf(annex)];
    const file = (folder: string) => fileItemsToFolder(repos(), SINGLE_USER_ID, w.own, { action: 'move', itemIds: [w.outfit.id], folder, components: 'copy' });
    await refusalOf(() => file(''));
    expect([contentsOf(w.own.mountPointId), contentsOf(annex)]).toEqual(before);
    expect((await file('Formal')).items[0].folder).toBe('Formal');
    expect(JSON.parse(contentsOf(annex)).texts).toEqual(JSON.parse(before[1]).texts);
  });
});

describe('a filing or a move that stops after something was made', () => {
  const at = '2026-01-01T00:00:00.000Z';
  const garment = (characterId: string, title: string, componentItemIds: string[] = []) => ({
    id: randomUUID(), characterId, title, types: ['top'], componentItemIds, description: 'Green.', createdAt: at, updatedAt: at,
  }) as never;
  async function world() {
    const { id } = await repos().characters.create({ userId: SINGLE_USER_ID, name: `Ottoline Marsh ${counter}` } as never);
    const own = (await resolveWardrobeLocation('character', id, repos()))!;
    const coat = await own.create(garment(id, 'Coat'));
    const outfits = [await own.create(garment(id, 'Storm dress', [coat.id])), await own.create(garment(id, 'Town dress', [coat.id]))];
    const file = () => fileItemsToFolder(repos(), SINGLE_USER_ID, own, { action: 'move', itemIds: outfits.map(({ id: outfit }) => outfit), folder: '', components: 'copy' });
    const titles = async () => (await own.readItems(true)).map(({ title }) => title).sort();
    const usesCopy = async () => (await own.readItems(true)).filter((item) => outfits.some(({ id: outfit }) => outfit === item.id) && !item.componentItemIds.includes(coat.id)).length;
    return { own, file, titles, usesCopy };
  }
  const off = (store: string) => `BEGIN UPDATE doc_mount_points SET enabled = 0 WHERE id = '${store}'; END`;
  const AS_IT_WAS = ['Coat', 'Storm dress', 'Town dress'];

  it('copies of the pieces are taken back when no outfit had been changed, and the message is true', async () => {
    const w = await world();
    await linkIntoAnnex(w.own.mountPointId, 'Wardrobe/Storm dress.md');
    const said = await whileTrigger(`AFTER INSERT ON doc_mount_file_links WHEN NEW.mountPointId = '${w.own.mountPointId}' ${off(annex)}`, () => refusalOf(w.file));
    expect(said).toMatch(/Nothing was written\.$/);
    expect(await w.titles()).toEqual(AS_IT_WAS);
    expect(await w.usesCopy()).toBe(0);
  });

  it('they stay when one of two outfits had been changed to use them, and the message says so', async () => {
    const w = await world();
    await linkIntoAnnex(w.own.mountPointId, 'Wardrobe/Town dress.md');
    // The text of the first outfit, once it names the copy.
    const said = await whileTrigger(`AFTER INSERT ON doc_mount_documents WHEN NEW.content LIKE '%Storm dress%' AND NEW.content LIKE '%coat-copy%' ${off(annex)}`, () => refusalOf(w.file));
    expect(said).toMatch(/Copies had been made by then and are still in the wardrobe; part of what was to use them may have been changed already\.$/);
    expect(said).not.toMatch(/Nothing was written/);
    expect(await w.titles()).toEqual(['Coat', 'Coat (copy)', 'Storm dress', 'Town dress']);
    expect(await w.usesCopy()).toBe(1);
  });

  it('they stay when the wardrobe itself is switched off, so that they cannot be removed, and the message says so', async () => {
    const w = await world();
    const said = await whileTrigger(`AFTER INSERT ON doc_mount_file_links WHEN NEW.mountPointId = '${w.own.mountPointId}' ${off(w.own.mountPointId)}`, () => refusalOf(w.file));
    expect(said).toMatch(/Copies had been made by then and are still in the wardrobe; nothing else was changed\.$/);
    expect(said).not.toMatch(/Nothing was written/);
    expect(await w.titles()).toEqual(['Coat', 'Coat (copy)', 'Storm dress', 'Town dress']);
    expect(await w.usesCopy()).toBe(0);
  });

  it('an object that could neither leave nor be taken back is said to be in both places', async () => {
    const { id } = await repos().characters.create({ userId: SINGLE_USER_ID, name: `Ottoline Marsh ${counter}` } as never);
    const own = (await resolveInventoryLocation('character', id, repos()))!;
    const general = (await resolveInventoryLocation('general', null, repos()))!;
    const lamp = await createInventoryItem(repos(), own, { title: `A brass lamp ${counter}`, kind: 'item' } as never);
    await createInventoryItem(repos(), own, { title: `A boat hook ${counter}`, kind: 'item' } as never);
    const names = await Promise.all([own, general].map(async ({ mountPointId }) => (await repos().docMountPoints.findById(mountPointId))!.name));
    try {
      const error = await whileTrigger(
        `AFTER INSERT ON doc_mount_file_links WHEN NEW.mountPointId = '${general.mountPointId}' BEGIN UPDATE doc_mount_points SET enabled = 0 WHERE id IN ('${own.mountPointId}', '${general.mountPointId}'); END`,
        () => transferInventoryItem(repos(), { action: 'move', source: own, destination: general, record: lamp, userId: SINGLE_USER_ID }).then(() => null, (thrown: Error) => thrown));
      expect(error!.message).toContain(`so the object is now in both "${names[0]}" and "${names[1]}".`);
      expect(error!.message).not.toMatch(/Nothing was written/);
      const told = toolErrorMessage(error);
      expect(told).toMatch(/the object is now in both places/);
      for (const name of names) expect(told).not.toContain(name);
      expect([(await own.findItem(lamp.id))?.id, (await general.findItem(lamp.id))?.id]).toEqual([lamp.id, lamp.id]);
    } finally {
      await repos().docMountPoints.update(general.mountPointId, { enabled: true } as never);
    }
  });

  it('an archetype whose delete stops after its instances were saved is told of in a sentence that agrees', async () => {
    const { id } = await repos().characters.create({ userId: SINGLE_USER_ID, name: `Ottoline Marsh ${counter}` } as never);
    const own = (await resolveInventoryLocation('character', id, repos()))!;
    const general = (await resolveInventoryLocation('general', null, repos()))!;
    const lamp = await createInventoryItem(repos(), general, { title: `The lamp of the pier ${counter}`, kind: 'item', isArchetype: true } as never);
    await instantiate(repos(), own, lamp.id);
    try {
      const said = await whileTrigger(`AFTER UPDATE ON doc_mount_file_links WHEN NEW.mountPointId = '${own.mountPointId}' ${off(general.mountPointId)}`,
        () => refusalOf(() => deleteInventoryItem(repos(), general, lamp, { force: true })));
      expect(said).toMatch(/: every instance of it was saved, and the rest was not\.$/);
    } finally {
      await repos().docMountPoints.update(general.mountPointId, { enabled: true } as never);
    }
  });
});

describe('the other families, one of whose files is a hard link into a store that is switched off', () => {
  /** The file of an item, by its id in the text. */
  const fileOf = async (store: string, folder: string, id: string) => {
    for (const { relativePath, kind } of await listDatabaseFiles(store, { folder })) {
      if (kind !== 'folder' && (await readDatabaseDocument(store, relativePath)).content.includes(id)) return relativePath;
    }
    throw new Error('no file');
  };

  it('a kit member: its delete rewrites the kit, and is refused whole; its move does not, and goes ahead', async () => {
    const { id } = await repos().characters.create({ userId: SINGLE_USER_ID, name: `Ottoline Marsh ${counter}` } as never);
    const own = (await resolveInventoryLocation('character', id, repos()))!;
    const make = (title: string, over: object = {}) => createInventoryItem(repos(), own, { title: `${title} ${counter}`, kind: 'item', ...over } as never);
    const [rope, hook] = [await make('A tarred rope'), await make('A boat hook')];
    const kit = await make('The bosun\'s bag', { kind: 'kit', itemIds: [rope.id, hook.id] });
    await linkIntoAnnex(own.mountPointId, await fileOf(own.mountPointId, 'Inventory', kit.id));
    await switchOff(annex);
    const before = [contentsOf(own.mountPointId), contentsOf(annex)];
    await refusalOf(() => deleteInventoryItem(repos(), own, rope));
    expect([contentsOf(own.mountPointId), contentsOf(annex)]).toEqual(before);
    const general = (await resolveInventoryLocation('general', null, repos()))!;
    await transferInventoryItem(repos(), { action: 'move', source: own, destination: general, record: rope, userId: SINGLE_USER_ID });
    expect([await own.findItem(rope.id), (await general.findItem(rope.id))?.id]).toEqual([null, rope.id]);
    expect(contentsOf(annex)).toBe(before[1]);
  });

  it('an Atlas entry and a disguise: no other file is rewritten, so both go', async () => {
    const { id } = await repos().characters.create({ userId: SINGLE_USER_ID, name: `Ottoline Marsh ${counter}` } as never);
    const atlas = (await resolveAtlasLocation('character', id, repos()))!;
    const disguises = (await resolveDisguiseLocation('character', id, repos()))!;
    const entries = [await createAtlasEntry(atlas, { name: 'The pier', kind: 'place' } as never), await createAtlasEntry(atlas, { name: 'The bay', kind: 'place' } as never)];
    const guises = [await createDisguise(disguises, { name: 'A sailor' } as never), await createDisguise(disguises, { name: 'A pilot' } as never)];
    await linkIntoAnnex(atlas.mountPointId, await fileOf(atlas.mountPointId, 'Atlas', entries[1].id));
    await linkIntoAnnex(atlas.mountPointId, await fileOf(atlas.mountPointId, 'Disguises', guises[1].id));
    await switchOff(annex);
    const before = contentsOf(annex);
    expect(await deleteAtlasEntry(repos(), atlas, entries[0])).toEqual({ deleted: true });
    expect(await deleteDisguise(repos(), disguises, guises[0])).toEqual({ deleted: true });
    expect([(await atlas.readEntries()).length, (await disguises.readDisguises()).length]).toEqual([1, 1]);
    expect(contentsOf(annex)).toBe(before);
  });
});

describe('the default scenario', () => {
  it('does not pass to another while the old one is a hard link into a store that is switched off', async () => {
    const { id } = await repos().projects.create({ name: `Survey ${counter}` } as never);
    const location = (await resolveScenarioLocation('project', id, repos(), { ensure: true })) as StoreScenarioLocation;
    const old = await location.create({ filename: 'Fog', name: 'Fog', body: 'Fog rolls in.', isDefault: true } as never);
    const next = await location.create({ filename: 'Sun', name: 'Sun', body: 'It clears.' } as never);
    await linkIntoAnnex(location.mountPointId, old.path);
    await switchOff(annex);
    const before = contentsOf(location.mountPointId);
    const ways = [
      () => location.update(next.path, { name: 'Sun', body: 'It clears at last.', isDefault: true } as never),
      () => location.create({ filename: 'Rain', name: 'Rain', body: 'It pours.', isDefault: true } as never),
      () => location.setDefault(next.path),
      () => location.setDefault(null),
    ];
    for (const way of ways) await refusalOf(way);
    expect(contentsOf(location.mountPointId)).toBe(before);
    await repos().docMountPoints.update(annex, { enabled: true } as never);
    await ways[0]();
    expect((await location.list()).scenarios.filter(({ rawIsDefault }) => rawIsDefault).map(({ path }) => path)).toEqual([next.path]);
  });
});

it('a save that is stopped between two of its files says what was saved', async () => {
  const { id } = await repos().projects.create({ name: `Survey ${counter}`, description: 'The bay.', instructions: 'Mind the tide.' } as never);
  const store = (await repos().projects.findByIdRaw(id))!.officialMountPointId!;
  await linkIntoAnnex(store, 'instructions.md');
  const { id: first } = (await repos().docMountFileLinks.findByMountPointAndPath(store, 'description.md'))!;
  const said = await whileTrigger(`AFTER UPDATE ON doc_mount_file_links WHEN NEW.id = '${first}' BEGIN UPDATE doc_mount_points SET enabled = 0 WHERE id = '${annex}'; END`,
    () => refusalOf(() => repos().projects.update(id, { description: 'The whole coast.', instructions: 'Mind the rocks.' } as never)));
  expect(said).toMatch(/description\.md was saved, and the rest was not\.$/);
  expect(said).not.toMatch(/Nothing was written/);
  expect(await repos().projects.findById(id)).toMatchObject({ description: 'The whole coast.', instructions: 'Mind the tide.' });
});

it('a tag and a subject that a job files are not written when the store was switched off before the replay', async () => {
  const linkId = await pictureIn(annex);
  const file = async () => {
    await repos().docMountLinkMeta.addTag(linkId, randomUUID());
    await repos().docMountLinkMeta.addSubject(linkId, randomUUID());
  };
  await turn(file, async () => undefined);
  let before = '';
  expect(await turn(file, async () => { await switchOff(annex); before = contentsOf(annex); })).toHaveLength(2);
  expect(JSON.parse(before).subjects).toHaveLength(1);
  expect(contentsOf(annex)).toBe(before);
});

describe('describe_image', () => {
  const ask = (uuid: string) => executeDocEditTool('describe_image', { uuid }, { userId: SINGLE_USER_ID, operatorOverride: true } as never) as Promise<{ success: boolean; error?: string }>;

  it('asks nobody when no copy could keep the description, and says why without the store\'s name', async () => {
    const linkId = await pictureIn(annex);
    await switchOff(annex);
    const answer = await ask(linkId);
    expect(answer).toMatchObject({ success: false, error: expect.stringMatching(/switched off/) });
    expect(answer.error).not.toContain('Annex');
    await ask(linkId);
    expect(describer).not.toHaveBeenCalled();
  });

  it('asks once when another copy can', async () => {
    const linkId = await pictureIn(annex);
    const shelf = await makeStore(`Shelf ${counter}`);
    const twin = await pictureIn(shelf);
    await switchOff(annex);
    expect(await ask(linkId)).toMatchObject({ success: true });
    expect(describer).toHaveBeenCalledTimes(1);
    expect((await repos().docMountFileLinks.findByIdWithContent(twin))!.description).toBe('A brass lamp in fog.');
  });
});

describe('the store of a story background', () => {
  it('is the one the picture would go to, for a project that names none of its own too', async () => {
    const { id } = await repos().projects.create({ name: `Survey ${counter}` } as never);
    getRawDatabase()!.prepare('UPDATE projects SET officialMountPointId = NULL WHERE id = ?').run(id);
    index().prepare('DELETE FROM project_doc_mount_links WHERE projectId = ?').run(id);
    await expect(guardBackdropStore(id, 'test')).rejects.toThrow(/nowhere to be kept, so none was painted/);
    const shelf = await makeStore(`Papers of the survey ${counter}`);
    await repos().projectDocMountLinks.link(id, shelf);
    await expect(guardBackdropStore(id, 'test')).resolves.toBeUndefined();
    await repos().docMountPoints.update(shelf, { conversionStatus: 'converting' } as never);
    await refusalOf(() => guardBackdropStore(id, 'test'));
  });
});

it('a built-in store that is switched off, has lost a folder and its pointer, is adopted as it is', async () => {
  const lantern = (await getBuiltInStoreIdOrThrow('lanternBackgroundsMountPointId'))!;
  index().prepare("DELETE FROM doc_mount_folders WHERE mountPointId = ? AND path = 'tool'").run(lantern);
  await switchOff(lantern);
  const before = contentsOf(lantern);
  deleteInstanceSettingSync('lanternBackgroundsMountPointId');
  try {
    expect(await ensureBuiltInStores()).toContainEqual({ pointer: 'lanternBackgroundsMountPointId', storeId: lantern, how: 'adopted' });
    expect(contentsOf(lantern)).toBe(before);
    expect((await ensureBuiltInStores()).map(({ how }) => how)).toEqual(['kept', 'kept', 'kept']);
  } finally {
    await repos().docMountPoints.update(lantern, { enabled: true } as never);
  }
});

describe('the copy of a chat\'s summary, in a vault that is switched off', () => {
  let characterId: string;
  let vault: string;
  const owed = () => JSON.parse(readInstanceSettingTextSync('summary_removals_owed_v1') ?? '[]') as Array<Array<string | null>>;
  const copies = async () => (await listDatabaseFiles(vault, { folder: 'Conversation Summaries' })).filter((file) => file.kind !== 'folder').map((file) => file.fileName);
  const makeChat = async (title: string) => {
    const at = '2026-01-01T00:00:00.000Z';
    return (await repos().chats.create({
      userId: SINGLE_USER_ID, title, tags: [],
      participants: [{ id: randomUUID(), type: 'CHARACTER', characterId, controlledBy: 'llm', status: 'active', displayOrder: 0, isActive: true, createdAt: at, updatedAt: at }],
    } as never)).id;
  };
  const summarise = (chatId: string, chatTitle: string, summary: string) => writeConversationSummaryToVaults({
    chatId, chatTitle, participantCharacterIds: [characterId], summary, messageCount: 4, updatedAt: '2026-01-02T00:00:00.000Z', createdAt: '2026-01-01T00:00:00.000Z',
  } as never);
  const switchOn = () => updateStore(vault, { enabled: true } as never);
  /** What is behind the answer has been done. */
  const settled = async (done: () => Promise<void>) => {
    for (let tries = 0; ; tries++) {
      try { return await done(); } catch (error) { if (tries > 80) throw error; await new Promise((resolve) => setTimeout(resolve, 25)); }
    }
  };

  beforeEach(async () => {
    characterId = (await repos().characters.create({ userId: SINGLE_USER_ID, name: `Ottoline Marsh ${counter}` } as never)).id;
    vault = (await repos().characters.findByIdRaw(characterId))!.characterDocumentMountPointId!;
    deleteInstanceSettingSync('summary_removals_owed_v1');
  });

  it('goes when the store is switched on after its chat was deleted; one of a chat that was never here stays', async () => {
    const chatId = await makeChat('The harbour');
    await summarise(chatId, 'The harbour', 'They spoke of tides.');
    await summarise(randomUUID(), 'Elsewhere', 'It came with the character.');
    await switchOff(vault);
    await repos().chats.delete(chatId);
    expect(await copies()).toEqual(expect.arrayContaining(['The harbour.md', 'Elsewhere.md']));
    expect(owed()).toEqual([[chatId, vault, expect.any(String)]]);
    await switchOn();
    await settled(async () => expect(await copies()).toEqual(['Elsewhere.md']));
    await settled(async () => expect(owed()).toEqual([]));
  });

  it('stays owed when another entry of the list is damaged', async () => {
    const chatId = await makeChat('The harbour');
    const sound = [randomUUID(), randomUUID(), null];
    writeInstanceSettingTextSync('summary_removals_owed_v1', JSON.stringify([sound, ['cut off'], 7]));
    await summarise(chatId, 'The harbour', 'They spoke of tides.');
    await switchOff(vault);
    await repos().chats.delete(chatId);
    expect(owed()).toEqual([sound, [chatId, vault, expect.any(String)]]);
  });

  it('is owed by no chat that has no copy there', async () => {
    const chatId = await makeChat('The harbour');
    await switchOff(vault);
    await repos().chats.delete(chatId);
    expect(owed()).toEqual([]);
  });

  it('goes at a start as well, and stays owed while the vault is off', async () => {
    const { settleOwedSummaryRemovals } = jest.requireActual<typeof import('@/lib/file-storage/conversation-summary-vault-bridge')>('@/lib/file-storage/conversation-summary-vault-bridge');
    const chatId = await makeChat('The harbour');
    await summarise(chatId, 'The harbour', 'They spoke of tides.');
    await switchOff(vault);
    await repos().chats.delete(chatId);
    await settleOwedSummaryRemovals();
    expect(owed()).toHaveLength(1);
    await repos().docMountPoints.update(vault, { enabled: true } as never);
    await settleOwedSummaryRemovals();
    expect([await copies(), owed()]).toEqual([[], []]);
  });

  it('a summary written since takes the place of the copy that was to go, and stays', async () => {
    const { removeConversationSummariesFromVaults, settleOwedSummaryRemovals } = jest.requireActual<typeof import('@/lib/file-storage/conversation-summary-vault-bridge')>('@/lib/file-storage/conversation-summary-vault-bridge');
    const chatId = await makeChat('The harbour');
    await summarise(chatId, 'The harbour', 'They spoke of tides.');
    await switchOff(vault);
    await removeConversationSummariesFromVaults({ chatId, participantCharacterIds: [characterId] });
    expect(owed()).toHaveLength(1);
    await repos().docMountPoints.update(vault, { enabled: true } as never);
    await summarise(chatId, 'The harbour', 'They spoke of lamps.');
    expect(owed()).toEqual([]);
    await settleOwedSummaryRemovals();
    expect(await copies()).toEqual(['The harbour.md']);
  });

  it('that could not be removed when a new one was written is owed alone: the new one stays', async () => {
    const { removeConversationSummariesFromVaults, settleOwedSummaryRemovals } = jest.requireActual<typeof import('@/lib/file-storage/conversation-summary-vault-bridge')>('@/lib/file-storage/conversation-summary-vault-bridge');
    const chatId = await makeChat('The harbour');
    await summarise(chatId, 'The harbour', 'They spoke of tides.');
    const { id: old } = (await listDatabaseFiles(vault, { folder: 'Conversation Summaries' })).find((file) => file.kind !== 'folder')!;
    await switchOff(vault);
    await removeConversationSummariesFromVaults({ chatId, participantCharacterIds: [characterId] });
    await repos().docMountPoints.update(vault, { enabled: true } as never);
    await whileTrigger(`BEFORE DELETE ON doc_mount_file_links WHEN OLD.id = '${old}' BEGIN SELECT RAISE(ABORT, 'held'); END`,
      () => summarise(chatId, 'The lighthouse', 'They spoke of lamps.'));
    expect((await copies()).sort()).toEqual(['The harbour.md', 'The lighthouse.md']);
    await settleOwedSummaryRemovals();
    expect([await copies(), owed()]).toEqual([['The lighthouse.md'], []]);
  });
});

describe('an import, and the switch of a store', () => {
  const exported = async (store: string): Promise<any> => assembleExportFromStream((async function* () {
    const selection = { type: 'document-stores', scope: 'selected', selectedIds: [store], includeMemories: false } as never;
    for await (const record of streamExportRecords(selection)) yield JSON.parse(JSON.stringify(record));
  })() as never);
  const bring = (file: unknown, conflictStrategy: string) =>
    executeImport(SINGLE_USER_ID, file as never, { conflictStrategy, includeMemories: false, includeRelatedEntities: false } as never);
  const OFF = /"Annex \d+[^"]*" was switched off where it was exported, so it is switched off here/;

  beforeEach(() => writeDatabaseDocument(annex, 'tides.md', 'The tide is in.'));

  it('says so when it brings a store in switched off, new or in the place of one here', async () => {
    const file = await exported(annex);
    expect((await bring(file, 'duplicate')).warnings.join(' ')).not.toMatch(OFF);
    file.data.mountPoints[0].enabled = false;
    expect((await bring(file, 'duplicate')).warnings.join(' ')).toMatch(OFF);
    expect((await bring(file, 'overwrite')).warnings.join(' ')).toMatch(OFF);
    expect((await repos().docMountPoints.findById(annex))!.enabled).toBe(false);
  });

  it('that overwrites a character gives its vault the switch of the file, on as well', async () => {
    const { id } = await repos().characters.create({ userId: SINGLE_USER_ID, name: `Ottoline Marsh ${counter}`, description: 'Keeps the lamp.' } as never);
    const vault = (await repos().characters.findByIdRaw(id))!.characterDocumentMountPointId!;
    const file = await assembleExportFromStream((async function* () {
      const selection = { type: 'characters', scope: 'selected', selectedIds: [id], includeMemories: false } as never;
      for await (const record of streamExportRecords(selection)) yield JSON.parse(JSON.stringify(record));
    })() as never);
    await switchOff(vault);
    await bring(file, 'overwrite');
    expect((await repos().docMountPoints.findById(vault))!.enabled).toBe(true);
  });

  it('that overwrites a store gives it the switch of the file, on as well', async () => {
    const file = await exported(annex);
    await writeDatabaseDocument(annex, 'tides.md', 'The tide is out.');
    await switchOff(annex);
    await bring(file, 'overwrite');
    expect((await repos().docMountPoints.findById(annex))!.enabled).toBe(true);
    expect(contentsOf(annex)).toContain('The tide is in.');
  });
});
