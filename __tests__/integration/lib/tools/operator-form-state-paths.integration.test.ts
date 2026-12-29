/**
 * The Run Tool form never says that nothing is stored in a tier, or that a
 * character has no groups, when it could not look (refactor 5.1, S2.P24). The
 * resolver, the repositories and the stores are real, on a throwaway instance.
 */

jest.unmock('@/lib/embedding/vector-store');
jest.unmock('@/lib/file-storage/character-vault-bridge');

import '../../../helpers/real-instance-mocks';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { getGeneralMountPointId } from '@/lib/instance-settings';
import { deleteDatabaseDocument, readDatabaseDocumentIfExists, writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { resolveToolFormChoices } from '@/lib/tools/operator-form/resolve';
import { sqliteError } from '../../../helpers/sqlite-fault';

const PATH = 'state.json';
const SETTINGS = 'properties.json';
const GOOD = JSON.stringify({ era: 'gilded', toll: 3 }, null, 2);
const NOTHING = 'Nothing is stored there yet';
const TIERS = ['general', 'project', 'group'] as const;
type Tier = (typeof TIERS)[number];

let instance: RealInstance;
let characterId: string;
let chatId: string;
let otherGroupId: string;
let otherGroupStore: string;
const stores = {} as Record<Tier, string>;
const repos = () => getRepositories();

async function form(args: Record<string, unknown>, as: string | null = characterId) {
  const chat = (await repos().chats.findById(chatId))!;
  return resolveToolFormChoices(repos(), chat, { chatId, userId: 'user-1', toolName: 'state', characterId: as, args });
}

/**
 * Makes the first query whose parameters include all of `params` fail, in the
 * database itself. Later ones are answered, unless `every` one is to fail.
 */
function failQueries(
  db: { prepare: (sql: string) => any },
  params: string[],
  { sqlHas = '', every = false } = {},
): () => boolean {
  const prepare = db.prepare.bind(db);
  let failed = false;
  jest.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
    const statement = prepare(sql);
    for (const method of ['all', 'get'] as const) {
      const run = statement[method].bind(statement);
      statement[method] = (...given: unknown[]) => {
        const asked = given.flat();
        if ((failed && !every) || !sql.includes(sqlHas) || !params.every((param) => asked.includes(param))) return run(...given);
        failed = true;
        throw sqliteError('SQLITE_IOERR_READ');
      };
    }
    return statement;
  }) as never);
  return () => failed;
}

beforeAll(async () => {
  instance = await startRealInstance('form-state-paths');
  characterId = (await repos().characters.create({ name: 'Ottoline' } as never)).id;
  const project = await repos().projects.create({ name: 'The Harbour' } as never);
  const group = await repos().groups.create({ name: 'Lamplighters' } as never);
  const other = await repos().groups.create({ name: 'Tollkeepers' } as never);
  otherGroupId = other.id;
  await repos().groupCharacterMembers.addMember(group.id, characterId);
  stores.project = (await repos().projects.findByIdRaw(project.id))!.officialMountPointId!;
  stores.group = (await repos().groups.findByIdRaw(group.id))!.officialMountPointId!;
  otherGroupStore = (await repos().groups.findByIdRaw(other.id))!.officialMountPointId!;
  stores.general = (await getGeneralMountPointId())!;
  chatId = (await repos().chats.create({ title: 'The toll', participants: [], projectId: project.id } as never)).id;
}, 240_000);
afterAll(async () => { await instance?.stop(); });

beforeEach(async () => {
  for (const tier of TIERS) await writeDatabaseDocument(stores[tier], PATH, GOOD);
});
afterEach(() => { jest.restoreAllMocks(); });

describe.each(TIERS)('the paths of the %s tier', (tier) => {
  it.each([
    ['a trailing comma', '{\n  "era": "gilded",\n}'],
    ['a list', '["gilded", 3]'],
    ['nothing at all in the file', ''],
  ])('are said to be unread when state.json holds %s', async (_what, broken) => {
    await writeDatabaseDocument(stores[tier], PATH, broken);
    const { path } = await form({ context: tier });
    expect(path.options).toEqual([]);
    expect(path.emptyNote).toContain(`${tier} state could not be read`);
    expect(path.emptyNote).not.toContain(NOTHING);
    expect(path.dependsOn).toEqual(['context', 'group']);
  });

  it('are said to be unread when the query for the file fails, though the next one is good', async () => {
    const failed = failQueries(getRawMountIndexDatabase()!, [PATH, stores[tier]]);
    const { path } = await form({ context: tier });
    jest.restoreAllMocks();
    expect(failed()).toBe(true);
    expect(path?.options).toEqual([]);
    expect(path?.emptyNote).toContain(`${tier} state could not be read`);
  });

  it('are listed when the file is good, and nothing is stored when it is missing or empty', async () => {
    expect((await form({ context: tier })).path.options.map((o) => o.value)).toEqual(['era', 'toll']);

    await writeDatabaseDocument(stores[tier], PATH, '{}');
    expect((await form({ context: tier })).path.emptyNote).toContain(NOTHING);

    await deleteDatabaseDocument(stores[tier], PATH);
    const { path } = await form({ context: tier });
    expect(path.options).toEqual([]);
    expect(path.emptyNote).toContain(NOTHING);
  });
});

it("says so when the General store's id cannot be read", async () => {
  const failed = failQueries(getRawDatabase()! as never, ['generalMountPointId']);
  const { path } = await form({ context: 'general' });
  jest.restoreAllMocks();
  expect(failed()).toBe(true);
  expect(path.emptyNote).toContain('general state could not be read');
});

it('a broken tier leaves the paths of the chat\'s own state alone', async () => {
  for (const tier of TIERS) await writeDatabaseDocument(stores[tier], PATH, '{ broken');
  await repos().chats.update(chatId, { state: { round: 2 } } as never);
  expect((await form({})).path.options.map((o) => o.value)).toEqual(['round']);
});

describe("the character's groups", () => {
  const MEMBERS = 'group_character_members';

  it('that cannot be read are not called none, and a name can be typed', async () => {
    const failed = failQueries(getRawMountIndexDatabase()!, [characterId], { sqlHas: MEMBERS, every: true });
    const { group } = await form({ context: 'group' });
    jest.restoreAllMocks();
    expect(failed()).toBe(true);
    expect(group.emptyNote ?? '').not.toContain('belongs to no group');
    expect(group).toMatchObject({ allowCustom: true, options: [] });
    expect(group.emptyNote).toContain('could not be read');
  });

  it('that cannot be read leave the path list unread too', async () => {
    const failed = failQueries(getRawMountIndexDatabase()!, [characterId], { sqlHas: MEMBERS, every: true });
    const { path } = await form({ context: 'group' });
    jest.restoreAllMocks();
    expect(failed()).toBe(true);
    expect(path.emptyNote).toContain('group state could not be read');
  });

  it('are none for a character in no group, and for no character at all', async () => {
    const loner = (await repos().characters.create({ name: 'Peregrine' } as never)).id;
    for (const as of [loner, null]) {
      const { group, path } = await form({ context: 'group' }, as);
      expect(group).toEqual({ options: [], allowCustom: false, emptyNote: 'This character belongs to no group.' });
      expect(path.emptyNote).toContain(NOTHING);
    }
  });

  describe('when there are two and one will not load', () => {
    let kept: string;
    beforeEach(async () => {
      await repos().groupCharacterMembers.addMember(otherGroupId, characterId);
      kept = (await readDatabaseDocumentIfExists(otherGroupStore, SETTINGS))!;
      await writeDatabaseDocument(otherGroupStore, SETTINGS, '{ broken');
    });
    afterEach(async () => {
      await writeDatabaseDocument(otherGroupStore, SETTINGS, kept);
      await repos().groupCharacterMembers.removeMember(otherGroupId, characterId);
    });

    it('do not list the paths of the other as if it were the only one', async () => {
      const { path, group } = await form({ context: 'group' });
      expect(path.options).toEqual([]);
      expect(path.emptyNote).toContain('group state could not be read');
      expect(group.options.map((o) => o.value)).toEqual(['Lamplighters']);
      expect(group.allowCustom).toBe(true);
    });

    it('say the same of the one that is named, and list the other when it is named', async () => {
      expect((await form({ context: 'group', group: 'Tollkeepers' })).path.emptyNote).toContain('group state could not be read');
      expect((await form({ context: 'group', group: 'Lamplighters' })).path.options.map((o) => o.value)).toEqual(['era', 'toll']);
    });
  });
});
