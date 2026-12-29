/**
 * What a character's tools say when one character's vault, or one store, cannot
 * be read (refactor 5.1, S1.P21): a vault that is broken costs its owner a
 * detail and not the others their answer, and "nothing" is said only of what was
 * looked at. Real repositories and stores, on a throwaway instance.
 */

jest.unmock('@/lib/embedding/vector-store');
jest.unmock('@/lib/file-storage/character-vault-bridge');

import '../../../helpers/real-instance-mocks';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { sqliteError } from '../../../helpers/sqlite-fault';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { getRepositories } from '@/lib/repositories/factory';
import { assertWriteDoesNotTargetPeerVault } from '@/lib/tools/handlers/doc-edit/shared';
import { executeProjectInfoTool, formatProjectInfoResults } from '@/lib/tools/handlers/project-info-handler';
import { executeLogCreateEntryTool, executeLogReadTool } from '@/lib/tools/handlers/log-handler';
import { executeRunCustomTool } from '@/lib/tools/handlers/run-custom-handler';
import { executeSearchScriptoriumTool } from '@/lib/tools/handlers/search-scriptorium-handler';
import { executeLookupCharacterTool } from '@/lib/tools/handlers/brahma-lookup-handler';
import { executeSelfInventoryTool, formatSelfInventoryResults } from '@/lib/tools/handlers/self-inventory-handler';
import { executeWardrobeListTool, formatWardrobeListResults } from '@/lib/tools/handlers/wardrobe-list-handler';
import { executeInventoryListTool, formatInventoryListResults } from '@/lib/tools/handlers/inventory-list-handler';

let instance: RealInstance;
let ottoline: string;
let peregrine: string;
let projectId: string;
let groupId: string;
let chatId: string;
const repos = () => getRepositories();
const vaultOf = async (id: string) => (await repos().characters.findByIdRaw(id))!.characterDocumentMountPointId!;

beforeAll(async () => {
  instance = await startRealInstance('broken-vault-in-tools');
  ottoline = (await repos().characters.create({ name: 'Ottoline' } as never)).id;
  peregrine = (await repos().characters.create({ name: 'Peregrine' } as never)).id;
  projectId = (await repos().projects.create({ name: 'The Harbour', allowAnyCharacter: false, characterRoster: [ottoline, peregrine] } as never)).id;
  groupId = (await repos().groups.create({ name: 'Lamplighters' } as never)).id;
  for (const id of [ottoline, peregrine]) await repos().groupCharacterMembers.addMember(groupId, id);
  const now = new Date().toISOString();
  const seat = (id: string, order: number) => ({
    id: `00000000-0000-4000-8000-00000000000${order}`, type: 'CHARACTER', characterId: id, controlledBy: 'llm', displayOrder: order,
    status: 'active', isActive: true, createdAt: now, updatedAt: now,
  });
  chatId = (await repos().chats.create({
    title: 'The toll', projectId, allowCrossCharacterVaultReads: true, participants: [seat(ottoline, 1), seat(peregrine, 2)],
  } as never)).id;
  await writeDatabaseDocument(await vaultOf(peregrine), 'properties.json', '{ broken');
  await expect(repos().characters.findById(peregrine)).rejects.toThrow();
}, 240_000);
afterAll(async () => { await instance?.stop(); });
afterEach(() => { jest.restoreAllMocks(); });

const context = () => ({ userId: 'user-1', chatId, characterId: ottoline, projectId });

it('project_info names every character on the roster', async () => {
  const answer = await executeProjectInfoTool({ action: 'get_info' }, { userId: 'user-1', projectId });
  expect(answer.error).toBeUndefined();
  expect(formatProjectInfoResults(answer)).toContain('roster only (Ottoline, Peregrine)');
});

it('self_inventory names the others in the chat and in a group', async () => {
  const { vaultAccess } = await executeSelfInventoryTool({ sections: ['vaultAccess'] }, context() as never);
  expect(vaultAccess?.character).toMatchObject({
    available: true, participants: [expect.objectContaining({ characterName: 'Ottoline' }), expect.objectContaining({ characterName: 'Peregrine' })],
  });
  expect(vaultAccess?.groups).toMatchObject({
    groups: [{ members: [expect.objectContaining({ characterName: 'Ottoline' }), expect.objectContaining({ characterName: 'Peregrine' })] }],
  });
});

it('a write to another store is not refused for it, and one to that vault still is', async () => {
  await expect(assertWriteDoesNotTargetPeerVault('Harbour Papers', [peregrine])).resolves.toBeUndefined();
  await expect(assertWriteDoesNotTargetPeerVault(await vaultOf(peregrine), [peregrine])).rejects.toThrow(/read-only in this chat/);
});

/** A character whose vault has lost its `properties.json`: the list of hydrated characters leaves it out. */
let isolde: string | undefined;
async function isoldeWithoutVault(): Promise<string> {
  if (isolde) return isolde;
  isolde = (await repos().characters.create({ name: 'Isolde' } as never)).id;
  getRawMountIndexDatabase()!.prepare(`DELETE FROM doc_mount_file_links WHERE mountPointId = ? AND relativePath = 'properties.json'`).run(await vaultOf(isolde));
  expect((await repos().characters.findAll()).map((c) => c.name)).not.toContain('Isolde');
  return isolde;
}

it('log_read finds a character by name whose vault cannot be read', async () => {
  const characterId = await isoldeWithoutVault();
  await executeLogCreateEntryTool({ message: 'The toll has gone up.' }, { userId: 'user-1', chatId, characterId });
  expect(await executeLogReadTool({ character: 'isolde' }, context())).toMatchObject({
    success: true, entries: [expect.objectContaining({ characterName: 'Isolde' })],
  });
  expect(await executeLogReadTool({ character: 'Nobody' }, context())).toMatchObject({ success: false, error: 'No character named "Nobody" was found.' });
});

it('search takes a character whose vault cannot be read as its subject', async () => {
  const aboutCharacterId = await isoldeWithoutVault();
  const now = new Date().toISOString();
  await repos().memories.create({
    characterId: ottoline, aboutCharacterId, content: 'Isolde keeps the zeppelin.', summary: 'The zeppelin', keywords: ['zeppelin'],
    tags: [], importance: 0.9, source: 'MANUAL', createdAt: now, updatedAt: now,
  } as never);
  const ask = (aboutCharacter: string) =>
    executeSearchScriptoriumTool({ query: 'zeppelin', sources: ['memories'], aboutCharacter }, { userId: 'user-1', characterId: ottoline });
  const found = await ask('Isolde');
  expect(found.unread).toBeUndefined();
  expect(found.results).toEqual([expect.objectContaining({ content: 'Isolde keeps the zeppelin.' })]);
  // An alias is in the vault, so a name that nobody has may be one of the unread ones.
  expect(await ask('The Aeronaut')).toMatchObject({ totalFound: 0, unread: ['memories'] });
});

/** Fails the queries that name this store, in the database itself. */
function failStore(storeId: string, sqlHas: RegExp): void {
  const db = getRawMountIndexDatabase()! as unknown as { prepare: (sql: string) => any };
  const prepare = db.prepare.bind(db);
  jest.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
    const statement = prepare(sql);
    for (const method of ['all', 'get'] as const) {
      const run = statement[method].bind(statement);
      statement[method] = (...given: unknown[]) => {
        if (sqlHas.test(sql) && given.flat().includes(storeId)) throw sqliteError('SQLITE_IOERR_READ');
        return run(...given);
      };
    }
    return statement;
  }) as never);
}

it.each([
  ['wardrobe_list', async () => formatWardrobeListResults(await executeWardrobeListTool({}, context() as never)), /garments/],
  ['inventory_list', async () => formatInventoryListResults(await executeInventoryListTool({}, context() as never)), /objects/],
])('%s says that a place could not be read, beside "nothing found"', async (_tool, ask, things) => {
  expect(await ask()).not.toMatch(/could not be read/);
  failStore((await repos().groups.findByIdRaw(groupId))!.officialMountPointId!, /doc_mount_documents/i);
  // In the strict scope, as the finders beneath the pools will be once they throw.
  const said = await withStrictRepositoryFailures(ask);
  expect(said).toMatch(/One place within your reach could not be read/);
  expect(said).toMatch(things);
});

it('run_custom does not say that a tool does not exist when a store could not be looked in', async () => {
  const ask = async () => (await executeRunCustomTool({ tool: 'toll_table' }, context() as never)).error;
  expect(await ask()).toContain('No custom tool named "toll_table"');
  getRawMountIndexDatabase()!.prepare(`UPDATE doc_mount_points SET mountType = 'gaslight' WHERE id = ?`)
    .run((await repos().groups.findByIdRaw(groupId))!.officialMountPointId!);
  failStore((await repos().projects.findByIdRaw(projectId))!.officialMountPointId!, /doc_mount_file_links/i);
  const said = await withStrictRepositoryFailures(ask);
  expect(said).toContain('some custom tools could not be read');
  expect(said).not.toContain('This scene has none');
});

describe('one damaged row among several', () => {
  /** Leaves the row in the table with a value that its schema refuses. */
  const damageStore = (id: string) =>
    getRawMountIndexDatabase()!.prepare(`UPDATE doc_mount_points SET mountType = 'gaslight' WHERE id = ?`).run(id);
  let mirela: string;
  let harbour: string;
  let guild: { id: string; store: string };

  beforeAll(async () => {
    const { characters, groups, groupCharacterMembers, projects } = repos();
    mirela = (await characters.create({ name: 'Mirela' } as never)).id;
    for (const name of ['Wardens', 'Bargemen', 'Netmakers']) {
      const { id } = await groups.create({ name } as never);
      await groupCharacterMembers.addMember(id, mirela);
      if (name === 'Bargemen') guild = { id, store: (await groups.findByIdRaw(id))!.officialMountPointId! };
    }
    harbour = (await projects.create({ name: 'The Weir', allowAnyCharacter: false, characterRoster: [mirela] } as never)).id;
  });

  const lookup = () => executeLookupCharacterTool({ character: 'Mirela', fields: ['identity'] }, { userId: 'user-1' });

  it('lookup_character gives the sound groups and names the damaged one', async () => {
    expect(await lookup()).toMatchObject({ groups: expect.arrayContaining(['Wardens', 'Bargemen', 'Netmakers']) });
    const db = getRawDatabase()!;
    const { createdAt } = db.prepare('SELECT createdAt FROM groups WHERE id = ?').get(guild.id) as { createdAt: string };
    db.prepare(`UPDATE groups SET createdAt = 'gaslight' WHERE id = ?`).run(guild.id);
    try {
      const answer = await lookup() as unknown as { groups: string[]; couldNotRead: string[] };
      expect([...answer.groups].sort()).toEqual(['Netmakers', 'Wardens']);
      expect(answer.couldNotRead).toEqual([`group ${guild.id}`]);
    } finally {
      db.prepare('UPDATE groups SET createdAt = ? WHERE id = ?').run(createdAt, guild.id);
    }
  });

  it('lookup_character names a project whose store cannot be read, and gives the others', async () => {
    const broken = (await repos().projects.create({ name: 'The Broken Weir', allowAnyCharacter: false, characterRoster: [mirela] } as never)).id;
    expect(await lookup()).toMatchObject({ projects: expect.arrayContaining(['The Weir', 'The Broken Weir']) });
    await writeDatabaseDocument((await repos().projects.findByIdRaw(broken))!.officialMountPointId!, 'properties.json', '{ broken');
    expect(await lookup()).toMatchObject({ projects: ['The Weir'], couldNotRead: ['project "The Broken Weir"'] });
  });

  it('self_inventory names the store of a group that could not be read', async () => {
    const ask = async () => formatSelfInventoryResults(
      await executeSelfInventoryTool({ sections: ['vault.groups', 'context.groups'] } as never, { userId: 'user-1', chatId, characterId: mirela } as never));
    expect(await ask()).not.toContain('could not be read');
    damageStore(guild.store);
    const said = await ask();
    expect(said).toContain(`1 document store could not be read`);
    expect(said).toContain(`linked stores: (store ${guild.store} could not be read)`);
    expect(said).toContain('### Wardens');
  });

  it('project_info gives the project\'s own store when only a linked one is damaged', async () => {
    const linked = (await repos().groups.create({ name: 'Weir Keepers' } as never)).id;
    const store = (await repos().groups.findByIdRaw(linked))!.officialMountPointId!;
    await repos().projectDocMountLinks.link(harbour, store);
    damageStore(store);
    // In the strict scope, as the finders beneath will be once they throw.
    const answer = await withStrictRepositoryFailures(() => executeProjectInfoTool({ action: 'get_info' }, { userId: 'user-1', projectId: harbour }));
    expect(formatProjectInfoResults(answer)).toContain('Document Store:');
    expect(formatProjectInfoResults(answer)).not.toContain('Document Store: (');
  });

  it('project_info says that its own store could not be read, and does not say that none is linked', async () => {
    damageStore((await repos().projects.findByIdRaw(harbour))!.officialMountPointId!);
    const answer = await executeProjectInfoTool({ action: 'get_info' }, { userId: 'user-1', projectId: harbour });
    expect(formatProjectInfoResults(answer)).toContain('Document Store: (could not be read)');
  });
});
