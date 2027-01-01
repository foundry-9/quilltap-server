/**
 * What a character's tool did in a background turn, and the parent did not write
 * because the store was frozen before the turn's writes were made, is told to the chat
 * (refactor 5.1, S9.P33, #1512, #1529): one note for each kind of thing, to those the
 * thing was known to, and no carried or worn id is left that names nothing. The tools
 * run through the one door of every tool call, in the job child, and the real replay
 * makes their writes.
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
jest.mock('fontkit', () => ({}));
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

import { whileReadsFail } from '../../../helpers/failing-reads';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import {
  __resetProxyCacheForTesting, flushPendingWrites, getChildRepositoriesProxy, runWithJobScope,
} from '@/lib/background-jobs/child/child-repositories-proxy';
import { applyWritesUnsafe } from '@/lib/background-jobs/host/job-dispatcher';
import { CHANGES, shutStoresOfBatch } from '@/lib/background-jobs/host/shut-stores';
import type { ChildWritePayload } from '@/lib/background-jobs/ipc-types';
import { executeToolCallWithContext } from '@/lib/chat/tool-executor';
import { createInventoryItem } from '@/lib/inventory/item-mutations';
import { resolveInventoryLocation } from '@/lib/inventory/location';
import { flushPendingInventoryAnnouncements } from '@/lib/inventory/equip-effects';
import { ensureBuiltInStores } from '@/lib/mount-index/built-in-stores';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { readDatabaseDocument, writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { composeLetterContent } from '@/lib/post-office/mailbox';
import { callHost } from '@/lib/background-jobs/child/host-rpc-client';
import { saveImageToAlbumOnHost } from '@/lib/background-jobs/album-save-bridge';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import { wardrobeItemIdForDocument } from '@/lib/wardrobe/vault-parsers';
import { provideParentCaller } from '@/lib/process/parent-call';
import { getRepositories, provideChildRepositories, _resetRepositoriesForTesting } from '@/lib/repositories/factory';
import { seatReadableRows } from '@/lib/services/chat-message/context-builder.service';
import { OPERATOR_TOOL_OFFER } from '@/lib/tools/effects';
import { newWardrobeTurnContainers } from '@/lib/wardrobe/turn-containers';

let instance: RealInstance;
let counter = 0;
const repos = () => getRepositories();
const freeze = (store: string) => repos().docMountPoints.update(store, { enabled: false } as never);

function be(role: 'parent' | 'child') {
  if (role === 'child') process.env.QUILLTAP_JOB_CHILD = '1';
  else delete process.env.QUILLTAP_JOB_CHILD;
  _resetRepositoriesForTesting();
}

interface Person { id: string; name: string; seat: string; vault: string }
interface Note { sender: string; kind: string; content: string; opaque: string; to: string[] | null }

async function world() {
  const person = async (name: string): Promise<Person> => {
    const { id } = await repos().characters.create({ userId: SINGLE_USER_ID, name: `${name} ${counter}`, metadata: { luck: 1 } } as never);
    return { id, name: `${name} ${counter}`, seat: randomUUID(), vault: (await repos().characters.findByIdRaw(id))!.characterDocumentMountPointId! };
  };
  const [ottoline, barnaby] = [await person('Ottoline Marsh'), await person('Barnaby Quill')];
  const project = await repos().projects.create({ name: `Survey ${counter}`, state: { tide: 1 }, allowAnyCharacter: true } as never);
  const projectStore = (await repos().projects.findByIdRaw(project.id))!.officialMountPointId!;
  const at = '2026-01-01T00:00:00.000Z';
  const chatId = (await repos().chats.create({
    userId: SINGLE_USER_ID, title: 'The pier', tags: [], projectId: project.id,
    participants: [ottoline, barnaby].map(({ id, seat }, displayOrder) => (
      { id: seat, type: 'CHARACTER', characterId: id, controlledBy: 'llm', status: 'active', displayOrder, isActive: true, createdAt: at, updatedAt: at })),
  } as never)).id;
  const containers = newWardrobeTurnContainers();
  const use = async (name: string, input: Record<string, unknown>, who = ottoline) => {
    const answer = await executeToolCallWithContext({ name, arguments: input }, {
      chatId, userId: SINGLE_USER_ID, characterId: who.id, characterIds: [ottoline.id, barnaby.id], callingParticipantId: who.seat,
      characterMountPointId: who.vault, projectId: project.id, toolOffer: OPERATOR_TOOL_OFFER, ...containers,
    } as never);
    expect([answer.error ?? null, answer.success]).toEqual([null, true]);
    return answer;
  };
  /** Ottoline's tools run in the job child; the stores are frozen; the parent makes the writes. */
  const turn = async (work: () => Promise<unknown>, stores: string[], between: (writes: ReturnType<typeof flushPendingWrites>) => unknown = () => undefined) => {
    be('child');
    let writes;
    try {
      writes = await runWithJobScope('job-turn', async () => {
        await work();
        await flushPendingInventoryAnnouncements(containers);
        return flushPendingWrites();
      });
    } finally {
      be('parent');
    }
    for (const store of stores) await freeze(store);
    await between(writes);
    await applyWritesUnsafe('job-turn', writes, 'AUTONOMOUS_ROOM_TURN', chatId);
    return writes;
  };
  const notes = async (): Promise<Note[]> => (await repos().chats.getMessages(chatId)).flatMap((m) => {
    const message = m as unknown as { systemKind?: string; systemSender: string; content: string; opaqueContent: string; targetParticipantIds?: string[] | null };
    return message.systemKind === 'edit-refused'
      ? [{ sender: message.systemSender, kind: message.systemKind, content: message.content, opaque: message.opaqueContent, to: message.targetParticipantIds ?? null }] : [];
  });
  const chat = async () => (await repos().chats.findById(chatId))!;
  return { ottoline, barnaby, project, projectStore, chatId, use, turn, notes, chat };
}
type World = Awaited<ReturnType<typeof world>>;

/** A note says what was not done and why, in both voices, and names no store and no path. */
async function sound(w: World, note: Note) {
  for (const text of [note.content, note.opaque]) {
    expect(text).toMatch(/stopped taking changes|sealed|locked|closed/);
    // Which of the reasons it was, an archived owner among them, is for the operator (S10.P8).
    expect(text).not.toMatch(/frozen|archive/i);
    for (const { name } of await repos().docMountPoints.findAll()) expect(text).not.toContain(name);
    expect(text).not.toMatch(/qtap:\/\/|\/\S+\.(?:md|json)/);
  }
  expect(note.opaque).toMatch(/^Not done: /);
  expect(note.content).not.toBe(note.opaque);
}

beforeAll(async () => {
  provideChildRepositories(getChildRepositoriesProxy);
  provideParentCaller(async () => { throw new Error('no call to the parent in these turns'); });
  instance = await startRealInstance('frozen-store-replay-told', { template: true });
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

beforeEach(() => {
  counter += 1;
  __resetProxyCacheForTesting();
  be('parent');
});

it('a letter: its sender alone is told that it did not arrive', async () => {
  const w = await world();
  await w.turn(() => w.use('send_mail', { character: w.barnaby.name, message: 'Meet me at the secret stair.' }), [w.barnaby.vault]);
  const [note, ...more] = await w.notes();
  expect(more).toEqual([]);
  expect(note).toMatchObject({ sender: 'suparna', to: [w.ottoline.seat] });
  expect(note.opaque).toContain(`the letter to ${w.barnaby.name} was not delivered`);
  expect(note.opaque + note.content).not.toContain('secret stair');
  // It is in what her next turn reads, and not in his.
  const reads = async (seat: string) => JSON.stringify(seatReadableRows(await repos().chats.getMessages(w.chatId) as never, seat));
  expect(await reads(w.ottoline.seat)).toContain('was not delivered');
  expect(await reads(w.barnaby.seat)).not.toContain('was not delivered');
  await sound(w, note);
});

it('an object made and taken up: nobody carries it, and the room is told, since the room had read that she took it up', async () => {
  const w = await world();
  await w.turn(() => w.use('inventory_create', { name: 'lantern', title: 'The Harbour Lantern', equip: true }), [w.ottoline.vault]);
  expect(((await w.chat()).equippedInventory as Record<string, string[]>)[w.ottoline.id] ?? []).toEqual([]);
  const [note, ...more] = await w.notes();
  expect(more).toEqual([]);
  expect(note).toMatchObject({ sender: 'pascal', to: null });
  expect(note.opaque).toContain('"The Harbour Lantern" was not made');
  await sound(w, note);
  // The line that she took it up stands, and the correction comes after it.
  const kinds = (await repos().chats.getMessages(w.chatId)).map((m) => (m as { systemKind?: string }).systemKind);
  expect(kinds.indexOf('inventory-change')).toBeGreaterThanOrEqual(0);
  expect(kinds.indexOf('edit-refused')).toBeGreaterThan(kinds.indexOf('inventory-change'));
});

it('an object made and put away is known to its maker alone', async () => {
  const w = await world();
  await w.turn(() => w.use('inventory_create', { name: 'vial', title: 'The Green Vial' }), [w.ottoline.vault]);
  expect(await w.notes()).toEqual([expect.objectContaining({ sender: 'pascal', to: [w.ottoline.seat], opaque: expect.stringContaining('"The Green Vial" was not made') })]);
});

it('an owner archived meanwhile: a renamed object keeps its old file, a deleted document is gone, and no note says otherwise', async () => {
  const w = await world();
  const { vault } = w.ottoline;
  const own = (await resolveInventoryLocation('character', w.ottoline.id, repos()))!;
  const lamp = await createInventoryItem(repos(), own, { title: 'A brass lamp', kind: 'item' } as never);
  await writeDatabaseDocument(vault, 'papers/plan.md', 'The plan.');
  await writeDatabaseDocument(vault, 'papers/draft.md', 'The draft.');
  await w.turn(async () => {
    await w.use('inventory_update', { ref: lamp.id, title: 'A tin lamp' });
    await w.use('doc_str_replace', { scope: 'document_store', mount_point: 'self', path: 'papers/plan.md', find: 'The plan.', replace: 'The new plan.' });
    await w.use('doc_delete_file', { scope: 'document_store', mount_point: 'self', path: 'papers/draft.md' });
  }, [], () => getRawDatabase()!.prepare('UPDATE characters SET archivedAt = ? WHERE id = ?').run('2026-01-02T00:00:00.000Z', w.ottoline.id));

  const held = (await repos().docMountFileLinks.findByMountPointId(vault)).map(({ relativePath }) => relativePath);
  expect(held.filter((path) => /^(Inventory|papers)\//.test(path)).sort()).toEqual(['Inventory/A brass lamp.json', 'papers/plan.md']);
  expect((await readDatabaseDocument(vault, 'papers/plan.md')).content).toBe('The plan.');
  const notes = await w.notes();
  const said = notes.map(({ content, opaque }) => `${content}\n${opaque}`).join('\n');
  expect(said).toContain('the change to "A tin lamp" was not saved');
  expect(notes.filter(({ sender }) => sender === 'librarian')).toEqual([expect.objectContaining({ opaque: expect.stringMatching(/^Change not saved: .*plan\.md/) })]);
  expect(said).not.toMatch(/Nothing in it was changed|stands precisely as it stood|archive/i);
});

it('a change to an object that is there leaves it carried, as it was', async () => {
  const w = await world();
  const own = (await resolveInventoryLocation('character', w.ottoline.id, repos()))!;
  const lamp = await createInventoryItem(repos(), own, { title: 'A brass lamp', kind: 'item' } as never);
  await repos().chats.setEquippedInventory(w.chatId, w.ottoline.id, [lamp.id]);
  await w.turn(() => w.use('inventory_update', { ref: lamp.id, description: 'Now dented.' }), [w.ottoline.vault]);
  expect(((await w.chat()).equippedInventory as Record<string, string[]>)[w.ottoline.id]).toEqual([lamp.id]);
  const [note] = await w.notes();
  expect(note).toMatchObject({ sender: 'pascal', to: [w.ottoline.seat] });
  expect(note.opaque).toContain('the change to "A brass lamp" was not saved');
});

it.each(['giver', 'receiver'] as const)('a gift, the %s\'s vault being frozen: it is still with the giver, and the room is told', async (who) => {
  const w = await world();
  const own = (await resolveInventoryLocation('character', w.ottoline.id, repos()))!;
  const lamp = await createInventoryItem(repos(), own, { title: 'A brass lamp', kind: 'item' } as never);
  await repos().chats.setEquippedInventory(w.chatId, w.ottoline.id, [lamp.id]);
  await w.turn(() => w.use('inventory_give', { ref: lamp.id, to: w.barnaby.name }), [who === 'giver' ? w.ottoline.vault : w.barnaby.vault]);
  expect(((await w.chat()).equippedInventory as Record<string, string[]>)[w.ottoline.id]).toEqual([lamp.id]);
  const [note, ...more] = await w.notes();
  expect(more).toEqual([]);
  expect(note).toMatchObject({ sender: 'pascal', to: null });
  expect(note.opaque).toContain('"A brass lamp" was not handed over and is still with the one who had it');
  await sound(w, note);
});

it('a garment made and put on: nobody wears it, and the room is told', async () => {
  const w = await world();
  await w.turn(() => w.use('wardrobe_create', { title: 'The Oilskin Cape', description: 'Yellow.', types: ['top'], equip_now: true }), [w.ottoline.vault]);
  const outfit = ((await w.chat()).equippedOutfit ?? {}) as Record<string, Record<string, string[]>>;
  expect(Object.values(outfit[w.ottoline.id] ?? {}).flat()).toEqual([]);
  const [note, ...more] = await w.notes();
  expect(more).toEqual([]);
  expect(note).toMatchObject({ sender: 'aurora', to: null });
  expect(note.opaque).toContain('"The Oilskin Cape" was not made');
  await sound(w, note);
});

it('saved state: whoever set it is told, and it is as it was', async () => {
  const w = await world();
  await w.turn(() => w.use('state', { operation: 'set', context: 'project', path: 'tide', value: 2 }), [w.projectStore]);
  expect((await repos().projects.findById(w.project.id))!.state).toEqual({ tide: 1 });
  const [note, ...more] = await w.notes();
  expect(more).toEqual([]);
  expect(note).toMatchObject({ sender: 'prospero', to: [w.ottoline.seat] });
  expect(note.opaque).toContain('the change to the saved state was not made');
  await sound(w, note);
});

it('a custom tool\'s effect: those who read its outcome are told', async () => {
  const w = await world();
  await writeDatabaseDocument(w.ottoline.vault, 'Tools/turn_tide.tool.json', JSON.stringify({
    name: 'turn_tide', description: 'Turns it.', roll: { min: 0, max: 1 },
    outcomes: [{ when: true, state: 'success', message: 'The tide turns.' }],
    effects: [{ target: 'state.tide', value: 2 }],
  }));
  await w.turn(() => w.use('run_custom', { tool: 'turn_tide' }), [w.projectStore]);
  expect((await repos().projects.findById(w.project.id))!.state).toEqual({ tide: 1 });
  const [note, ...more] = await w.notes();
  expect(more).toEqual([]);
  expect(note).toMatchObject({ sender: 'pascal', to: null });
  await sound(w, note);
});

describe('a document that a custom tool files', () => {
  const TITLE = 'Who poisoned the Duke';
  /** Ottoline deals a tool that files a document, and beside it whatever else. */
  async function files(w: World, { secret, into, more = [], stores = [], taken = false }: {
    secret: boolean; into: 'character' | 'project'; more?: unknown[]; stores?: string[]; taken?: boolean;
  }) {
    await writeDatabaseDocument(w.ottoline.vault, 'Tools/ask_oracle.tool.json', JSON.stringify({
      name: 'ask_oracle', description: 'Asks it.', roll: { min: 0, max: 1 },
      outcomes: [{ when: true, state: 'success', message: 'The oracle nods.' }],
      effects: [...more, { file: { store: into, folder: 'Findings', title: TITLE, content: 'It was the butler.' } }],
    }));
    const store = into === 'character' ? w.ottoline.vault : w.projectStore;
    let filed = '';
    await w.turn(() => w.use('run_custom', { tool: 'ask_oracle', private: secret }), stores, async (writes) => {
      const all = writes.map(({ args }) => (args[0] as { relativePath?: string } | undefined)?.relativePath ?? '').filter((at) => at.startsWith('Findings/'));
      filed = all.at(-1)!;
      expect(filed).toContain(TITLE);
      if (taken) for (const at of all) await writeDatabaseDocument(store, at, 'Somebody else\'s.');
    });
    return { notes: await w.notes(), text: async () => (await readDatabaseDocument(store, filed).catch(() => null))?.content ?? null };
  }
  /** Neither the title nor anything else of the document is in what anybody reads in the chat. */
  async function namesNothing(w: World) {
    for (const who of [w.ottoline, w.barnaby]) {
      const rows = seatReadableRows(await repos().chats.getMessages(w.chatId) as never, who.seat) as unknown as Array<{ content?: string; opaqueContent?: string }>;
      const read = rows.map(({ content, opaqueContent }) => `${content}\n${opaqueContent}`).join('\n');
      for (const word of [TITLE, 'Findings', 'butler', 'qtap://']) expect(read).not.toContain(word);
    }
  }

  it.each([
    ['private', 'character'], ['private', 'project'], ['public', 'character'], ['public', 'project'],
  ] as const)('by a %s roll into a frozen %s store: Pascal tells those who read the roll, and names nothing', async (roll, into) => {
    const w = await world();
    const { notes: [note, ...more] } = await files(w, { secret: roll === 'private', into, stores: [into === 'character' ? w.ottoline.vault : w.projectStore] });
    expect(more).toEqual([]);
    expect(note).toMatchObject({ sender: 'pascal', to: roll === 'private' ? [w.ottoline.seat] : null });
    expect(note.opaque).toContain('a filed document) was not made');
    await sound(w, note);
    await namesNothing(w);
    expect((await readBy(w, w.barnaby)).includes('Not done:')).toBe(roll === 'public');
  });

  it('beside a change of the saved state: one note tells of both', async () => {
    const w = await world();
    const { notes: [note, ...more] } = await files(w, { secret: false, into: 'project', more: [{ target: 'state.tide', value: 2 }], stores: [w.projectStore] });
    expect((await repos().projects.findById(w.project.id))!.state).toEqual({ tide: 1 });
    expect(more).toEqual([]);
    expect(note).toMatchObject({ sender: 'pascal', to: null });
    expect(note.opaque).toMatch(/saved state, a fact sheet, an object or a filed document/);
    await sound(w, note);
    await namesNothing(w);
  });

  it.each(['private', 'public'] as const)('by a %s roll, whose name another file took meanwhile: told in the same way, and not as a store that is shut', async (roll) => {
    const w = await world();
    const { notes: [note, ...more], text } = await files(w, { secret: roll === 'private', into: 'project', taken: true });
    expect(await text()).toBe('Somebody else\'s.');
    expect(more).toEqual([]);
    expect(note).toMatchObject({ sender: 'pascal', to: roll === 'private' ? [w.ottoline.seat] : null });
    expect(note.opaque).toMatch(/^Not done: one or more documents that a custom tool was to file were not filed\. Each name that was drawn was already taken/);
    for (const said of [note.content, note.opaque]) expect(said).not.toMatch(/stopped taking changes|locked|Scriptorium|Project Files|\.md/);
    await namesNothing(w);
  });

  it('two of one roll, whose names were both taken: one note, true of both', async () => {
    const w = await world();
    const { notes: [note, ...more] } = await files(w, {
      secret: true, into: 'project', taken: true, more: [{ file: { store: 'project', folder: 'Findings', title: 'Who fled', content: 'The butler.' } }],
    });
    expect(more).toEqual([]);
    expect(note.to).toEqual([w.ottoline.seat]);
    for (const said of [note.content, note.opaque]) expect(said).toContain('one or more documents that a custom tool was to file were not filed');
    await namesNothing(w);
  });

  it('whose name was taken, beside a fact sheet in a frozen vault: one note gives both reasons', async () => {
    const w = await world();
    const { notes: [note, ...more] } = await files(w, {
      secret: true, into: 'project', taken: true, more: [{ target: 'metadata.luck', value: 9 }], stores: [w.ottoline.vault],
    });
    expect(more).toEqual([]);
    expect(note).toMatchObject({ sender: 'pascal', to: [w.ottoline.seat] });
    expect(note.opaque).toMatch(/was not made; one or more documents that a custom tool was to file were not filed/);
    await sound(w, note);
    await namesNothing(w);
  });
});

describe('an object that a custom tool\'s effect makes', () => {
  /** A tool whose roll hands over the torch, and beside it whatever else. */
  async function handsOver(w: World, equip: boolean, more: unknown[] = []) {
    const at = '2026-01-01T00:00:00.000Z';
    await writeDatabaseDocument(w.projectStore, 'Inventory/Project Torch.json', JSON.stringify({
      id: randomUUID(), kind: 'item', name: 'torch', title: 'Project Torch', isArchetype: true, createdAt: at, updatedAt: at,
    }));
    await writeDatabaseDocument(w.ottoline.vault, 'Tools/draw_torch.tool.json', JSON.stringify({
      name: 'draw_torch', description: 'Hands it over.', roll: { min: 0, max: 1 },
      outcomes: [{ when: true, state: 'success', message: 'A light in the dark.' }],
      effects: [{ inventory: { action: 'pick_up', items: ['Project Torch'], equip } }, ...more],
    }));
    await w.turn(() => w.use('run_custom', { tool: 'draw_torch', private: true }), [w.ottoline.vault, w.projectStore]);
    expect(((await w.chat()).equippedInventory as Record<string, string[]> | null)?.[w.ottoline.id] ?? []).toEqual([]);
    return w.notes();
  }

  it('and that the room read was picked up is told to the room by its name, though the roll was private', async () => {
    const w = await world();
    const [note, ...more] = await handsOver(w, true);
    expect(await readBy(w, w.barnaby)).toContain('picks up Project Torch');
    expect(more).toEqual([]);
    expect(note).toMatchObject({ sender: 'pascal', to: null });
    expect(note.opaque).toMatch(/^Not done: "Project Torch" was not made, and nobody has it\. /);
    expect(await readBy(w, w.barnaby)).toContain('\\"Project Torch\\" was not made');
    await sound(w, note);
  });

  it('and what else the roll was to do is told, without a name, to those who read the roll', async () => {
    const w = await world();
    const notes = await handsOver(w, true, [{ target: 'state.tide', value: 2 }]);
    expect(notes).toHaveLength(2);
    const whispered = notes.find(({ to }) => to !== null)!;
    expect(whispered.to).toEqual([w.ottoline.seat]);
    expect(whispered.opaque).toMatch(/^Not done: a change that a custom tool was to make/);
    expect(whispered.content + whispered.opaque).not.toContain('Torch');
  });

  it('where the one it replaces could not be given away is no filing: the room is told that it was not saved', async () => {
    const w = await world();
    const at = '2026-01-01T00:00:00.000Z';
    await writeDatabaseDocument(w.projectStore, 'Inventory/Lamp pattern.json', JSON.stringify({
      id: randomUUID(), kind: 'item', name: 'lamp', title: 'A brass lamp', isArchetype: true, createdAt: at, updatedAt: at,
    }));
    await writeDatabaseDocument(w.ottoline.vault, 'Tools/light_up.tool.json', JSON.stringify({
      name: 'light_up', description: 'Lights it.', roll: { min: 0, max: 1 },
      outcomes: [{ when: true, state: 'success', message: 'A light in the dark.' }],
      effects: [{ inventory: { action: 'pick_up', items: ['lamp'], equip: true } }],
    }));
    const own = (await resolveInventoryLocation('character', w.ottoline.id, repos()))!;
    const old = await createInventoryItem(repos(), own, { title: 'A brass lamp', kind: 'item' } as never);
    await repos().chats.setEquippedInventory(w.chatId, w.ottoline.id, [old.id]);
    await w.turn(async () => {
      await w.use('inventory_give', { ref: old.id, to: w.barnaby.name });
      await w.use('run_custom', { tool: 'light_up', private: true });
    }, [w.barnaby.vault]);

    const notes = await w.notes();
    for (const { content, opaque } of notes) expect(content + opaque).not.toMatch(/was to file|name that was drawn|label drawn/);
    // The gift, by Pascal, and the new lamp, by the Librarian: both to the room, which had read of both.
    expect(notes.map(({ sender, to }) => [sender, to]).sort()).toEqual([['librarian', null], ['pascal', null]]);
    expect(notes.find(({ sender }) => sender === 'pascal')!.opaque).toContain('"A brass lamp" was not handed over');
    for (const who of [w.ottoline, w.barnaby]) {
      const read = await readBy(w, who);
      expect(read).toContain('picks up A brass lamp');
      expect(read).toContain(JSON.stringify(notes.find(({ sender }) => sender === 'librarian')!.opaque).slice(1, -1));
    }
    expect((await readDatabaseDocument(w.ottoline.vault, 'Inventory/A brass lamp.json')).content).toContain(old.id);
  });

  it('and that the room had not read of is named to nobody', async () => {
    const w = await world();
    const [note, ...more] = await handsOver(w, false);
    expect(more).toEqual([]);
    expect(note.to).toEqual([w.ottoline.seat]);
    expect(note.content + note.opaque).not.toContain('Torch');
  });
});

it('a folder that a document tool made, of which the Librarian had told: she says that it was not', async () => {
  const w = await world();
  await w.turn(() => w.use('doc_create_folder', { scope: 'project', path: 'Charts' }), [w.projectStore]);
  const [note, ...more] = await w.notes();
  expect(more).toEqual([]);
  expect(note).toMatchObject({ sender: 'librarian', to: null });
  await sound(w, note);
});

it('a document is told of once, by the Librarian\'s own note', async () => {
  const w = await world();
  await w.turn(() => w.use('doc_write_file', { scope: 'project', path: 'Charts/tides.md', content: 'In.' }), [w.projectStore]);
  const notes = await w.notes();
  expect(notes).toHaveLength(1);
  expect(notes[0]).toMatchObject({ sender: 'librarian', opaque: expect.stringMatching(/^Change not saved: .*"tides\.md"/) });
});

it('twenty of a kind in one turn are one note, with a few of their names and the number of the rest', async () => {
  const w = await world();
  await w.turn(async () => {
    for (let i = 1; i <= 20; i++) await w.use('inventory_create', { name: 'medal', title: `Order of the Quay ${i}` });
    await w.use('send_mail', { character: w.barnaby.name, message: 'One.' });
    await w.use('send_mail', { character: w.barnaby.name, message: 'Two.' });
  }, [w.ottoline.vault, w.barnaby.vault]);
  const notes = await w.notes();
  expect(notes.map(({ sender }) => sender).sort()).toEqual(['pascal', 'suparna']);
  const { opaque } = notes.find(({ sender }) => sender === 'pascal')!;
  expect(opaque).toContain('"Order of the Quay 1"');
  expect(opaque).toContain('and 15 more');
  expect(opaque.length).toBeLessThan(700);
});

it('nothing is said when the stores take their writes, and every store write of a tool carries the call it is of', async () => {
  const w = await world();
  const writes = await w.turn(async () => {
    await w.use('inventory_create', { name: 'lantern', equip: true });
    await w.use('send_mail', { character: w.barnaby.name, message: 'All is well.' });
    await w.use('state', { operation: 'set', context: 'project', path: 'tide', value: 2 });
  }, []);
  expect(await w.notes()).toEqual([]);
  const stored = writes.filter(({ method }) => method.startsWith('docMount') || method === 'projects.update');
  expect(stored.length).toBeGreaterThan(2);
  expect(stored.every((write) => typeof write.toolCall?.call === 'string')).toBe(true);
});

describe('any write into a store that a job can buffer', () => {
  /** A write of this method that names the frozen store, whichever way it names one. */
  async function writeOf(method: string, ids: { store: string; link: string; folder: string; chunk: string }): Promise<ChildWritePayload> {
    const at = { mountPointId: ids.store, relativePath: 'notes.md', content: 'Text.', createOnly: true };
    const shapes: unknown[][] = [[at], [[at]], [ids.store], [ids.link], [ids.folder], [ids.chunk], ['x', at], ['x', 'x', ids.link], ['x', 'x', ids.store]];
    const shutStoreOf = shutStoresOfBatch();
    for (const args of shapes) {
      const write = { method, args };
      if (await shutStoreOf(write).catch(() => null)) return write;
    }
    throw new Error(`No shape of ${method} names a store`);
  }

  it('is told to the chat when it is not made, whatever method and tool it is of', async () => {
    const w = await world();
    const store = w.projectStore;
    await writeDatabaseDocument(store, 'Charts/quay.md', 'The quay.');
    const link = (await repos().docMountFileLinks.findByMountPointAndPath(store, 'Charts/quay.md'))!;
    const folder = (await repos().docMountFolders.findByMountPointAndPath(store, 'Charts'))!;
    const chunk = (await repos().docMountChunks.create({ linkId: link.id, mountPointId: store, chunkIndex: 0, content: 'The quay.', tokenCount: 2 } as never)).id;
    await freeze(store);
    const silent: string[] = [];
    let told = 0;
    for (const method of Object.keys(CHANGES)) {
      const write = await writeOf(method, { store, link: link.id, folder: folder.id, chunk });
      // By a tool that no table knows, whose folder is all it made or not.
      const tool = method === 'docMountFolders.create' ? 'doc_create_folder' : 'some_new_tool';
      await applyWritesUnsafe('job-turn', [{ ...write, toolCall: { call: randomUUID(), tool, callerId: w.ottoline.seat } }], 'AUTONOMOUS_ROOM_TURN', w.chatId);
      const now = (await w.notes()).length;
      if (now !== told + 1) silent.push(method);
      told = now;
    }
    expect(silent).toEqual([]);
  });

  it('of no tool is told to nobody', async () => {
    const w = await world();
    await freeze(w.projectStore);
    await applyWritesUnsafe('job-turn', [{ method: 'docMountFolders.create', args: [{ mountPointId: w.projectStore, path: 'Charts', name: 'Charts' }] }], 'AUTONOMOUS_ROOM_TURN', w.chatId);
    expect(await w.notes()).toEqual([]);
  });
});

it('a letter to a disguise names the disguise, and never whose postbox takes its letters', async () => {
  const w = await world();
  await freeze(w.barnaby.vault);
  const content = composeLetterContent({
    from: w.ottoline.name, fromCharacterId: w.ottoline.id, sentAt: '2026-01-01T00:00:00.000Z', alerted: false, inReplyTo: null,
    forDisguiseId: randomUUID(), forDisguiseName: 'The Grey Pilot', deliveredToCharacterId: w.barnaby.id, character_read: false,
  }, 'Midnight.');
  await applyWritesUnsafe('job-turn', [{
    method: 'docMountFileLinks.linkDocumentContent', args: [{ mountPointId: w.barnaby.vault, relativePath: 'Mail/1-from-ottoline.md', content }],
    toolCall: { call: randomUUID(), tool: 'send_mail', callerId: w.ottoline.seat },
  }], 'AUTONOMOUS_ROOM_TURN', w.chatId);
  const [note] = await w.notes();
  expect(note.opaque).toContain('the letter to The Grey Pilot was not delivered');
  expect(note.opaque + note.content).not.toContain('Barnaby');
});

/** A garment file in Ottoline's wardrobe, and what two chats have her wear. */
async function dressed(w: World, idLine: string) {
  const relativePath = 'Wardrobe/Straw Hat.md';
  const content = `---\n${idLine}title: The Straw Hat\ntypes: [top]\n---\n\nFrayed at the brim.\n`;
  await writeDatabaseDocument(w.ottoline.vault, relativePath, content);
  const hat = wardrobeItemIdForDocument({ mountPointId: w.ottoline.vault, relativePath, content });
  const other = (await repos().chats.create({ userId: SINGLE_USER_ID, title: 'Another pier', tags: [], participants: [] } as never)).id;
  const slots = { top: [hat], bottom: [], footwear: [], accessories: [] } as never;
  for (const chatId of [w.chatId, other]) await repos().chats.setEquippedOutfit(chatId, w.ottoline.id, slots);
  const worn = async () => Promise.all([w.chatId, other].map(async (chatId) =>
    Object.values(((await repos().chats.findById(chatId))!.equippedOutfit as Record<string, Record<string, string[]>>)[w.ottoline.id]).flat().includes(hat)));
  return { hat, worn };
}

/** What Ottoline wears in the turn's own chat. */
const slotsOf = async (w: World) => ((await w.chat()).equippedOutfit as unknown as Record<string, Record<string, string[]>>)[w.ottoline.id];

describe('a garment that is there stays on whoever wears it, in every chat', () => {
  const cape = { title: 'The Oilskin Cape', description: 'Yellow.', types: ['top'] };

  it.each([
    ['with no id in its file', ''],
    ['with an id in its file that is no UUID', 'id: my-hat\n'],
    // The wardrobe reads `id` alone, so these two have an id made from where the file is.
    ['with a key that is written ID', `ID: ${randomUUID()}\n`],
    ['with a key that is written Id', `Id: ${randomUUID()}\n`],
  ])('%s, when another is made and its vault is frozen', async (_how, idLine) => {
    const w = await world();
    const { worn } = await dressed(w, idLine);
    const writes = await w.turn(() => w.use('wardrobe_create', cape), [w.ottoline.vault]);
    // The new garment's save rewrites the hat's file, to put its id in it.
    expect(JSON.stringify(writes)).toContain('The Straw Hat');
    expect(await worn()).toEqual([true, true]);
    const [note, ...more] = await w.notes();
    expect(more).toEqual([]);
    expect(note.opaque).toMatch(/^Not done: "The Oilskin Cape" was not made, and nobody owns or wears it\. /);
    // Nobody changed the hat, and nobody is told that anybody did.
    expect(note.content + note.opaque).not.toContain('Straw Hat');
  });

  it('in a wardrobe that is still one wardrobe.json, when another is made and its vault is frozen', async () => {
    const w = await world();
    const hat = randomUUID();
    const at = '2026-01-01T00:00:00.000Z';
    await writeDatabaseDocument(w.ottoline.vault, 'wardrobe.json', JSON.stringify({
      items: [{ id: hat, characterId: w.ottoline.id, title: 'The Straw Hat', types: ['top'], componentItemIds: [], createdAt: at, updatedAt: at }],
    }));
    await repos().chats.setEquippedOutfit(w.chatId, w.ottoline.id, { top: [hat], bottom: [], footwear: [], accessories: [] } as never);
    const writes = await w.turn(() => w.use('wardrobe_create', { ...cape, types: ['bottom'], equip_now: true }), [w.ottoline.vault]);
    expect(JSON.stringify(writes)).toContain('The Straw Hat');
    expect(await slotsOf(w)).toMatchObject({ top: [hat], bottom: [] });
    const [note, ...more] = await w.notes();
    expect(more).toEqual([]);
    expect(note.to).toBeNull();
    expect(note.opaque).toMatch(/^Not done: "The Oilskin Cape" was not made, and nobody owns or wears it\. /);
  });

  it('with 1,200 others that the save writes again, and the one that was never made is taken off and told', async () => {
    const w = await world();
    for (let i = 0; i < 1200; i++) {
      await writeDatabaseDocument(w.ottoline.vault, `Wardrobe/Scarf ${i}.md`, `---\ntitle: Scarf ${i}\ntypes: [accessories]\n---\nWool.\n`);
    }
    const { worn } = await dressed(w, '');
    const writes = await w.turn(() => w.use('wardrobe_create', { ...cape, types: ['bottom'], equip_now: true }), [w.ottoline.vault]);
    expect(writes.filter(({ method }) => method === 'docMountFileLinks.linkDocumentContent').length).toBeGreaterThan(1200);
    expect(await worn()).toEqual([true, true]);
    expect((await slotsOf(w)).bottom).toEqual([]);
    const [note, ...more] = await w.notes();
    expect(more).toEqual([]);
    expect(note).toMatchObject({ sender: 'aurora', to: null });
    expect(note.opaque).toMatch(/^Not done: "The Oilskin Cape" was not made, and nobody owns or wears it\. /);
  }, 240_000);

  it.each([
    ['wardrobe cannot be read', /l\.mountPointId IN[\s\S]*LIKE/],
    ['other stores cannot be searched', /instr\(d\.content/],
  ])('when the %s, and the note names nothing that was not looked up', async (_what, sqlOf) => {
    const w = await world();
    const { worn } = await dressed(w, '');
    let replaying = false;
    const { error, hits } = await whileReadsFail(getRawMountIndexDatabase()!,
      (sql, args) => replaying && sqlOf.test(sql) && args.some((arg) => typeof arg === 'string' && /^Wardrobe\/.*md$/.test(arg)),
      () => w.turn(() => w.use('wardrobe_create', { ...cape, types: ['bottom'], equip_now: true }), [w.ottoline.vault], () => { replaying = true; }));
    expect([error, hits]).toEqual([undefined, 1]);
    expect(await worn()).toEqual([true, true]);
    // Whether the cape was made is not known, so it stays where the turn left it.
    expect((await slotsOf(w)).bottom).toHaveLength(1);
    const [note, ...more] = await w.notes();
    expect(more).toEqual([]);
    expect(note).toMatchObject({ sender: 'aurora', to: [w.ottoline.seat] });
    expect(note.opaque).toMatch(/^Not done: a change to a wardrobe was not made\. /);
    expect(note.content + note.opaque).not.toContain('Cape');
  });

  it('when a store that takes writes drops the whole turn\'s, and what was never made is taken off', async () => {
    const w = await world();
    const { worn } = await dressed(w, '');
    const held = () => getRawMountIndexDatabase()!.exec(`CREATE TEMP TRIGGER held BEFORE INSERT ON doc_mount_file_links WHEN NEW.relativePath LIKE '%Cape%' BEGIN SELECT RAISE(ABORT, 'held'); END`);
    try {
      await w.turn(async () => {
        await w.use('wardrobe_create', { ...cape, types: ['bottom'], equip_now: true });
        await w.use('inventory_create', { name: 'lantern', equip: true });
      }, [], held);
    } finally {
      getRawMountIndexDatabase()!.exec('DROP TRIGGER IF EXISTS held');
    }
    expect(await worn()).toEqual([true, true]);
    const { equippedOutfit, equippedInventory } = (await w.chat()) as unknown as { equippedOutfit: Record<string, Record<string, string[]>>; equippedInventory?: Record<string, string[]> };
    expect(equippedOutfit[w.ottoline.id].bottom).toEqual([]);
    expect(equippedInventory?.[w.ottoline.id] ?? []).toEqual([]);
    // The Librarian tells of the turn's changes as a whole, once.
    expect((await w.notes()).map(({ sender }) => sender)).toEqual(['librarian']);
  });
});

describe('a document that is closed to characters', () => {
  const secret = '---\ncharacter_read: false\n---\n\nThe vault opens at midnight.';

  it('is not lost in silence: the operator reads which file, and the writer that it was not saved', async () => {
    const w = await world();
    await w.turn(() => w.use('doc_write_file', { scope: 'project', path: 'Charts/tides.md', content: secret }), [w.projectStore]);
    const notes = await w.notes();
    expect(notes.map(({ sender }) => sender)).toEqual(['librarian', 'librarian']);
    const [operator] = notes.filter(({ to }) => to?.includes(SINGLE_USER_ID));
    const [writer] = notes.filter(({ to }) => to?.includes(w.ottoline.seat));
    expect([operator.to, writer.to]).toEqual([[SINGLE_USER_ID], [w.ottoline.seat]]);
    expect(operator.opaque).toContain('"Charts/tides.md"');
    expect(operator.opaque).toContain((await repos().docMountPoints.findById(w.projectStore))!.name);
    expect(writer.opaque).toContain('was not saved');
    await sound(w, writer);
    expect(writer.content + writer.opaque).not.toMatch(/tides|Charts/);
    expect(JSON.stringify(notes)).not.toContain('midnight');
    // No character's next turn reads the file's name.
    for (const seat of [w.ottoline.seat, w.barnaby.seat]) {
      expect(JSON.stringify(seatReadableRows(await repos().chats.getMessages(w.chatId) as never, seat))).not.toContain('Charts/tides.md');
    }
  });

  it('is told of beside one that is open, whose note is the usual one', async () => {
    const w = await world();
    await w.turn(async () => {
      await w.use('doc_write_file', { scope: 'project', path: 'Charts/tides.md', content: secret });
      await w.use('doc_write_file', { scope: 'project', path: 'Charts/moon.md', content: 'Full.' });
    }, [w.projectStore]);
    const notes = await w.notes();
    expect(notes).toHaveLength(3);
    expect(notes.filter(({ to }) => to === null).map(({ opaque }) => opaque)).toEqual([expect.stringContaining('"moon.md"')]);
  });

  it('is told of when somebody else had the path meanwhile, and not as a frozen store', async () => {
    const w = await world();
    await w.turn(() => w.use('doc_write_file', { scope: 'project', path: 'Charts/tides.md', content: secret }), [],
      () => writeDatabaseDocument(w.projectStore, 'Charts/tides.md', 'Mine.'));
    const notes = await w.notes();
    expect(notes).toHaveLength(2);
    expect(notes.map(({ opaque }) => opaque).join()).not.toMatch(/stopped taking changes/);
  });
});

/** What the next turn of a seat reads. */
const readBy = async (w: World, { seat }: Person) => JSON.stringify(seatReadableRows(await repos().chats.getMessages(w.chatId) as never, seat));

describe('a note names what its call was about, and nothing that was only written again beside it', () => {
  const SECRETS = 7;
  /** Garments that the operator wrote by hand, so that any save of the wardrobe writes them again. */
  const secretHats = async (vault: string, closed: boolean, withId: boolean) => {
    for (let i = 0; i < SECRETS; i++) {
      await writeDatabaseDocument(vault, `Wardrobe/Secret Hat ${i}.md`,
        `---\n${withId ? `id: ${randomUUID()}\n` : ''}${closed ? 'character_read: false\n' : ''}types: [top]\ntitle: "Secret Hat ${i}"\n---\nPlain.`);
    }
  };
  const cape = { title: 'The Oilskin Cape', description: 'Yellow.', types: ['top'] };

  it.each([[false, false], [false, true], [true, false], [true, true]])('garments (closed to characters: %s, with an id: %s): nobody reads of them, and the room of the cape it saw put on', async (closed, withId) => {
    const w = await world();
    await secretHats(w.ottoline.vault, closed, withId);
    const writes = await w.turn(() => w.use('wardrobe_create', { ...cape, equip_now: true }), [w.ottoline.vault]);
    expect(JSON.stringify(writes)).toContain('Secret Hat');
    for (const person of [w.ottoline, w.barnaby]) {
      const read = await readBy(w, person);
      expect(read).not.toContain('Secret Hat');
      expect(read).toContain('\\"The Oilskin Cape\\" was not made');
    }
    expect(JSON.stringify(await w.notes())).not.toMatch(/Secret Hat|\d+ more/);
  });

  it('garments of the one a new one was for: whoever made it reads nothing of them', async () => {
    const w = await world();
    await secretHats(w.barnaby.vault, false, false);
    await w.turn(() => w.use('wardrobe_create', { ...cape, recipient: w.barnaby.name }), [w.barnaby.vault]);
    const [note, ...more] = await w.notes();
    expect(more).toEqual([]);
    expect(note).toMatchObject({ sender: 'aurora', to: [w.ottoline.seat] });
    expect(note.opaque).toContain('"The Oilskin Cape" was not made');
    expect(note.content + note.opaque).not.toContain('Secret Hat');
    expect(await readBy(w, w.barnaby)).not.toContain('Oilskin');
  });

  it('a change to a garment that is there is told to the one who made it, and of that garment alone', async () => {
    const w = await world();
    await secretHats(w.ottoline.vault, false, false);
    const { hat } = await dressed(w, `id: ${randomUUID()}\n`);
    await w.turn(() => w.use('wardrobe_update', { item_id: hat, description: 'Mended.' }), [w.ottoline.vault]);
    const [note, ...more] = await w.notes();
    expect(more).toEqual([]);
    expect(note.to).toEqual([w.ottoline.seat]);
    expect(note.opaque).toMatch(/^Not done: the change to "The Straw Hat" was not saved\. /);
  });

  /** Objects that the operator wrote by hand. */
  const secretVials = async (vault: string) => {
    const at = '2026-01-01T00:00:00.000Z';
    for (let i = 0; i < SECRETS; i++) {
      await writeDatabaseDocument(vault, `Inventory/Secret Vial ${i}.json`,
        JSON.stringify({ title: `Secret Vial ${i}`, id: randomUUID(), kind: 'item', name: `vial${i}`, createdAt: at, updatedAt: at }));
    }
  };

  it('objects', async () => {
    const w = await world();
    await secretVials(w.ottoline.vault);
    const writes = await w.turn(() => w.use('inventory_create', { name: 'lantern', title: 'The Harbour Lantern', equip: true }), [w.ottoline.vault]);
    expect(JSON.stringify(writes)).toContain('Secret Vial');
    const [note, ...more] = await w.notes();
    expect(more).toEqual([]);
    expect(note.opaque).toMatch(/^Not done: "The Harbour Lantern" was not made, and nobody has it\. /);
    expect(JSON.stringify(note)).not.toContain('Secret Vial');
  });

  it('a gift: the room reads of the gift, and not of what else its giver and its receiver own', async () => {
    const w = await world();
    for (const { vault } of [w.ottoline, w.barnaby]) await secretVials(vault);
    const own = (await resolveInventoryLocation('character', w.ottoline.id, repos()))!;
    const lamp = await createInventoryItem(repos(), own, { title: 'A brass lamp', kind: 'item' } as never);
    const writes = await w.turn(() => w.use('inventory_give', { ref: lamp.id, to: w.barnaby.name }), [w.barnaby.vault]);
    expect(JSON.stringify(writes)).toContain('Secret Vial');
    const [note, ...more] = await w.notes();
    expect(more).toEqual([]);
    expect(note.opaque).toMatch(/^Not done: "A brass lamp" was not handed over and is still with the one who had it\. /);
    expect(note.content + note.opaque).not.toContain('Secret Vial');
  });

  it('a folder that no character may know of is not told to the room', async () => {
    const w = await world();
    await freeze(w.projectStore);
    await applyWritesUnsafe('job-turn', [{
      method: 'docMountFolders.create', args: [{ mountPointId: w.projectStore, path: 'Disguises/Pilots', name: 'Pilots' }],
      toolCall: { call: randomUUID(), tool: 'doc_create_folder', callerId: w.ottoline.seat },
    }], 'AUTONOMOUS_ROOM_TURN', w.chatId);
    expect((await w.notes()).map(({ to }) => to)).toEqual([[w.ottoline.seat]]);
  });
});

it('a garment that is gone is not found in a file at the same path of another store', async () => {
  const w = await world();
  const relativePath = 'Wardrobe/Straw Hat.md';
  const content = '---\ntitle: The Straw Hat\ntypes: [top]\n---\nFrayed.\n';
  await writeDatabaseDocument(w.barnaby.vault, relativePath, content);
  const id = wardrobeItemIdForDocument({ mountPointId: w.ottoline.vault, relativePath, content });
  await repos().chats.setEquippedOutfit(w.chatId, w.ottoline.id, { top: [id], bottom: [], footwear: [], accessories: [] } as never);
  await freeze(w.ottoline.vault);
  await freeze(w.barnaby.vault);
  // One batch that left out a write in each of the two stores.
  await applyWritesUnsafe('job-turn', [w.ottoline.vault, w.barnaby.vault].map((mountPointId) => ({
    method: 'docMountFileLinks.linkDocumentContent', args: [{ mountPointId, relativePath, content }],
    toolCall: { call: randomUUID(), tool: 'wardrobe_create', callerId: w.ottoline.seat },
  })), 'AUTONOMOUS_ROOM_TURN', w.chatId);
  const outfit = (await w.chat()).equippedOutfit as unknown as Record<string, Record<string, string[]>>;
  expect(outfit[w.ottoline.id].top).toEqual([]);
});

it('an object made and given away in one turn is with its receiver: nobody is told that it was not made', async () => {
  const w = await world();
  await w.turn(async () => {
    const made = await w.use('inventory_create', { name: 'lantern', title: 'The Harbour Lantern' });
    const id = /[0-9a-f]{8}-[0-9a-f-]{27}/.exec(JSON.stringify(made))![0];
    await w.use('inventory_give', { ref: id, to: w.barnaby.name });
  }, [w.ottoline.vault]);
  const files = (await repos().docMountDocuments.findByMountPointId(w.barnaby.vault)).filter(({ relativePath }) => relativePath.startsWith('Inventory/'));
  expect(files.map(({ content }) => content).join()).toContain('The Harbour Lantern');
  expect(await w.notes()).toEqual([]);
});

describe('a picture that keep_image keeps is stored at once, by the parent', () => {
  it.each(['before', 'after'] as const)('and with the vault frozen %s the call, what the tool said is so', async (when) => {
    const w = await world();
    const data = Buffer.from(`a picture ${counter}`);
    const picture = (await repos().docMountFileLinks.linkBlobContent({
      mountPointId: w.projectStore, relativePath: 'lamp.png', fileName: 'lamp.png', folderId: null, originalFileName: 'lamp.png', normalizeImages: false,
      originalMimeType: 'image/png', storedMimeType: 'image/png', sha256: sha256OfBuffer(data), description: '', data,
      linkMeta: { meta: { category: 'IMAGE', source: 'UPLOADED', tags: [] }, subjects: [] },
    } as never)).link.id;
    jest.mocked(callHost).mockImplementation(async (_method, input) => {
      be('parent');
      try { return await saveImageToAlbumOnHost(input as never); } finally { be('child'); }
    });
    if (when === 'before') await freeze(w.ottoline.vault);
    let answer = '';
    await w.turn(async () => { answer = await w.use('keep_image', { uuid: picture }).then(() => 'kept', (error: Error) => (/cannot be changed right now|frozen/.test(error.message) ? 'refused' : error.message)); }, when === 'after' ? [w.ottoline.vault] : []);
    const album = (await repos().docMountFileLinks.findByMountPointId(w.ottoline.vault)).filter(({ relativePath }) => relativePath.startsWith('photos/'));
    expect([answer, album.length]).toEqual(when === 'before' ? ['refused', 0] : ['kept', 1]);
    expect(await w.notes()).toEqual([]);
  });
});
