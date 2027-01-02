/**
 * What a character's delete does beyond its pictures (refactor 5.1, S11.P4).
 * While its memories or an exclusive chat cannot be deleted, the character stays
 * and the answer is a failure. Once it has gone, it leaves its groups, the
 * rosters of projects and the partner fields of other characters; a step of that
 * which fails does not make the delete a failure.
 *
 * Refusals are made with a trigger and unreadable tables are damaged on disk, so
 * that each fails as SQLite fails it. Every delete goes through the route.
 */

jest.unmock('@/lib/auth/session');
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: () => true, waitForReady: async () => true, areMigrationsComplete: () => true,
    isPepperResolved: () => true, getPhase: () => 'complete', getPepperState: () => 'resolved',
    getStructuralProblems: () => [], getStartupStop: () => null, addMigrationWarning: () => undefined,
  },
}));
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));

const mockPublishRealtime = jest.fn();
jest.mock('@/lib/realtime/bus', () => ({
  ...jest.requireActual('@/lib/realtime/bus'),
  publishRealtime: (...args: unknown[]) => mockPublishRealtime(...args),
}));

import '../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';

import { startRealInstance, type RealInstance } from '../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { withAsyncTransaction } from '@/lib/database/async-transaction';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { outsideConnectionTurn } from '@/lib/database/connection-turn';
import { logger } from '@/lib/logger';
import { readDatabaseDocument, writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { getRepositories } from '@/lib/repositories/factory';
import { DELETE, GET } from '@/server/routes/v1/characters/[id]/route';
import { POST as postCharacters } from '@/server/routes/v1/characters/route';
import { GET as getGroup } from '@/server/routes/v1/groups/[id]/route';

jest.setTimeout(60_000);

let instance: RealInstance;
let counter = 0;
const repos = () => getRepositories();
const main = () => getRawDatabase()!;
const index = () => getRawMountIndexDatabase()!;
const AT = '2026-05-04T10:00:00.000Z';
type Handler = (request: Request, context: unknown) => Promise<Response>;

const answerOf = async (res: Response) => ({ status: res.status, body: await res.json() as Record<string, any> });
const remove = async (id: string, query = '') => answerOf(await (DELETE as Handler)(
  new Request(`http://localhost:3000/api/v1/characters/${id}${query}`, { method: 'DELETE' }), { params: Promise.resolve({ id }) },
));
const preview = async (id: string) => answerOf(await (GET as Handler)(
  new Request(`http://localhost:3000/api/v1/characters/${id}?action=cascade-preview`), { params: Promise.resolve({ id }) },
));
const resetBuiltins = async () => answerOf(await (postCharacters as Handler)(
  new Request('http://localhost:3000/api/v1/characters?action=reset-builtins', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  }), { params: Promise.resolve({}) },
));

const makeCharacter = async (name: string, fields: object = {}) =>
  (await repos().characters.create({ name: `${name} ${counter += 1}`, ...fields } as never)).id;
const makeMemory = async (characterId: string, content: string, fields: object = {}) => (await repos().memories.create({
  characterId, content, summary: content, keywords: [], importance: 0.5, source: 'AUTO', ...fields,
} as never)).id;
const makeChat = async (characterId: string) => (await repos().chats.create({
  title: `The lamp room ${counter += 1}`,
  participants: [{
    id: randomUUID(), type: 'CHARACTER', characterId, controlledBy: 'llm', displayOrder: 0, isActive: true, createdAt: AT, updatedAt: AT,
  }],
} as never)).id;
const makeGroup = async (...members: string[]) => {
  const { id } = await repos().groups.create({ name: `The lamplighters ${counter += 1}` } as never);
  for (const member of members) await repos().groupCharacterMembers.addMember(id, member);
  return id;
};
const makeProject = (...characterRoster: string[]) =>
  repos().projects.create({ name: `The pier ${counter += 1}`, allowAnyCharacter: false, characterRoster } as never);

const isThere = (id: string) => main().prepare('SELECT 1 FROM characters WHERE id = ?').get(id) !== undefined;
const memoriesOf = (id: string) => main().prepare('SELECT id FROM memories WHERE characterId = ? ORDER BY id').pluck().all(id);
const membersOf = (groupId: string) =>
  index().prepare('SELECT characterId FROM group_character_members WHERE groupId = ? ORDER BY characterId').pluck().all(groupId);
const rosterOf = async (projectId: string) => (await repos().projects.findById(projectId))!.characterRoster;
const partnersOf = (id: string) => {
  const row = main().prepare('SELECT defaultPartnerId, partnerLinks, updatedAt FROM characters WHERE id = ?').get(id) as { defaultPartnerId: string | null; partnerLinks: string | null; updatedAt: string };
  return { ...row, partnerLinks: JSON.parse(row.partnerLinks ?? 'null') };
};
const setColumns = (id: string, columns: Record<string, unknown>) => {
  const names = Object.keys(columns);
  main().prepare(`UPDATE characters SET ${names.map((name) => `"${name}" = ?`).join(', ')} WHERE id = ?`).run(...Object.values(columns), id);
};

/** Runs `work` while the database refuses a kind of change. */
async function refusing<T>(db: ReturnType<typeof main>, change: string, work: () => Promise<T>): Promise<T> {
  db.exec(`CREATE TEMP TRIGGER refuse_it BEFORE ${change} BEGIN SELECT RAISE(ABORT, 'refused'); END`);
  try { return await work(); } finally { db.exec('DROP TRIGGER refuse_it'); }
}
/** Runs `work` while a table cannot be read. */
async function without<T>(table: string, work: () => Promise<T>): Promise<T> {
  const mend = instance.breakTable(table);
  try { return await work(); } finally { mend(); }
}

beforeAll(async () => {
  instance = await startRealInstance('character-delete', { template: true });
  if (!(await repos().users.findById(SINGLE_USER_ID))) {
    await repos().users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
}, 240_000);
afterAll(async () => { await instance?.stop(); });
afterEach(() => { jest.restoreAllMocks(); });

describe('a deleted character leaves what names it (L206)', () => {
  it('its groups and the rosters of projects, and nobody else does', async () => {
    const [hesper, orla] = [await makeCharacter('Hesper'), await makeCharacter('Orla')];
    const groups = [await makeGroup(hesper, orla), await makeGroup(hesper)];
    const other = await makeGroup(orla);
    const [both, alone, without] = [await makeProject(orla, hesper), await makeProject(hesper), await makeProject(orla)];
    mockPublishRealtime.mockClear();

    expect(await remove(hesper)).toMatchObject({ status: 200, body: { success: true } });

    expect([...groups, other].map(membersOf)).toEqual([[orla], [], [orla]]);
    const shown = await answerOf(await (getGroup as Handler)(
      new Request(`http://localhost:3000/api/v1/groups/${groups[0]}`), { params: Promise.resolve({ id: groups[0] }) },
    ));
    expect(shown.body.group._count.members).toBe(1);
    expect(await Promise.all([both, alone, without].map(({ id }) => rosterOf(id)))).toEqual([[orla], [], [orla]]);
    // What else the project's settings hold is as it was.
    expect(await repos().projects.findById(both.id)).toMatchObject({ allowAnyCharacter: false });
    const told = mockPublishRealtime.mock.calls.filter(([topic]) => topic === 'projects').map(([, id]) => id);
    expect(told.sort()).toEqual([both.id, alone.id].sort());
  });

  it('the partner fields of other characters, archived and damaged ones too, without dating them as edited', async () => {
    const [hesper, orla] = [await makeCharacter('Hesper'), await makeCharacter('Orla')];
    const partnerLinks = [{ partnerId: hesper, isDefault: true }, { partnerId: orla, isDefault: false }];
    const fields = { defaultPartnerId: hesper, partnerLinks: JSON.stringify(partnerLinks), updatedAt: AT };
    const [plain, archived, damaged, faithful] = [
      await makeCharacter('Bram'), await makeCharacter('Cato'), await makeCharacter('Dela'), await makeCharacter('Ennis'),
    ];
    setColumns(plain, fields);
    setColumns(archived, { ...fields, archivedAt: AT });
    setColumns(damaged, { ...fields, controlledBy: 'nobody' });
    setColumns(faithful, { ...fields, defaultPartnerId: orla, partnerLinks: JSON.stringify([partnerLinks[1]]) });
    mockPublishRealtime.mockClear();

    expect((await remove(hesper)).status).toBe(200);

    const left = { defaultPartnerId: null, partnerLinks: [partnerLinks[1]], updatedAt: AT };
    expect([plain, archived, damaged].map(partnersOf)).toEqual([left, left, left]);
    expect(partnersOf(faithful)).toEqual({ ...left, defaultPartnerId: orla });
    // Once for the character, and once more when the others have changed.
    expect(mockPublishRealtime.mock.calls.filter(([topic]) => topic === 'characters')).toHaveLength(2);
    setColumns(damaged, { controlledBy: 'llm' });
  });

  it('and a list of partners that does not parse is left as it is', async () => {
    const [hesper, bram, cato] = [await makeCharacter('Hesper'), await makeCharacter('Bram'), await makeCharacter('Cato')];
    const cut = `[{"partnerId":"${hesper}","isDef`;
    setColumns(bram, { defaultPartnerId: hesper, partnerLinks: cut });
    setColumns(cato, { partnerLinks: JSON.stringify([{ partnerId: hesper, isDefault: true }]) });

    expect((await remove(hesper)).status).toBe(200);

    expect(main().prepare('SELECT defaultPartnerId, partnerLinks FROM characters WHERE id = ?').get(bram))
      .toEqual({ defaultPartnerId: null, partnerLinks: cut });
    expect(partnersOf(cato).partnerLinks).toEqual([]);
    setColumns(bram, { partnerLinks: '[]' });
  });

  it('and what cannot be cleaned up keeps neither the character nor the rest', async () => {
    const [hesper, bram] = [await makeCharacter('Hesper'), await makeCharacter('Bram')];
    const group = await makeGroup(hesper);
    const [damaged, sound] = [await makeProject(hesper), await makeProject(hesper)];
    const cut = `{ "characterRoster": ["${hesper}"], oops`;
    await writeDatabaseDocument(damaged.officialMountPointId!, 'properties.json', cut);
    setColumns(bram, { defaultPartnerId: hesper });

    const answer = await refusing(index(), 'DELETE ON main."group_character_members"', () => remove(hesper));

    expect(answer).toMatchObject({ status: 200, body: { success: true } });
    expect(isThere(hesper)).toBe(false);
    expect(membersOf(group)).toEqual([hesper]);
    expect((await readDatabaseDocument(damaged.officialMountPointId!, 'properties.json')).content).toBe(cut);
    expect(await rosterOf(sound.id)).toEqual([]);
    expect(partnersOf(bram).defaultPartnerId).toBeNull();
  });

  it('and a roster that names it in capitals lets it go too', async () => {
    const [hesper, orla] = [await makeCharacter('Hesper'), await makeCharacter('Orla')];
    const project = await makeProject(hesper, orla);
    const { content } = await readDatabaseDocument(project.officialMountPointId!, 'properties.json');
    await writeDatabaseDocument(project.officialMountPointId!, 'properties.json', content.replace(hesper, hesper.toUpperCase()));
    expect(await rosterOf(project.id)).toEqual([hesper.toUpperCase(), orla]);

    expect((await remove(hesper)).status).toBe(200);

    expect(await rosterOf(project.id)).toEqual([orla]);
  });

  it('and a project that cannot be read is named in the log as one that still has it', async () => {
    const hesper = await makeCharacter('Hesper');
    const project = await makeProject(hesper);
    const setName = (name: string) => main().prepare('UPDATE projects SET name = ? WHERE id = ?').run(name, project.id);
    setName('');
    const warn = jest.spyOn(logger, 'warn');

    expect((await remove(hesper)).status).toBe(200);

    expect(warn).toHaveBeenCalledWith('A deleted character could not be taken off the roster of a project',
      expect.objectContaining({ characterId: hesper, projectId: project.id }));
    setName(project.name);
    expect(await rosterOf(project.id)).toEqual([hesper]);
  });

  it('and the partner fields stay clear when the work of another that was open meanwhile is undone', async () => {
    const [hesper, bram] = [await makeCharacter('Hesper'), await makeCharacter('Bram')];
    setColumns(bram, { defaultPartnerId: hesper });
    let asked: Promise<number> | undefined;
    await expect(withAsyncTransaction('main', 'the work of another', async () => {
      asked = outsideConnectionTurn(() => repos().characters.removePartnerFromAll(hesper));
      await new Promise((resolve) => setTimeout(resolve, 50));
      throw new Error('undone');
    })).rejects.toThrow('undone');
    expect(await asked).toBe(1);
    expect(partnersOf(bram).defaultPartnerId).toBeNull();
  });

  it('but a reset of the built-in characters keeps their places', async () => {
    const lorian = (await repos().characters.create({ name: 'Lorian' } as never)).id;
    const bram = await makeCharacter('Bram');
    const partnerLinks = [{ partnerId: lorian, isDefault: true }];
    setColumns(bram, { defaultPartnerId: lorian, partnerLinks: JSON.stringify(partnerLinks) });
    const [group, project] = [await makeGroup(lorian), await makeProject(lorian)];

    const answer = await resetBuiltins();

    expect(answer).toMatchObject({ status: 200, body: { deletedCharacterIds: [lorian], postResetIds: { Lorian: lorian } } });
    expect(isThere(lorian)).toBe(true);
    expect(membersOf(group)).toEqual([lorian]);
    expect(await rosterOf(project.id)).toEqual([lorian]);
    expect(partnersOf(bram)).toMatchObject({ defaultPartnerId: lorian, partnerLinks });
  });
});

it('a reset of the built-in characters brings both back under their ids when the memories of one cannot be deleted', async () => {
  const builtin = async (name: string) => (await repos().characters.findAll()).find((character) => character.name === name)?.id
    ?? (await repos().characters.create({ name } as never)).id;
  for (const stubborn of ['Riya', 'Lorian']) {
    const ids = { Lorian: await builtin('Lorian'), Riya: await builtin('Riya') };
    const group = await makeGroup(ids.Lorian, ids.Riya);
    const owner = ids[stubborn as keyof typeof ids];
    const memory = await makeMemory(owner, 'The lamp was lit at dusk');

    const answer = await refusing(main(), `DELETE ON main."memories" WHEN OLD.characterId = '${owner}'`, resetBuiltins);

    expect(answer).toMatchObject({ status: 200, body: { postResetIds: ids } });
    expect(Object.values(ids).map(isThere)).toEqual([true, true]);
    expect(membersOf(group)).toEqual(Object.values(ids).sort());
    // What could not be deleted still has its owner.
    expect(memoriesOf(owner)).toContain(memory);
  }
});

describe('a character whose memories were not deleted stays (L213)', () => {
  /** With a memory, an exclusive chat, a group, a roster and a partner. */
  async function furnished() {
    const [id, bram] = [await makeCharacter('Hesper'), await makeCharacter('Bram')];
    setColumns(bram, { defaultPartnerId: id });
    const memory = await makeMemory(id, 'The lamp was lit at dusk');
    return { id, bram, memory, chat: await makeChat(id), group: await makeGroup(id), project: (await makeProject(id)).id };
  }
  const expectInPlace = async ({ id, bram, memory, group, project }: Awaited<ReturnType<typeof furnished>>) => {
    expect(isThere(id)).toBe(true);
    expect(memoriesOf(id)).toEqual([memory]);
    expect(membersOf(group)).toEqual([id]);
    expect(await rosterOf(project)).toEqual([id]);
    expect(partnersOf(bram).defaultPartnerId).toBe(id);
  };

  it('when the delete of a memory is refused, and a second try finishes', async () => {
    const hesper = await furnished();
    expect((await refusing(main(), 'DELETE ON main."memories"', () => remove(hesper.id))).status).toBe(500);
    await expectInPlace(hesper);
    expect(await remove(hesper.id)).toMatchObject({ status: 200, body: { deletedMemories: 1 } });
    expect([isThere(hesper.id), memoriesOf(hesper.id), membersOf(hesper.group)]).toEqual([false, [], []]);
  });

  it('when they cannot be read, and then its chats are not touched either', async () => {
    const hesper = await furnished();
    expect((await without('memories', () => remove(hesper.id, '?cascadeChats=true'))).status).toBe(500);
    await expectInPlace(hesper);
    expect(await repos().chats.findById(hesper.chat)).not.toBeNull();
  });

  it('and the preview does not say that there are none when they cannot be read', async () => {
    const { id } = await furnished();
    expect((await without('memories', () => preview(id))).status).toBe(500);
    expect(await preview(id)).toMatchObject({ status: 200, body: { memoryCount: 1 } });
  });

  it('when one of its chats is not deleted, with its memories', async () => {
    const hesper = await furnished();
    const second = await makeChat(hesper.id);
    const answer = await refusing(main(), `DELETE ON main."chats" WHEN OLD.id = '${second}'`, () => remove(hesper.id, '?cascadeChats=true'));
    expect(answer.status).toBe(500);
    await expectInPlace(hesper);
    expect(await repos().chats.findById(second)).not.toBeNull();
    expect((await remove(hesper.id, '?cascadeChats=true')).status).toBe(200);
    expect([isThere(hesper.id), await repos().chats.findById(second), await repos().chats.findById(hesper.chat)]).toEqual([false, null, null]);
  });
});

it('memories whose rows are damaged go with their character', async () => {
  const [hesper, orla] = [await makeCharacter('Hesper'), await makeCharacter('Orla')];
  await makeMemory(hesper, 'The lamp was lit at dusk');
  const [importance, source, digest] = [
    await makeMemory(hesper, 'The oil ran low'), await makeMemory(hesper, 'The wick was new'), await makeMemory(hesper, 'Of lamps'),
  ];
  const kept = await makeMemory(orla, 'The pier is long', { aboutCharacterId: hesper });
  main().prepare(`UPDATE memories SET importance = 'much' WHERE id = ?`).run(importance);
  main().prepare(`UPDATE memories SET source = 'HEARSAY' WHERE id = ?`).run(source);
  main().prepare(`UPDATE memories SET source = 'CONSOLIDATED', consolidatedFrom = '{}' WHERE id = ?`).run(digest);

  expect(await preview(hesper)).toMatchObject({ body: { memoryCount: 4 } });
  expect(await remove(hesper)).toMatchObject({ status: 200, body: { deletedMemories: 4 } });

  expect(await repos().memories.countByCharacterId(hesper)).toBe(0);
  expect(memoriesOf(orla)).toEqual([kept]);
});
