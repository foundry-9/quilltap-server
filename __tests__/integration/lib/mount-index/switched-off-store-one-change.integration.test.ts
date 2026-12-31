/**
 * A change of several writes that a job makes (`asOneChange`; refactor 5.1, S9.P32,
 * #1507): an object given from one character's vault to another's, with a vault
 * switched off after the tool has answered and before the parent makes the writes.
 * All of it is made or none, in both databases.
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
import { callHost } from '@/lib/background-jobs/child/host-rpc-client';
import {
  __resetProxyCacheForTesting, flushPendingWrites, getChildRepositoriesProxy, runWithJobScope,
} from '@/lib/background-jobs/child/child-repositories-proxy';
import { applyWritesUnsafe } from '@/lib/background-jobs/host/job-dispatcher';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { writeWardrobeItemImage } from '@/lib/file-storage/wardrobe-image-bridge';
import { giveInventoryItem } from '@/lib/inventory/give';
import { addInventoryItemImage, resolveInventoryItemHome } from '@/lib/inventory/item-images';
import { createInventoryItem, instantiate } from '@/lib/inventory/item-mutations';
import { resolveInventoryLocation } from '@/lib/inventory/location';
import { transferInventoryItem } from '@/lib/inventory/transfers';
import { readDatabaseDocument, writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { provideParentCaller } from '@/lib/process/parent-call';
import { executeInventoryCreateTool } from '@/lib/tools/handlers/inventory-create-handler';
import { executeInventoryUpdateTool } from '@/lib/tools/handlers/inventory-update-handler';
import { getRepositories, provideChildRepositories, _resetRepositoriesForTesting } from '@/lib/repositories/factory';

let instance: RealInstance;
let counter = 0;
const repos = () => getRepositories();
const switchOff = (store: string) => repos().docMountPoints.update(store, { enabled: false } as never);

/** Everything a store holds. */
const contentsOf = (store: string) => {
  const all = (sql: string) => getRawMountIndexDatabase()!.prepare(sql).all(store);
  return JSON.stringify({
    links: all('SELECT * FROM doc_mount_file_links WHERE mountPointId = ? ORDER BY id'),
    folders: all('SELECT * FROM doc_mount_folders WHERE mountPointId = ? ORDER BY id'),
    texts: all('SELECT * FROM doc_mount_documents WHERE fileId IN (SELECT fileId FROM doc_mount_file_links WHERE mountPointId = ?) ORDER BY id'),
  });
};

function be(role: 'parent' | 'child') {
  if (role === 'child') process.env.QUILLTAP_JOB_CHILD = '1';
  else delete process.env.QUILLTAP_JOB_CHILD;
  _resetRepositoriesForTesting();
}

/** Run a turn in the job child, do `between`, then make its writes in the parent. */
async function turn(chatId: string, work: () => Promise<unknown>, between: () => Promise<unknown>, jobType = 'AUTONOMOUS_ROOM_TURN') {
  be('child');
  let writes;
  try {
    writes = await runWithJobScope('job-turn', async () => { await work(); return flushPendingWrites(); });
  } finally {
    be('parent');
  }
  await between();
  await applyWritesUnsafe('job-turn', writes, jobType, chatId);
  return writes;
}

beforeAll(async () => {
  provideChildRepositories(getChildRepositoriesProxy);
  provideParentCaller(async () => { throw new Error('no call to the parent in these turns'); });
  instance = await startRealInstance('switched-off-store-one-change', { template: true });
  if (!(await repos().users.findById(SINGLE_USER_ID))) {
    await repos().users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
}, 240_000);

afterAll(async () => {
  delete process.env.QUILLTAP_JOB_CHILD;
  provideParentCaller(null);
  await instance?.stop();
});

beforeEach(() => {
  counter += 1;
  __resetProxyCacheForTesting();
  be('parent');
  // The one call of a give to the parent: the copy of a picture for the receiver.
  jest.mocked(callHost).mockImplementation((async (_method: string, input: Parameters<typeof writeWardrobeItemImage>[0]) => {
    be('parent');
    try { return await writeWardrobeItemImage(input); } finally { be('child'); }
  }) as never);
});

async function world({ picture = false, folder = '' } = {}) {
  const person = async (name: string) => {
    const { id } = await repos().characters.create({ userId: SINGLE_USER_ID, name: `${name} ${counter}` } as never);
    const own = (await resolveInventoryLocation('character', id, repos()))!;
    return { id, name, own, vault: own.mountPointId };
  };
  const [giver, receiver] = [await person('Ottoline Marsh'), await person('Barnaby Quill')];
  const lamp = await createInventoryItem(repos(), giver.own, { title: `A brass lamp ${counter}`, kind: 'item', folder } as never);
  await createInventoryItem(repos(), receiver.own, { title: `A boat hook ${counter}`, kind: 'item' } as never);
  if (picture) {
    await addInventoryItemImage(repos(), (await resolveInventoryItemHome(repos(), 'character', giver.id, lamp.id))!, {
      userId: SINGLE_USER_ID, kind: 'uploaded', content: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), contentType: 'image/svg+xml',
    });
  }
  const at = '2026-01-01T00:00:00.000Z';
  const chatId = (await repos().chats.create({
    userId: SINGLE_USER_ID, title: 'The pier', tags: [],
    participants: [giver, receiver].map(({ id }, displayOrder) => (
      { id: randomUUID(), type: 'CHARACTER', characterId: id, controlledBy: 'llm', status: 'active', displayOrder, isActive: true, createdAt: at, updatedAt: at })),
  } as never)).id;
  await repos().chats.setEquippedInventory(chatId, giver.id, [lamp.id]);
  const has = async (who: typeof giver) => (await who.own.readItems(true)).filter((item) => item.id === lamp.id).length;
  return {
    giver, receiver, lamp, chatId,
    give: () => giveInventoryItem(repos(), {
      chatId, giverId: giver.id, itemId: lamp.id, receiver: { id: receiver.id, name: receiver.name }, userId: SINGLE_USER_ID,
      change: { userId: SINGLE_USER_ID, announce: true, provenance: 'character' } as never,
    }),
    held: async () => [await has(giver), await has(receiver)],
    carried: async () => ((await repos().chats.findById(chatId))!.equippedInventory as Record<string, string[]>)[giver.id] ?? [],
    said: async () => (await repos().chats.getMessages(chatId)).filter((m) => 'systemKind' in m && m.systemKind === 'inventory-change').length,
  };
}

describe('an object given in a job', () => {
  it.each([
    ['receiver', 'AUTONOMOUS_ROOM_TURN'], ['giver', 'AUTONOMOUS_ROOM_TURN'],
    ['receiver', 'MEMORY_EXTRACTION'], ['giver', 'MEMORY_EXTRACTION'],
  ] as const)('stays with the giver when the %s\'s vault is switched off before the replay (%s)', async (who, jobType) => {
    const w = await world();
    let before: string[] = [];
    await turn(w.chatId, w.give, async () => {
      await switchOff(w[who].vault);
      before = [contentsOf(w.giver.vault), contentsOf(w.receiver.vault)];
    }, jobType);
    expect(await w.held()).toEqual([1, 0]);
    expect([contentsOf(w.giver.vault), contentsOf(w.receiver.vault)]).toEqual(before);
    expect(await w.carried()).toEqual([w.lamp.id]);
    expect(await w.said()).toBe(0);
  });

  it('is the receiver\'s when both vaults are on: every write is made, in the order the job made them', async () => {
    const w = await world();
    const made: string[] = [];
    const writes = await turn(w.chatId, w.give, async () => {
      const links = repos().docMountFileLinks;
      const { linkDocumentContent, deleteWithGC } = links;
      links.linkDocumentContent = (...args) => { made.push('docMountFileLinks.linkDocumentContent'); return linkDocumentContent.apply(links, args); };
      links.deleteWithGC = (...args) => { made.push('docMountFileLinks.deleteWithGC'); return deleteWithGC.apply(links, args); };
    });
    expect(new Set(writes.filter((write) => !write.method.startsWith('backgroundJobs.')).map((write) => write.oneChange)).size).toBe(1);
    expect(made).toEqual(writes.map(({ method }) => method).filter((method) => method.startsWith('docMountFileLinks.')));
    expect(await w.held()).toEqual([0, 1]);
    expect(await w.carried()).toEqual([]);
    expect(await w.said()).toBe(1);
  });

  // The object alone: the copy of its picture is made at once by the parent, in no
  // batch, and is left to an issue of its own.
  it.each([['receiver', [1, 0]], ['giver', [1, 0]], [null, [0, 1]]] as const)('with a picture, the vault that is off being: %s', async (who, held) => {
    const w = await world({ picture: true });
    await turn(w.chatId, w.give, async () => { if (who) await switchOff(w[who].vault); });
    expect(await w.held()).toEqual(held);
  });

  it('a folder made for it is made all the same, for a later write of the job that names it', async () => {
    const w = await world({ folder: 'Lights' });
    const writes = await turn(w.chatId, async () => {
      await w.give();
      await writeDatabaseDocument(w.receiver.vault, 'Inventory/Lights/notes.md', 'Trim the wick.');
    }, () => switchOff(w.giver.vault));
    const folder = writes.find(({ method }) => method === 'docMountFolders.create')!;
    expect(folder.oneChange).toEqual(expect.any(String));
    expect(writes.at(-1)).toMatchObject({ args: [{ relativePath: 'Inventory/Lights/notes.md' }] });
    expect(writes.at(-1)!.oneChange).toBeUndefined();
    // The folder's own row, by the id that the later write names.
    const { id } = folder.args[1] as { id: string };
    expect(writes.at(-1)).toMatchObject({ args: [{ folderId: id }] });
    expect(await repos().docMountFolders.findById(id)).toMatchObject({ path: 'Inventory/Lights' });
    expect(await w.held()).toEqual([1, 0]);
    expect((await readDatabaseDocument(w.receiver.vault, 'Inventory/Lights/notes.md')).content).toBe('Trim the wick.');
  });

  it('a transfer that a job starts by another way is one change as well, and the rest of the job stands', async () => {
    const w = await world();
    await turn(w.chatId, async () => {
      await transferInventoryItem(repos(), { action: 'move', source: w.giver.own, destination: w.receiver.own, record: w.lamp, userId: SINGLE_USER_ID });
      await repos().chats.update(w.chatId, { title: 'Renamed in the same turn' } as never);
    }, () => switchOff(w.receiver.vault));
    expect(await w.held()).toEqual([1, 0]);
    expect((await repos().chats.findById(w.chatId))!.title).toBe('Renamed in the same turn');
  });
});

describe('another object that the same turn puts where the given one was', () => {
  const PATH = 'Inventory/Torch.json';
  /** Each file of a store: which it is, where, and its text. A file written again as it was is the same. */
  const filesOf = (store: string) => getRawMountIndexDatabase()!.prepare(`
    SELECT l.id, l.relativePath, d.content FROM doc_mount_file_links l JOIN doc_mount_documents d ON d.fileId = l.fileId
    WHERE l.mountPointId = ? ORDER BY l.relativePath`).all(store);
  /** A giver with a torch, a receiver, and an archetype of a torch in Quilltap General. */
  async function torches() {
    const w = await world();
    const general = (await resolveInventoryLocation('general', null, repos()))!;
    const pattern = (await general.readItems(true)).find(({ title }) => title === 'Torch')
      ?? await createInventoryItem(repos(), general, { title: 'Torch', kind: 'item', isArchetype: true } as never);
    const torch = await createInventoryItem(repos(), w.giver.own, { title: 'Torch', description: 'The first.', kind: 'item' } as never);
    await repos().chats.setEquippedInventory(w.chatId, w.giver.id, [torch.id]);
    const context = { userId: SINGLE_USER_ID, chatId: w.chatId, characterId: w.giver.id } as never;
    return {
      ...w, torch,
      give: (itemId = torch.id) => giveInventoryItem(repos(), {
        chatId: w.chatId, giverId: w.giver.id, itemId, receiver: { id: w.receiver.id, name: w.receiver.name }, userId: SINGLE_USER_ID,
        change: { userId: SINGLE_USER_ID, announce: true, provenance: 'character' } as never,
      }),
      another: () => instantiate(repos(), w.giver.own, pattern.id),
      create: async (description: string) => {
        const made = await executeInventoryCreateTool({ name: 'Torch', description, equip: true }, context);
        expect(made.error).toBeUndefined();
        return made.item!.id;
      },
      rename: async (ref: string) => expect((await executeInventoryUpdateTool({ ref, name: 'Torch', title: '' }, context)).error).toBeUndefined(),
      own: async () => (await w.giver.own.readItems(true)).map(({ id }) => id).sort(),
      theirs: async () => (await w.receiver.own.readItems(true)).map(({ id }) => id),
      told: async () => (await repos().chats.getMessages(w.chatId)).flatMap((m) => ('systemKind' in m && m.systemKind === 'edit-refused' ? [(m as { opaqueContent?: string }).opaqueContent] : [])),
    };
  }

  it('from the archetype: is not written over the first, which stays as it was when the give is left out', async () => {
    const w = await torches();
    let before: unknown[] = [];
    await turn(w.chatId, async () => { await w.give(); await w.another(); }, async () => {
      await switchOff(w.receiver.vault);
      before = filesOf(w.giver.vault);
    });
    expect((await readDatabaseDocument(w.giver.vault, PATH)).content).toContain('The first.');
    expect(filesOf(w.giver.vault)).toEqual(before);
    expect(await w.theirs()).not.toContain(w.torch.id);
    expect(await w.told()).toEqual([expect.stringMatching(/the new file "Torch\.json" .* was not saved/)]);
  });

  it('by the create tool: the same; the id it equipped leaves the carried list, since it names nothing (#1529)', async () => {
    const w = await torches();
    let before: unknown[] = [];
    let second = '';
    await turn(w.chatId, async () => { await w.give(); second = await w.create('The second.'); }, async () => {
      await switchOff(w.receiver.vault);
      before = filesOf(w.giver.vault);
    });
    expect(filesOf(w.giver.vault)).toEqual(before);
    expect(await w.own()).not.toContain(second);
    expect(await w.told()).toHaveLength(1);
    // The first is still hers, and carried; the line that she took up the second stands, with the Librarian's note after it.
    expect(await w.carried()).not.toContain(second);
    expect(await w.said()).toBe(1);
  });

  it('when both vaults are on: the receiver has the first and the giver the second', async () => {
    const w = await torches();
    let second = '';
    await turn(w.chatId, async () => { await w.give(); second = await w.create('The second.'); }, async () => undefined);
    expect(await w.theirs()).toContain(w.torch.id);
    expect(await w.own()).toEqual([w.lamp.id, second].sort());
    expect((await readDatabaseDocument(w.giver.vault, PATH)).content).toContain('The second.');
    expect(await w.told()).toEqual([]);
  });

  it('a first one that the turn made itself is kept too', async () => {
    const w = await torches();
    // Out of the way, so that the turn's own torch is the one at the path.
    await w.giver.own.delete([w.torch.id]);
    let first = '';
    await turn(w.chatId, async () => {
      first = await w.create('Made this turn.');
      await w.give(first);
      await w.create('Made after it.');
    }, () => switchOff(w.receiver.vault));
    expect(await w.own()).toEqual([w.lamp.id, first].sort());
    expect((await readDatabaseDocument(w.giver.vault, PATH)).content).toContain('Made this turn.');
  });

  it('an object that is renamed to it keeps its old name, and is not lost', async () => {
    const w = await torches();
    let before: unknown[] = [];
    await turn(w.chatId, async () => { await w.give(); await w.rename(w.lamp.id); }, async () => {
      await switchOff(w.receiver.vault);
      before = filesOf(w.giver.vault);
    });
    expect(await w.own()).toEqual([w.lamp.id, w.torch.id].sort());
    expect(filesOf(w.giver.vault)).toEqual(before);
  });
});
