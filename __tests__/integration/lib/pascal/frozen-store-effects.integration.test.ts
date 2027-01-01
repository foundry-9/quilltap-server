/**
 * An effect of a custom tool whose document store is frozen is refused, and the run's
 * outcome says so (refactor 5.1, S9.P33, #1512): in the text the model reads and on
 * Pascal's own line, without the name of a key, a store or a file.
 */

jest.unmock('@/lib/auth/session');
jest.unmock('@/lib/file-storage/character-vault-bridge');
jest.mock('fontkit', () => ({}));
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));
jest.mock('@/lib/mount-index/db-store-events', () => ({
  ...jest.requireActual('@/lib/mount-index/db-store-events'), onDocumentWritten: jest.fn(),
}));

import '../../../helpers/real-instance-mocks';
import crypto, { randomUUID } from 'crypto';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { createInventoryItem } from '@/lib/inventory/item-mutations';
import { resolveInventoryLocation } from '@/lib/inventory/location';
import { ensureBuiltInStores } from '@/lib/mount-index/built-in-stores';
import { writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { getRepositories } from '@/lib/repositories/factory';
import { executeRunCustomTool, formatRunCustomResults } from '@/lib/tools/handlers/run-custom-handler';

let instance: RealInstance;
let characterId: string, vault: string, projectId: string, projectStore: string, chatId: string, seat: string;
let counter = 0;
const repos = () => getRepositories();

beforeAll(async () => {
  instance = await startRealInstance('frozen-store-effects', { template: true });
  if (!(await repos().users.findById(SINGLE_USER_ID))) {
    await repos().users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
  await ensureBuiltInStores();
}, 240_000);
afterAll(async () => { await instance?.stop(); });

beforeEach(async () => {
  counter += 1;
  characterId = (await repos().characters.create({ userId: SINGLE_USER_ID, name: `Ottoline Marsh ${counter}`, metadata: { luck: 1 } } as never)).id;
  vault = (await repos().characters.findByIdRaw(characterId))!.characterDocumentMountPointId!;
  projectId = (await repos().projects.create({ name: `Survey ${counter}`, state: { traitor: 'nobody' }, allowAnyCharacter: true } as never)).id;
  projectStore = (await repos().projects.findByIdRaw(projectId))!.officialMountPointId!;
  const general = (await resolveInventoryLocation('general', null, repos()))!;
  if (counter === 1) await createInventoryItem(repos(), general, { name: 'torch', kind: 'item', isArchetype: true } as never);
  seat = randomUUID();
  const at = '2026-01-01T00:00:00.000Z';
  chatId = (await repos().chats.create({
    userId: SINGLE_USER_ID, title: 'The pier', tags: [], projectId,
    participants: [{ id: seat, type: 'CHARACTER', characterId, controlledBy: 'llm', status: 'active', displayOrder: 0, isActive: true, createdAt: at, updatedAt: at }],
  } as never)).id;
});

async function run(effects: object[], over: object = {}) {
  await writeDatabaseDocument(vault, 'Tools/turn_tide.tool.json', JSON.stringify({
    name: 'turn_tide', description: 'Turns it.', roll: { min: 0, max: 1 },
    outcomes: [{ when: true, state: 'success', message: 'The tide turns.' }], effects, ...over,
  }));
  return async () => {
    const out = await executeRunCustomTool({ tool: 'turn_tide' }, { userId: SINGLE_USER_ID, chatId, characterId, projectId, callerParticipantId: seat } as never);
    expect([out.error ?? null, out.success]).toEqual([null, true]);
    const posted = (await repos().chats.getMessages(chatId)).filter((m) => (m as { systemKind?: string }).systemKind === 'custom-tool-result').at(-1) as unknown as
      { content: string; opaqueContent: string; pascalMeta: { effects?: Array<{ target: string }> } };
    return { read: formatRunCustomResults(out), posted, recorded: (posted.pascalMeta.effects ?? []).map(({ target }) => target) };
  };
}
const freeze = (store: string) => repos().docMountPoints.update(store, { enabled: false } as never);

const CASES = [
  { what: 'saved state', effect: { target: 'state.traitor', value: "'the mayor'" }, store: () => projectStore, said: 'the change to the saved state' },
  { what: 'the fact sheet', effect: { target: 'metadata.luck', value: 0 }, store: () => vault, said: 'the change to the character\'s fact sheet' },
  { what: 'an object', effect: { inventory: { action: 'pick_up', items: ['torch'] } }, store: () => vault, said: 'the change to what the character carries' },
  { what: 'a filed document', effect: { file: { store: 'project', folder: 'Findings', title: 'Tides', content: 'High.' } }, store: () => projectStore, said: 'the filing of a document' },
];

it.each(CASES)('$what in a frozen store: the model and the chat read that it did not happen', async ({ effect, store, said }) => {
  const deal = await run([effect, { log: 'The wheel was turned.' }]);
  await freeze(store());
  const { read, posted, recorded } = await deal();
  expect(read).toContain('The tide turns.');
  expect(read).toMatch(new RegExp(`Not applied: ${said} did not happen.* cannot be changed right now`));
  expect(posted.opaqueContent).toMatch(new RegExp(`Not applied: ${said} did not happen.* cannot be changed right now`));
  expect(posted.content).toContain(said);
  expect(posted.content).toMatch(/The cabinet is locked/);
  expect(recorded).toEqual(['log']);
  for (const text of [read, posted.content, posted.opaqueContent]) {
    expect(text).not.toMatch(/traitor|luck|Findings|qtap:|Survey|Marsh/);
  }
});

it('several are told in one sentence, and spoken by the character it is the plain one', async () => {
  const deal = await run([CASES[1].effect, CASES[2].effect, { target: 'metadata.mood', value: 1 }], { announceAsCharacter: true });
  await freeze(vault);
  const { read, posted } = await deal();
  expect(read.match(/Not applied:/g)).toHaveLength(1);
  expect(read).toContain('the change to the character\'s fact sheet and the change to what the character carries did not happen');
  expect(posted.content).toBe(posted.opaqueContent);
});

it('an outcome whose effects land says nothing more, and an effect that is skipped by design is not told', async () => {
  const { read, posted, recorded } = await (await run([CASES[1].effect, { inventory: { action: 'pick_up', items: ['no such thing'] } }]))();
  expect(read).toBe('turn_tide: The tide turns. [success]');
  expect(posted.content).toBe(posted.opaqueContent);
  expect(recorded).toEqual(['metadata.luck']);
});

it('documents whose every drawn name is taken are not filed, and the outcome says so without a name', async () => {
  const deal = await run([CASES[3].effect, CASES[3].effect]);
  const real = crypto.randomBytes.bind(crypto) as (size: number) => Buffer;
  const suffix = jest.spyOn(crypto, 'randomBytes').mockImplementation(((size: number) => (size === 2 ? Buffer.alloc(2, 1) : real(size))) as never);
  try {
    // Of two under one name the first lands.
    expect((await deal()).recorded).toEqual(['file.project']);
    const { read, posted, recorded } = await deal();
    expect(recorded).toEqual([]);
    for (const text of [read, posted.opaqueContent]) {
      expect(text).toContain('The tide turns.');
      expect(text).toMatch(/Not applied: one or more documents were not filed, whatever the outcome above says\. Each name that was drawn/);
    }
    expect(posted.content).toMatch(/Pascal is obliged to add that one or more documents were not filed/);
    for (const text of [read, posted.content, posted.opaqueContent]) expect(text).not.toMatch(/Findings|Tides|qtap:|Survey|locked|cannot be changed/);
  } finally {
    suffix.mockRestore();
  }
});
