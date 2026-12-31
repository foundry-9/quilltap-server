/**
 * An item's file goes first, and what names it only after (refactor 5.1, S11.P9,
 * L214 and L215), on real stores.
 *
 * A garment, an Inventory object, an Atlas entry or a disguise whose file could not
 * be removed is not answered as deleted, and what names it (a chat's worn slots, the
 * wear ledger, a kit, an outfit, an archetype's instances) is as it was. The file is
 * held by a trigger, so the failure is the database's own, at the delete of the row.
 */

jest.unmock('@/lib/auth/session');
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: () => true, waitForReady: async () => true, areMigrationsComplete: () => true,
    isPepperResolved: () => true, getPhase: () => 'complete', getPepperState: () => 'resolved',
    getStructuralProblems: () => [], getStartupStop: () => null, addMigrationWarning: () => undefined,
  },
}));
jest.mock('@/lib/services/markdown-render-html', () => ({}));
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));
jest.mock('@/lib/mount-index/db-store-events', () => ({
  ...jest.requireActual('@/lib/mount-index/db-store-events'), onDocumentWritten: jest.fn(),
}));

// The look for an archetype, which a test can run something behind.
jest.mock('@/lib/inventory/dependents', () => {
  const actual = jest.requireActual('@/lib/inventory/dependents');
  return { ...actual, findRecordsAnywhere: jest.fn(actual.findRecordsAnywhere) };
});

import '../../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';

import { whileReadsFail } from '../../../helpers/failing-reads';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { createAtlasEntry, deleteAtlasEntry } from '@/lib/atlas/item-mutations';
import { resolveAtlasLocation } from '@/lib/atlas/location';
import { createDisguise, deleteDisguise } from '@/lib/disguises/item-mutations';
import { resolveDisguiseLocation } from '@/lib/disguises/location';
import { findRecordsAnywhere } from '@/lib/inventory/dependents';
import { inventoryChangeContext } from '@/lib/inventory/equip-effects';
import { giveInventoryItem } from '@/lib/inventory/give';
import { createInventoryItem, deleteInventoryItem, detach, instantiate } from '@/lib/inventory/item-mutations';
import { resolveInventoryLocation } from '@/lib/inventory/location';
import { serializeInventoryRecord } from '@/lib/inventory/vault-writes';
import { transferInventoryItem } from '@/lib/inventory/transfers';
import { ensureBuiltInStores } from '@/lib/mount-index/built-in-stores';
import { deleteDatabaseDocument, listDatabaseFiles, readDatabaseDocument, writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { isStoreShut } from '@/lib/mount-index/file-op-error';
import { getRepositories } from '@/lib/repositories/factory';
import { executeInventoryGiveTool } from '@/lib/tools/handlers/inventory-give-handler';
import { resolveWardrobeLocation } from '@/lib/wardrobe/location';
import { transferWardrobeItem } from '@/lib/wardrobe/transfers';
import * as inventoryItem from '@/server/routes/v1/characters/[id]/inventory/[itemId]/route';
import * as wardrobeItem from '@/server/routes/v1/characters/[id]/wardrobe/[itemId]/route';

let instance: RealInstance;
let characterId: string;
const repos = () => getRepositories();
const index = () => getRawMountIndexDatabase()!;

type Handler = (request: Request, context: unknown) => Promise<Response>;
const call = (handler: unknown, method: string, itemId: string, body?: unknown) => (handler as Handler)(
  new Request(`http://localhost:3000/api/v1/characters/${characterId}/item/${itemId}`, {
    method, ...(body !== undefined && { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
  }),
  { params: Promise.resolve({ id: characterId, itemId }) },
);

/** Do `work` with a trigger on the index: something that happens, or fails, in the middle of it. */
async function whileTrigger<T>(trigger: string, work: () => Promise<T>): Promise<T> {
  index().exec(`CREATE TEMP TRIGGER meanwhile ${trigger}`);
  try {
    return await work();
  } finally {
    index().exec('DROP TRIGGER meanwhile');
  }
}
/** The files whose path has this in it cannot be removed. */
const whileHeld = <T>(name: string, work: () => Promise<T>) => whileTrigger(
  `BEFORE DELETE ON doc_mount_file_links WHEN OLD.relativePath LIKE '%${name}%' BEGIN SELECT RAISE(ABORT, 'the file is held'); END`, work);
const thrown = (work: Promise<unknown>) => work.then(() => null, (error: unknown) => error as Error);

const newChat = async () => (await repos().chats.create({ userId: SINGLE_USER_ID, title: 'The pier', participants: [], tags: [] } as never)).id;

beforeAll(async () => {
  instance = await startRealInstance('item-delete-failed', { template: true });
  if (!(await repos().users.findById(SINGLE_USER_ID))) {
    await repos().users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
  await ensureBuiltInStores();
}, 240_000);
afterAll(() => instance?.stop());
beforeEach(async () => {
  characterId = (await repos().characters.create({ userId: SINGLE_USER_ID, name: `Ottoline Marsh ${randomUUID()}` } as never)).id;
});

describe('a garment', () => {
  const at = '2026-01-01T00:00:00.000Z';
  const garment = (title: string, componentItemIds: string[] = []) => ({
    id: randomUUID(), characterId, title, types: ['top'], componentItemIds, description: 'Green.', createdAt: at, updatedAt: at,
  }) as never;

  /** A coat and an outfit of it, the coat worn in a chat and counted. */
  async function world() {
    const own = (await resolveWardrobeLocation('character', characterId, repos()))!;
    const coat = await own.create(garment('Oilskin'));
    const outfit = await own.create(garment('Storm dress', [coat.id]));
    const chatId = await newChat();
    await repos().wardrobeWear.commitEquippedOutfit({
      chatId, characterId, source: 'ui', nextSlots: { top: [coat.id], bottom: [], footwear: [], accessories: [] } as never,
    });
    const named = async () => ({
      worn: (await repos().chats.getEquippedOutfit(chatId))![characterId].top,
      wears: (await repos().wardrobeWear.findSummaries([coat.id])).get(coat.id)!.wearCount,
      pieces: (await own.findItem(outfit.id))!.componentItemIds,
      there: (await own.findItem(coat.id)) !== null,
    });
    return { own, coat, named };
  }

  it('whose file could not be deleted is not reported as deleted, and stays worn, counted and in its outfit', async () => {
    const { coat, named } = await world();
    const before = await named();
    expect(before).toEqual({ worn: [coat.id], wears: 1, pieces: [coat.id], there: true });

    const refused = await whileHeld('Oilskin', () => call(wardrobeItem.DELETE, 'DELETE', coat.id));
    expect(refused.status).toBe(500);
    expect(await named()).toEqual(before);

    expect((await call(wardrobeItem.DELETE, 'DELETE', coat.id)).status).toBe(200);
    expect(await named()).toMatchObject({ worn: [], wears: 0, there: false });
  });

  it('that is gone while a chat could not be read is deleted all the same', async () => {
    const { coat, named } = await world();
    const { result, hits } = await whileReadsFail(getRawDatabase()!, (sql) => /"equippedOutfit" LIKE/i.test(sql),
      () => call(wardrobeItem.DELETE, 'DELETE', coat.id));
    expect(hits).toBeGreaterThan(0);
    expect(result!.status).toBe(200);
    expect(await named()).toMatchObject({ worn: [coat.id], wears: 0, there: false });
  });
});

describe('a file in the same store that is a copy of an item, id and all', () => {
  const at = '2026-01-01T00:00:00.000Z';
  const garment = (title: string, folder = '') => ({
    id: randomUUID(), characterId, title, folder, types: ['top'], componentItemIds: [], description: 'Green.', createdAt: at, updatedAt: at,
  }) as never;
  const wardrobe = async () => (await resolveWardrobeLocation('character', characterId, repos()))!;
  const filesIn = async (store: string, folder: string) => (await listDatabaseFiles(store, { folder }))
    .filter(({ kind }) => kind !== 'folder').map(({ relativePath }) => relativePath).sort();
  const copy = async (store: string, from: string, to: string) =>
    writeDatabaseDocument(store, to, (await readDatabaseDocument(store, from)).content);

  /** Every file of the folders, with its text. */
  const textsIn = async (...folders: Array<[store: string, folder: string]>) => {
    const out: Record<string, string> = {};
    for (const [store, folder] of folders) for (const path of await filesIn(store, folder)) out[`${store}/${path}`] = (await readDatabaseDocument(store, path)).content;
    return out;
  };
  const OILSKIN_REFUSED = '"Wardrobe/Oilskin.md" has the same ID as another file in the same document store: "Wardrobe/Old/Oilskin.md". '
    + 'Nothing was deleted or moved. In the Scriptorium, remove the other file or give it an ID of its own, then try again.';

  it('a garment is not deleted while there is one, and stays worn; it is, once the copy is gone', async () => {
    const own = await wardrobe();
    const coat = await own.create(garment('Oilskin'));
    const chatId = await newChat();
    await repos().chats.setEquippedOutfit(chatId, characterId, { top: [coat.id], bottom: [], footwear: [], accessories: [] } as never);
    const worn = async () => (await repos().chats.getEquippedOutfit(chatId))![characterId].top;
    await copy(own.mountPointId, 'Wardrobe/Oilskin.md', 'Wardrobe/Old/Oilskin.md');
    const before = await textsIn([own.mountPointId, 'Wardrobe']);

    const refused = await call(wardrobeItem.DELETE, 'DELETE', coat.id);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: OILSKIN_REFUSED, details: { code: 'ID_SHARED' } });
    expect(await textsIn([own.mountPointId, 'Wardrobe'])).toEqual(before);
    expect(await worn()).toEqual([coat.id]);

    await deleteDatabaseDocument(own.mountPointId, 'Wardrobe/Old/Oilskin.md');
    expect((await call(wardrobeItem.DELETE, 'DELETE', coat.id)).status).toBe(200);
    expect(await worn()).toEqual([]);
  });

  it('a delete that is refused writes no other garment over the item', async () => {
    const own = await wardrobe();
    const coat = await own.create(garment('Coat'));
    await copy(own.mountPointId, 'Wardrobe/Coat.md', 'Wardrobe/Zed/Coat.md');
    const zed = (await readDatabaseDocument(own.mountPointId, 'Wardrobe/Zed/Coat.md')).content;
    await writeDatabaseDocument(own.mountPointId, 'Wardrobe/Zed/Coat.md', zed.replace('Green.', 'Red.'));
    await writeDatabaseDocument(own.mountPointId, 'Wardrobe/foo.md', zed.replace(coat.id, randomUUID()));
    const before = await textsIn([own.mountPointId, 'Wardrobe']);
    expect(Object.keys(before)).toHaveLength(3);
    // The copy is held as well: a delete that began would stop at it.
    expect((await whileHeld('Zed/Coat', () => call(wardrobeItem.DELETE, 'DELETE', coat.id))).status).toBe(409);
    expect(await textsIn([own.mountPointId, 'Wardrobe'])).toEqual(before);
  });

  it('fifty of them are one refusal, which names five and counts the rest', async () => {
    const own = await wardrobe();
    const coat = await own.create(garment('Oilskin'));
    for (let i = 0; i < 50; i += 1) await copy(own.mountPointId, 'Wardrobe/Oilskin.md', `Wardrobe/Old ${String(i).padStart(2, '0')}/Oilskin.md`);
    const { error } = await (await call(wardrobeItem.DELETE, 'DELETE', coat.id)).json();
    expect(error).toBe('"Wardrobe/Oilskin.md" has the same ID as 50 other files in the same document store: "Wardrobe/Old 00/Oilskin.md", "Wardrobe/Old 01/Oilskin.md", "Wardrobe/Old 02/Oilskin.md", "Wardrobe/Old 03/Oilskin.md", "Wardrobe/Old 04/Oilskin.md" and 45 more. '
      + 'Nothing was deleted or moved. In the Scriptorium, remove the other files or give each an ID of its own, then try again.');
    expect(await filesIn(own.mountPointId, 'Wardrobe')).toHaveLength(51);
  });

  it('a garment is deleted though a copy of another has its name, and that other and its copy stay', async () => {
    const own = await wardrobe();
    const [first, second] = [await own.create(garment('Coat', 'A')), await own.create(garment('Coat', 'B'))];
    await copy(own.mountPointId, 'Wardrobe/A/Coat.md', 'Wardrobe/Old/Coat.md');
    expect((await call(wardrobeItem.DELETE, 'DELETE', second.id)).status).toBe(200);
    expect(await own.findItem(second.id)).toBeNull();
    expect((await own.findItem(first.id))?.id).toBe(first.id);
    expect(await filesIn(own.mountPointId, 'Wardrobe')).toEqual(['Wardrobe/A/Coat.md', 'Wardrobe/Old/Coat.md']);
  });

  it('a garment is not moved while there is one, nor with an outfit it is part of', async () => {
    const own = await wardrobe();
    const general = (await resolveWardrobeLocation('general', null, repos(), { ensure: true }))!;
    const coat = await own.create(garment(`Oilskin ${characterId}`));
    const dress = await own.create({ ...(garment('Storm dress') as object), componentItemIds: [coat.id] } as never);
    await copy(own.mountPointId, `Wardrobe/Oilskin ${characterId}.md`, `Wardrobe/Old/Oilskin ${characterId}.md`);
    const everything = () => textsIn([own.mountPointId, 'Wardrobe'], [general.mountPointId, 'Wardrobe']);
    const before = await everything();
    for (const [itemId, components] of [[coat.id, 'none'], [dress.id, 'move']] as const) {
      const error = await thrown(transferWardrobeItem(repos(), SINGLE_USER_ID, {
        action: 'move', itemId, components, source: { scope: 'character', id: characterId }, destination: { scope: 'general' },
      }));
      expect(error).toMatchObject({ code: 'ID_SHARED', status: 409 });
      expect(await everything()).toEqual(before);
    }
  });

  it('a character that gives such an object away is told without a path or a store', async () => {
    const own = (await resolveInventoryLocation('character', characterId, repos()))!;
    const ring = await createInventoryItem(repos(), own, { title: 'A signet ring', kind: 'item' } as never);
    await copy(own.mountPointId, 'Inventory/A signet ring.json', 'Inventory/Old/A signet ring.json');
    const receiver = await repos().characters.create({ userId: SINGLE_USER_ID, name: `Basil Fenn ${randomUUID()}` } as never);
    const chat = await repos().chats.create({
      userId: SINGLE_USER_ID, title: 'The pier', tags: [],
      participants: [characterId, receiver.id].map((id, displayOrder) => ({
        id: randomUUID(), type: 'CHARACTER', characterId: id, controlledBy: 'llm', isActive: true, status: 'active', displayOrder, createdAt: at, updatedAt: at,
      })),
    } as never);
    const told = await executeInventoryGiveTool({ ref: 'A signet ring', to: receiver.name }, { userId: SINGLE_USER_ID, chatId: chat.id, characterId } as never);
    expect(told).toMatchObject({ success: false, error: 'Another file in the same place has the same ID as this item, so nothing was deleted or moved. Do not try again in this turn; its owner can see which file it is.' });
    expect((await own.findItem(ring.id))?.id).toBe(ring.id);
  });

  it('a garment keeps its name when another is saved, and its copy is as it was', async () => {
    const own = await wardrobe();
    await own.create(garment('Coat', 'A'));
    const hat = await own.create(garment('Hat'));
    await copy(own.mountPointId, 'Wardrobe/A/Coat.md', 'Wardrobe/Old/Coat.md');
    await own.update(hat.id, { description: 'Red.' });
    expect(await filesIn(own.mountPointId, 'Wardrobe')).toEqual(['Wardrobe/A/Coat.md', 'Wardrobe/Hat.md', 'Wardrobe/Old/Coat.md']);
  });

  it('an Inventory object, an Atlas entry and a disguise are not deleted either, and keep their names when another is saved', async () => {
    const inventory = (await resolveInventoryLocation('character', characterId, repos()))!;
    const atlas = (await resolveAtlasLocation('character', characterId, repos()))!;
    const disguises = (await resolveDisguiseLocation('character', characterId, repos()))!;
    const store = inventory.mountPointId;
    const [rope, hook] = [await createInventoryItem(repos(), inventory, { title: 'A rope', kind: 'item' } as never), await createInventoryItem(repos(), inventory, { title: 'A hook', kind: 'item' } as never)];
    const [pier, bay] = [await createAtlasEntry(atlas, { name: 'The pier', kind: 'place' } as never), await createAtlasEntry(atlas, { name: 'The bay', kind: 'place' } as never)];
    const [pilot, sailor] = [await createDisguise(disguises, { name: 'A pilot' } as never), await createDisguise(disguises, { name: 'A sailor' } as never)];
    await copy(store, 'Inventory/A rope.json', 'Inventory/Old/A rope.json');
    await copy(store, 'Atlas/The pier.md', 'Atlas/Old/The pier.md');
    await copy(store, 'Disguises/A pilot.md', 'Disguises/Old/A pilot.md');
    const names = async () => (await Promise.all(['Inventory', 'Atlas', 'Disguises'].map((folder) => filesIn(store, folder)))).flat();
    const before = await names();

    await inventory.update(hook.id, { description: 'Bent.' });
    await atlas.update(bay.id, { knowledge: 'Shallow.' } as never);
    await disguises.update(sailor.id, { identity: 'A deckhand.' } as never);
    expect(await names()).toEqual(before);

    for (const [work, path] of [
      [() => deleteInventoryItem(repos(), inventory, rope), 'Inventory/Old/A rope.json'],
      [() => deleteAtlasEntry(repos(), atlas, pier), 'Atlas/Old/The pier.md'],
      [() => deleteDisguise(repos(), disguises, pilot), 'Disguises/Old/A pilot.md'],
    ] as const) {
      const error = await thrown(work());
      expect(error).toMatchObject({ code: 'ID_SHARED', status: 409 });
      expect(error!.message).toContain(`"${path}"`);
    }
    expect(await names()).toEqual(before);
  });

  it('one that is made after the delete had asked still stops it, and an archetype has its instances', async () => {
    const own = (await resolveInventoryLocation('character', characterId, repos()))!;
    const lamp = await createInventoryItem(repos(), own, { title: 'A lamp', kind: 'item', isArchetype: true, description: 'Blue.' } as never);
    const { record: mine } = await instantiate(repos(), own, lamp.id, { title: 'My lamp' } as never);
    const late = { ...own, delete: async (...args: Parameters<typeof own.delete>) => {
      await copy(own.mountPointId, 'Inventory/A lamp.json', 'Inventory/Old/A lamp.json');
      return own.delete(...args);
    } };
    expect(await thrown(deleteInventoryItem(repos(), late, lamp, { force: true }))).toMatchObject({ code: 'ID_SHARED' });
    expect((await own.findItem(mine.id))!.parentId).toBe(lamp.id);
  });
});

describe('an Inventory object', () => {
  const shelf = async (scope: 'character' | 'general' = 'character') =>
    (await resolveInventoryLocation(scope, scope === 'character' ? characterId : null, repos(), { ensure: true }))!;
  const make = (location: Awaited<ReturnType<typeof shelf>>, title: string, over: object = {}) =>
    createInventoryItem(repos(), location, { title, kind: 'item', ...over } as never);

  it('whose file could not be deleted is not reported as deleted, and its kit still names it', async () => {
    const own = await shelf();
    const [rope, hook] = [await make(own, 'A tarred rope'), await make(own, 'A boat hook')];
    const kit = await make(own, 'The bosun bag', { kind: 'kit', itemIds: [rope.id, hook.id] });

    expect((await whileHeld('tarred rope', () => call(inventoryItem.DELETE, 'DELETE', rope.id))).status).toBe(500);
    expect((await own.findItem(kit.id))!.itemIds).toEqual([rope.id, hook.id]);
    expect(await own.findItem(rope.id)).not.toBeNull();

    expect((await call(inventoryItem.DELETE, 'DELETE', rope.id)).status).toBe(200);
    expect((await own.findItem(kit.id))!.itemIds).toEqual([hook.id]);
  });

  it('that is gone is deleted, though its kit could not be saved after it', async () => {
    const own = await shelf();
    const [rope, hook] = [await make(own, 'A frayed rope'), await make(own, 'A long hook')];
    const kit = await make(own, 'The cook bag', { kind: 'kit', itemIds: [rope.id, hook.id] });
    const result = await whileTrigger(
      "BEFORE INSERT ON doc_mount_documents WHEN NEW.content LIKE '%cook bag%' BEGIN SELECT RAISE(ABORT, 'the disk is full'); END",
      () => deleteInventoryItem(repos(), own, rope));
    expect(result.deleted).toBe(true);
    expect(await own.findItem(rope.id)).toBeNull();
    expect((await own.findItem(kit.id))!.itemIds).toEqual([rope.id, hook.id]);
  });

  it('an archetype whose file could not be deleted keeps its instances', async () => {
    const general = await shelf('general');
    const own = await shelf();
    const lamp = await make(general, `Pier lamp ${characterId}`, { isArchetype: true, description: 'Burns blue.' });
    const { record: mine } = await instantiate(repos(), own, lamp.id);
    expect(await whileHeld(`Pier lamp ${characterId}`, () => thrown(deleteInventoryItem(repos(), general, lamp, { force: true })))).not.toBeNull();
    expect((await own.findItem(mine.id))!.parentId).toBe(lamp.id);
    expect(await general.findItem(lamp.id)).not.toBeNull();

    expect(await deleteInventoryItem(repos(), general, lamp, { force: true })).toEqual({ deleted: true, detached: 1 });
    expect(await own.findItem(mine.id)).toMatchObject({ parentId: null, description: 'Burns blue.' });
  });

  describe('an archetype whose instances are baked before it goes', () => {
    /** An archetype on a shared shelf, one instance of it here with a note of its own, and two in another vault. */
    async function world() {
      const general = await shelf('general');
      const own = await shelf();
      const other = (await repos().characters.create({ userId: SINGLE_USER_ID, name: `Basil Fenn ${randomUUID()}` } as never)).id;
      const theirs = (await resolveInventoryLocation('character', other, repos()))!;
      const lamp = await make(general, `Quay lamp ${characterId}`, { isArchetype: true, description: 'Burns green.', maxEquipped: 2 });
      const kit = await make(general, `Lamp bag ${characterId}`, { kind: 'kit', itemIds: [lamp.id, (await make(general, `Oil ${characterId}`)).id] });
      const held: Array<{ location: typeof own; id: string }> = [];
      for (const location of [own, theirs, theirs]) held.push({ location, id: (await instantiate(repos(), location, lamp.id)).record.id });
      await own.update(held[0].id, { title: 'My own lamp' });
      const records = () => Promise.all(held.map(async ({ location, id }) => (await location.findItem(id))!));
      const texts = async () => (await records()).map((record) => serializeInventoryRecord({ ...record, updatedAt: '' }));
      const remove = () => deleteInventoryItem(repos(), general, lamp, { force: true });
      return { general, own, theirs, lamp, kit, held, records, texts, remove };
    }

    it('goes, and each instance has its details; its kit no longer names it', async () => {
      const w = await world();
      expect(await w.remove()).toEqual({ deleted: true, detached: 3 });
      expect(await w.general.findItem(w.lamp.id)).toBeNull();
      for (const record of await w.records()) expect(record).toMatchObject({ parentId: null, description: 'Burns green.', maxEquipped: 2 });
      expect((await w.general.findItem(w.kit.id))!.itemIds).toHaveLength(1);
    });

    it('stays when its file cannot be removed, and all three are linked again, with nothing of it in their files', async () => {
      const w = await world();
      const before = await w.texts();
      expect(await whileHeld(`Quay lamp ${characterId}`, () => thrown(w.remove()))).not.toBeNull();
      expect(await w.texts()).toEqual(before);
      expect((await w.records()).map((record) => record.parentId)).toEqual([w.lamp.id, w.lamp.id, w.lamp.id]);
      expect((await w.general.findItem(w.kit.id))!.itemIds).toHaveLength(2);
    });

    it('edited after the delete had read it: the delete is refused, and the edit and the links stay', async () => {
      const w = await world();
      const before = await w.texts();
      await w.general.update(w.lamp.id, { description: 'Blue, edited since.' });
      const error = await thrown(w.remove());
      expect(error).toMatchObject({ code: 'CHANGED_MEANWHILE', status: 409 });
      expect(error!.message).toMatch(/kept, with the change/);
      expect(await w.general.findItem(w.lamp.id)).toMatchObject({ description: 'Blue, edited since.' });
      expect(await w.texts()).toEqual(before);
      expect(await detach(repos(), w.own, (await w.records())[0])).toMatchObject({ description: 'Blue, edited since.', title: 'My own lamp' });
    });

    it('stays, and an instance that could not be linked again is named and keeps every detail', async () => {
      const w = await world();
      const [mine] = await w.records();
      // Its own file is held, and the vault here is switched off by then.
      index().exec(`CREATE TEMP TRIGGER shut AFTER UPDATE ON doc_mount_file_links WHEN NEW.mountPointId = '${w.own.mountPointId}' BEGIN UPDATE doc_mount_points SET enabled = 0 WHERE id = '${w.own.mountPointId}'; END`);
      let error: Error | null;
      try {
        error = await whileHeld(`Quay lamp ${characterId}`, () => thrown(w.remove()));
      } finally {
        index().exec('DROP TRIGGER shut');
        await repos().docMountPoints.update(w.own.mountPointId, { enabled: true } as never);
      }
      expect(error!.message).toMatch(/The archetype was not deleted, but one of its instances is detached from it now, with every detail kept: "My own lamp" in Ottoline Marsh/);
      expect(error!.message).not.toMatch(/Nothing was written/);
      const after = await w.records();
      expect(after[0]).toMatchObject({ id: mine.id, parentId: null, description: 'Burns green.' });
      expect(after.slice(1).map((record) => record.parentId)).toEqual([w.lamp.id, w.lamp.id]);
      expect(await w.general.findItem(w.lamp.id)).not.toBeNull();
    });

    it('stays, and an instance edited since its bake is left as edited', async () => {
      const w = await world();
      const real = w.general.delete.bind(w.general);
      const edits = { ...w.general, delete: async (...args: Parameters<typeof real>) => {
        await w.theirs.update(w.held[1].id, { description: 'Mended.' });
        return whileHeld(`Quay lamp ${characterId}`, () => real(...args));
      } };
      const error = await thrown(deleteInventoryItem(repos(), edits, w.lamp, { force: true }));
      expect(error!.message).toMatch(/one of its instances is detached from it now/);
      expect((await w.records()).map(({ parentId, description }) => [parentId, description])).toEqual([
        [w.lamp.id, undefined], [null, 'Mended.'], [w.lamp.id, undefined],
      ]);
    });

    /** Run `act` right after the next look for the archetype has answered: between that answer and what is done with it. */
    const afterTheLook = (act: () => Promise<unknown>) => {
      const real = jest.requireActual<typeof import('@/lib/inventory/dependents')>('@/lib/inventory/dependents').findRecordsAnywhere;
      jest.mocked(findRecordsAnywhere).mockImplementationOnce(async (ids) => {
        const found = await real(ids);
        await act();
        return found;
      });
    };
    /** Time enough for another delete to finish, if nothing holds it back. */
    const orSoon = (work: Promise<unknown>) => Promise.race([work.catch(() => undefined), new Promise((resolve) => { setTimeout(resolve, 400); })]);

    it('two forced deletes at once, the first of them refused: the second goes through, and every instance has its details', async () => {
      const w = await world();
      await w.general.update(w.lamp.id, { description: 'Blue, edited since.' });
      const fresh = (await w.general.findItem(w.lamp.id))!;
      let second: Promise<unknown> = Promise.resolve();
      afterTheLook(() => orSoon(second = deleteInventoryItem(repos(), w.general, fresh, { force: true })));
      const first = await thrown(w.remove());
      const outcome = await second;
      expect(await w.general.findItem(w.lamp.id)).toBeNull();
      for (const record of await w.records()) expect(record).toMatchObject({ parentId: null, description: 'Blue, edited since.', maxEquipped: 2 });
      expect(outcome).toEqual({ deleted: true, detached: 3 });
      expect(first).toMatchObject({ code: 'CHANGED_MEANWHILE' });
    });

    it('a second delete without force, while the first undoes its bakes: it is in use, and all are linked', async () => {
      const w = await world();
      const before = await w.texts();
      await w.general.update(w.lamp.id, { description: 'Blue, edited since.' });
      const fresh = (await w.general.findItem(w.lamp.id))!;
      let second: Promise<Error | null> = Promise.resolve(null);
      afterTheLook(() => orSoon(second = thrown(deleteInventoryItem(repos(), w.general, fresh))));
      expect(await thrown(w.remove())).toMatchObject({ code: 'CHANGED_MEANWHILE' });
      const refused = await second;
      expect(await w.general.findItem(w.lamp.id)).toMatchObject({ description: 'Blue, edited since.' });
      expect(await w.texts()).toEqual(before);
      expect(refused).toMatchObject({ code: 'ARCHETYPE_IN_USE' });
    });

    it.each([['as its instances are linked again', 1], ['before they are looked for', 0]])('gone by another hand %s: they have their details, and the delete is not refused', async (_when, looks) => {
      const w = await world();
      const refusing = { ...w.general, delete: async () => { throw new Error('the file is held'); } };
      const go = () => w.general.delete([w.lamp.id]);
      if (looks === 1) afterTheLook(go); else refusing.delete = async () => { await go(); throw new Error('the file is held'); };
      expect(await deleteInventoryItem(repos(), refusing as never, w.lamp, { force: true })).toEqual({ deleted: false, detached: 3 });
      for (const record of await w.records()) expect(record).toMatchObject({ parentId: null, description: 'Burns green.', maxEquipped: 2 });
    });

    it('renamed after an instance was made, and then not deleted: the instance is in the file it was in', async () => {
      const w = await world();
      const lamp = (await w.general.update(w.lamp.id, { title: `Mole lamp ${characterId}` }))!;
      const files = async () => Promise.all([w.own, w.theirs].map(async ({ mountPointId }) => (await listDatabaseFiles(mountPointId, { folder: 'Inventory' })).map(({ relativePath }) => relativePath).sort()));
      const [paths, before] = [await files(), await w.texts()];
      const held = `BEFORE DELETE ON doc_mount_file_links WHEN OLD.mountPointId = '${w.general.mountPointId}' BEGIN SELECT RAISE(ABORT, 'the file is held'); END`;
      expect(await whileTrigger(held, () => thrown(deleteInventoryItem(repos(), w.general, lamp, { force: true })))).not.toBeNull();
      expect(await files()).toEqual(paths);
      expect(await w.texts()).toEqual(before);
    });

    it('gone by the time it was to be deleted: the instances keep their details', async () => {
      const w = await world();
      const gone = { ...w.general, delete: async (...args: Parameters<typeof w.general.delete>) => {
        await w.general.delete([w.lamp.id]);
        return w.general.delete(...args);
      } };
      expect(await deleteInventoryItem(repos(), gone, w.lamp, { force: true })).toEqual({ deleted: false, detached: 3 });
      for (const record of await w.records()) expect(record).toMatchObject({ parentId: null, description: 'Burns green.' });
    });
  });

  it('the last one of a store that is switched off in the middle of its move is in one place (#1525)', async () => {
    const own = await shelf();
    const general = await shelf('general');
    const bell = await make(own, `A ship bell ${characterId}`);
    const error = await whileTrigger(
      `AFTER INSERT ON doc_mount_file_links WHEN NEW.mountPointId = '${general.mountPointId}' BEGIN UPDATE doc_mount_points SET enabled = 0 WHERE id = '${own.mountPointId}'; END`,
      () => thrown(transferInventoryItem(repos(), { action: 'move', source: own, destination: general, record: bell, userId: SINGLE_USER_ID })));
    expect(isStoreShut(error)).toBe(true);
    expect([(await own.findItem(bell.id))?.id, (await general.findItem(bell.id))?.id]).toEqual([bell.id, undefined]);
  });

  it('that was given while the chats could not be read has changed hands, and the give is told as done', async () => {
    const own = await shelf();
    const ring = await make(own, 'A plain ring');
    const chatId = await newChat();
    await repos().chats.setEquippedInventory(chatId, characterId, [ring.id]);
    const receiver = await repos().characters.create({ userId: SINGLE_USER_ID, name: `Basil Fenn ${randomUUID()}` } as never);
    const { result, hits } = await whileReadsFail(getRawDatabase()!, (sql) => /"equippedInventory" LIKE/i.test(sql), () => giveInventoryItem(repos(), {
      chatId, giverId: characterId, itemId: ring.id, receiver, userId: SINGLE_USER_ID, change: inventoryChangeContext(SINGLE_USER_ID, 'operator'),
    }));
    expect(hits).toBe(1);
    expect(result!.id).toBe(ring.id);
    const theirs = (await resolveInventoryLocation('character', receiver.id, repos()))!;
    expect([(await own.findItem(ring.id))?.id, (await theirs.findItem(ring.id))?.id]).toEqual([undefined, ring.id]);
  });

  describe('archived while the chats cannot be', () => {
    async function carried() {
      const own = await shelf();
      const ring = await make(own, 'A signet ring');
      const chatId = await newChat();
      await repos().chats.setEquippedInventory(chatId, characterId, [ring.id]);
      const ids = async () => (await repos().chats.getEquippedInventory(chatId))[characterId];
      const archive = () => call(inventoryItem.PUT, 'PUT', ring.id, { archived: true });
      return { own, ring, ids, archive };
    }

    it('read: the archive is answered as failed, and asked again it puts the object away', async () => {
      const { own, ring, ids, archive } = await carried();
      const { result, hits } = await whileReadsFail(getRawDatabase()!, (sql) => /"equippedInventory" LIKE/i.test(sql), archive);
      expect(hits).toBe(1);
      expect(result!.status).toBeGreaterThanOrEqual(500);
      expect(await ids()).toEqual([ring.id]);
      expect((await own.findItem(ring.id))!.archivedAt).toBeTruthy();

      expect((await archive()).status).toBe(200);
      expect(await ids()).toEqual([]);
    });

    it('written: the same', async () => {
      const { ring, ids, archive } = await carried();
      const db = getRawDatabase()!;
      db.exec("CREATE TEMP TRIGGER held BEFORE UPDATE OF equippedInventory ON chats BEGIN SELECT RAISE(ABORT, 'the row is held'); END");
      try {
        expect((await archive()).status).toBeGreaterThanOrEqual(500);
      } finally {
        db.exec('DROP TRIGGER held');
      }
      expect(await ids()).toEqual([ring.id]);
      expect((await archive()).status).toBe(200);
      expect(await ids()).toEqual([]);
    });
  });
});

it('an Atlas entry whose file could not be deleted is not reported as deleted', async () => {
  const atlas = (await resolveAtlasLocation('character', characterId, repos()))!;
  const entry = await createAtlasEntry(atlas, { name: 'The long pier', kind: 'place' } as never);
  expect(await whileHeld('long pier', () => thrown(deleteAtlasEntry(repos(), atlas, entry)))).not.toBeNull();
  expect(await atlas.findEntry(entry.id)).not.toBeNull();
  expect(await deleteAtlasEntry(repos(), atlas, entry)).toEqual({ deleted: true });
});

it('a disguise whose file could not be deleted is not reported as deleted', async () => {
  const disguises = (await resolveDisguiseLocation('character', characterId, repos()))!;
  const guise = await createDisguise(disguises, { name: 'A pilot' } as never);
  expect(await whileHeld('A pilot', () => thrown(deleteDisguise(repos(), disguises, guise)))).not.toBeNull();
  expect(await disguises.findDisguise(guise.id)).not.toBeNull();
  expect(await deleteDisguise(repos(), disguises, guise)).toEqual({ deleted: true });
});
