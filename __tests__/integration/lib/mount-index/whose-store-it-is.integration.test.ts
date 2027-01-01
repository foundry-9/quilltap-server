/**
 * Whose store it is, asked before an act on it, on a real instance: the owner is
 * read from its id and pointer columns, a read that fails refuses the act with the
 * read's own error, and what anyone may do with a store of theirs goes on as ever.
 */

jest.unmock('@/lib/auth/session');
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: () => true, waitForReady: async () => true, areMigrationsComplete: () => true,
    isPepperResolved: () => true, getPhase: () => 'complete', getPepperState: () => 'resolved',
    getStructuralProblems: () => [], getStartupStop: () => null,
  },
}));
// The watcher queues a store's chunks two seconds after a write, and would outlast the suite.
jest.mock('@/lib/mount-index/db-store-events', () => ({
  ...jest.requireActual('@/lib/mount-index/db-store-events'), onDocumentWritten: jest.fn(),
}));

jest.mock('@/lib/mount-index/watcher', () => {
  const actual = jest.requireActual<typeof import('@/lib/mount-index/watcher')>('@/lib/mount-index/watcher');
  return { ...actual, detachMountPoint: jest.fn(actual.detachMountPoint), refreshMountPoint: jest.fn(actual.refreshMountPoint) };
});

import '../../../helpers/real-instance-mocks';

jest.setTimeout(60_000);

import os from 'os';
import path from 'path';
import { promises as fs } from 'fs';

import { whileReadsFail } from '../../../helpers/failing-reads';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { __resetProxyCacheForTesting, flushPendingWrites, getChildRepositoriesProxy, runWithJobScope } from '@/lib/background-jobs/child/child-repositories-proxy';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { lookupDisguiseRef } from '@/lib/disguises/location';
import { mountOwnerResolver } from '@/lib/inventory/dependents';
import { storeOwnerOf } from '@/lib/mount-index/archived-owner';
import { classifyMountOrThrow } from '@/lib/mount-index/reach';
import { readDatabaseDocument, writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { resolveSearchableStores } from '@/lib/mount-index/searchable-stores';
import { deconvertStoreToFilesystem } from '@/lib/mount-index/store-admin';
import * as watcher from '@/lib/mount-index/watcher';
import { getRepositories, provideChildRepositories, _resetRepositoriesForTesting } from '@/lib/repositories/factory';
import { storeDocumentsHandler } from '@/lib/search-replace/global/store-documents';
import type { ReplaceTargetId } from '@/lib/search-replace/targets';
import { createTextMatcher } from '@/lib/search-replace/text-matcher';
import { lookupScenarioRef } from '@/lib/scenarios/location';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';
import * as characterRoute from '@/server/routes/v1/characters/[id]/route';
import * as storeRoute from '@/server/routes/v1/mount-points/[id]/route';
import * as scenariosRoute from '@/server/routes/v1/scenarios/route';
import * as projectRoute from '@/server/routes/v1/projects/[id]/route';

let instance: RealInstance;
const repos = () => getRepositories();
const main = () => getRawDatabase()!;
const index = () => getRawMountIndexDatabase()!;
let n = 0;

beforeAll(async () => {
  provideChildRepositories(getChildRepositoriesProxy);
  instance = await startRealInstance('whose-store-it-is', { template: true });
}, 240_000);
afterAll(async () => {
  watcher.stopMountWatchers();
  await instance?.stop();
});

type Kind = 'character' | 'project' | 'group';
interface Owner { kind: Kind; id: string; name: string; store: string }
const TABLE = { character: 'characters', project: 'projects', group: 'groups' } as const;
const POINTER = { character: 'characterDocumentMountPointId', project: 'officialMountPointId', group: 'officialMountPointId' } as const;

async function make(kind: Kind): Promise<Owner> {
  const name = `Ottoline ${++n}`;
  const { id } = await (repos()[TABLE[kind]] as { create(data: unknown): Promise<{ id: string }> }).create({ name });
  const { p } = main().prepare(`SELECT "${POINTER[kind]}" AS p FROM "${TABLE[kind]}" WHERE id = ?`).get(id) as { p: string };
  return { kind, id, name, store: p };
}

const makeStore = async (name = `Shelf ${++n}`) => (await repos().docMountPoints.create({
  name, basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [], enabled: true,
  lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null, fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
} as never)).id;

/** A value in the owner's row that its schema refuses. */
const damage = (owner: Owner) => {
  expect(main().prepare(`UPDATE "${TABLE[owner.kind]}" SET "createdAt" = 'last Tuesday' WHERE id = ?`).run(owner.id).changes).toBe(1);
};
/** The reads that ask by the pointer whose store one is. */
const askingWhose = (kind: Kind) => (sql: string) =>
  new RegExp(`FROM "${TABLE[kind]}"[\\s\\S]*WHERE[\\s\\S]*"${POINTER[kind]}" (?:=|IN)`).test(sql);

interface Answer { success: boolean; error?: string }
const pool = (ids: string[]) => ({
  characterMountPointId: null, participantMountPointIds: [], groupMountPointIds: [], projectMountPointIds: ids, globalMountPointId: null, unread: [],
});
const useTool = async (actor: Owner, tool: string, input: object, stores: string[]) =>
  await executeDocEditTool(tool, input as never, { userId: 'user-1', chatId: '', characterId: actor.id, mountPool: pool(stores) } as never) as Answer;

const pathsIn = (store: string) =>
  (index().prepare('SELECT relativePath AS p FROM doc_mount_file_links WHERE mountPointId = ? ORDER BY relativePath').all(store) as { p: string }[]).map(({ p }) => p);
const foldersIn = (store: string) =>
  (index().prepare('SELECT path AS p FROM doc_mount_folders WHERE mountPointId = ? ORDER BY path').all(store) as { p: string }[]).map(({ p }) => p);
const textOf = async (store: string, at: string) => (await readDatabaseDocument(store, at)).content;
const storeRow = (id: string) => index().prepare('SELECT name, storeType, mountType FROM doc_mount_points WHERE id = ?').get(id) as { name: string; storeType: string; mountType: string } | undefined;

type Handler = (request: Request, context?: unknown) => Promise<Response>;
async function ask(handler: unknown, method: string, at: string, id: string, body?: object) {
  const res = await (handler as Handler)(new Request(`http://localhost:3000/api/v1/${at}`, {
    method, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  }), { params: Promise.resolve({ id }) });
  return { status: res.status, body: await res.json() as Record<string, unknown> };
}

const TOLD = 'Something this needs could not be read just now. Try again in a moment.';

/** Each way a document tool changes a store, on a file or folder that only its character changes. */
const VAULT_WRITES: [string, object][] = [
  ['doc_write_file', { path: 'manifesto.md', content: 'Rewritten.', allow_shrink: true }],
  ['doc_str_replace', { path: 'manifesto.md', find: 'lamp', replace: 'bell' }],
  ['doc_delete_file', { path: 'manifesto.md' }],
  ['doc_move_file', { path: 'manifesto.md', new_path: 'papers/manifesto.md' }],
  ['doc_move_file', { path: 'papers/note.md', new_path: 'Scenarios/note.md' }],
  ['doc_create_folder', { path: 'Prompts/drafts' }],
  ['doc_move_folder', { path: 'Scenarios/harbour', new_path: 'harbour' }],
  ['doc_delete_folder', { path: 'Scenarios/empty' }],
  ['doc_write_blob', { path: 'lamp.png', data_base64: 'iVBORw0KGgo=', original_filename: 'lamp.png', mime_type: 'image/png' }],
];

describe('a document tool and the vault of a character', () => {
  async function scene() {
    const [actor, owner] = [await make('character'), await make('character')];
    await writeDatabaseDocument(owner.store, 'manifesto.md', 'Keep the lamp lit.');
    await writeDatabaseDocument(owner.store, 'papers/note.md', 'A note.');
    await writeDatabaseDocument(owner.store, 'Scenarios/harbour/dusk.md', 'Dusk.');
    await repos().docMountFolders.create({ mountPointId: owner.store, path: 'Scenarios/empty', name: 'empty', parentId: null } as never);
    const state = async () => ({ paths: pathsIn(owner.store), folders: foldersIn(owner.store), manifesto: await textOf(owner.store, 'manifesto.md').catch(() => 'gone') });
    return { actor, owner, state, before: await state() };
  }

  it.each(VAULT_WRITES)('%s %j is refused when whose the store is cannot be read', async (tool, input) => {
    const { actor, owner, state, before } = await scene();
    const { result, hits } = await whileReadsFail(main(), askingWhose('character'), () =>
      useTool(actor, tool, { scope: 'document_store', mount_point: owner.store, ...input }, [owner.store]), 1);
    expect(hits).toBeGreaterThan(0);
    expect(result).toMatchObject({ success: false, error: expect.stringContaining(TOLD) });
    expect(await state()).toEqual(before);
  });

  it.each(VAULT_WRITES)('%s %j is refused in the name of an owner whose row is damaged', async (tool, input) => {
    const { actor, owner, state, before } = await scene();
    damage(owner);
    const result = await useTool(actor, tool, { scope: 'document_store', mount_point: owner.store, ...input }, [owner.store]);
    expect(result).toMatchObject({ success: false, error: expect.stringContaining(owner.name) });
    expect(result.error).not.toContain('last Tuesday');
    expect(await state()).toEqual(before);
  });

  it('goes on in the character\'s own vault, in an open folder of another, and in a store nobody owns', async () => {
    const { actor, owner } = await scene();
    await writeDatabaseDocument(actor.store, 'manifesto.md', 'Keep the lamp lit.');
    main().prepare('UPDATE characters SET systemTransparency = 1 WHERE id = ?').run(actor.id);
    const shelf = await makeStore();
    for (const [store, at] of [[actor.store, 'manifesto.md'], [actor.store, 'Scenarios/dusk.md'], [owner.store, 'papers/new.md'], [shelf, 'manifesto.md']]) {
      const result = await useTool(actor, 'doc_write_file', { scope: 'document_store', mount_point: store, path: at, content: 'The bell is rung at dusk.' }, [actor.store, owner.store, shelf]);
      expect([at, result.error]).toEqual([at, undefined]);
      expect(await textOf(store, at)).toBe('The bell is rung at dusk.');
    }
  });

  it('goes on in a vault that the character shares with another', async () => {
    const { actor, owner } = await scene();
    main().prepare('UPDATE characters SET characterDocumentMountPointId = ? WHERE id = ?').run(owner.store, actor.id);
    const result = await useTool(actor, 'doc_write_file', { scope: 'document_store', mount_point: owner.store, path: 'Scenarios/new.md', content: 'Dawn.' }, [owner.store]);
    expect(result.error).toBeUndefined();
  });

  it('is asked in the job child as well', async () => {
    const { actor, owner } = await scene();
    const shelf = await makeStore();
    const inJob = async (work: () => Promise<Answer>) => {
      process.env.QUILLTAP_JOB_CHILD = '1';
      __resetProxyCacheForTesting();
      _resetRepositoriesForTesting();
      try {
        return await runWithJobScope('job-whose', async () => ({ answer: await work(), writes: (await flushPendingWrites()).length }));
      } finally {
        delete process.env.QUILLTAP_JOB_CHILD;
        _resetRepositoriesForTesting();
      }
    };
    const write = (store: string, at: string) => () =>
      useTool(actor, 'doc_write_file', { scope: 'document_store', mount_point: store, path: at, content: 'The bell.' }, [owner.store, shelf, actor.store]);

    const unread = await whileReadsFail(main(), askingWhose('character'), () => inJob(write(owner.store, 'Scenarios/new.md')), 1);
    expect(unread.result).toMatchObject({ answer: { success: false, error: TOLD }, writes: 0 });
    damage(owner);
    expect(await inJob(write(owner.store, 'Scenarios/new.md'))).toMatchObject({ answer: { success: false, error: expect.stringContaining(owner.name) }, writes: 0 });
    for (const [store, at] of [[shelf, 'manifesto.md'], [actor.store, 'Scenarios/new.md']]) {
      const { answer, writes } = await inJob(write(store, at));
      expect(answer.error).toBeUndefined();
      expect(writes).toBeGreaterThan(0);
    }
  });
});

describe.each(['project', 'group'] as const)('a document tool and the settings files of a %s', (kind) => {
  const write = (actor: Owner, owner: Owner, at: string) =>
    useTool(actor, 'doc_write_file', { scope: 'document_store', mount_point: owner.store, path: at, content: 'Ring the bell.', allow_shrink: true }, [owner.store]);
  const scene = async () => {
    const [actor, owner] = [await make('character'), await make(kind)];
    await writeDatabaseDocument(owner.store, 'instructions.md', 'Keep the lamp lit.');
    return { actor, owner };
  };

  it('is refused when whose the store is cannot be read', async () => {
    const { actor, owner } = await scene();
    const { result, hits } = await whileReadsFail(main(), askingWhose(kind), () => write(actor, owner, 'instructions.md'));
    expect(hits).toBeGreaterThan(0);
    expect(result).toMatchObject({ success: false, error: TOLD });
    expect(await textOf(owner.store, 'instructions.md')).toBe('Keep the lamp lit.');
  });

  it('is refused in the name of an owner whose row is damaged', async () => {
    const { actor, owner } = await scene();
    damage(owner);
    expect(await write(actor, owner, 'instructions.md')).toMatchObject({ success: false, error: expect.stringContaining(owner.name) });
    expect(await textOf(owner.store, 'instructions.md')).toBe('Keep the lamp lit.');
  });

  it('goes on for every other file of that store', async () => {
    const { actor, owner } = await scene();
    expect((await write(actor, owner, 'notes.md')).error).toBeUndefined();
    expect((await write(actor, owner, 'drafts/instructions.md')).error).toBeUndefined();
    expect(await textOf(owner.store, 'notes.md')).toBe('Ring the bell.');
  });
});

describe('a store as a whole', () => {
  const remove = (id: string) => ask(storeRoute.DELETE, 'DELETE', `mount-points/${id}`, id);
  const change = (id: string, patch: object) => ask(storeRoute.PATCH, 'PATCH', `mount-points/${id}`, id, patch);
  const ACTS: [string, (id: string) => ReturnType<typeof ask>][] = [
    ['a delete', remove],
    ['a rename', (id) => change(id, { name: `Elsewhere ${++n}` })],
    ['a change of type', (id) => change(id, { storeType: 'documents' })],
  ];

  it.each(ACTS)('%s of a vault is refused when whose it is cannot be read', async (_what, act) => {
    const owner = await make('character');
    const before = storeRow(owner.store);
    const { result, hits } = await whileReadsFail(main(), askingWhose('character'), () => act(owner.store));
    expect(hits).toBeGreaterThan(0);
    expect(result).toMatchObject({ status: 503, body: { code: 'READ_FAILED' } });
    expect(storeRow(owner.store)).toEqual(before);
  });

  it.each(ACTS)('%s of a vault is refused in the name of a character whose row is damaged', async (_what, act) => {
    const owner = await make('character');
    const before = storeRow(owner.store);
    damage(owner);
    expect(await act(owner.store)).toMatchObject({ status: 409, body: { code: 'CONFLICT', error: expect.stringContaining(owner.name) } });
    expect(storeRow(owner.store)).toEqual(before);
  });

  it('a delete asks again once the watcher has stopped', async () => {
    const owner = await make('character');
    const shelf = await makeStore();
    jest.mocked(watcher.refreshMountPoint).mockClear();
    jest.mocked(watcher.detachMountPoint).mockImplementationOnce(async () => {
      main().prepare('UPDATE characters SET characterDocumentMountPointId = ? WHERE id = ?').run(shelf, owner.id);
    });
    expect(await remove(shelf)).toMatchObject({ status: 409, body: { error: expect.stringContaining(owner.name) } });
    expect(storeRow(shelf)).toBeDefined();
    // It is watched again.
    expect(watcher.refreshMountPoint).toHaveBeenCalledWith(shelf);
  });

  it('a store that no character has is renamed, retyped and deleted as ever', async () => {
    const shelf = await makeStore();
    expect((await change(shelf, { name: 'Tide tables' })).status).toBe(200);
    expect((await change(shelf, { storeType: 'character' })).status).toBe(200);
    expect(storeRow(shelf)).toMatchObject({ name: 'Tide tables', storeType: 'character' });
    expect((await remove(shelf)).status).toBe(200);
    expect(storeRow(shelf)).toBeUndefined();
    const project = await make('project');
    expect((await change(project.store, { name: `Harbour papers ${++n}` })).status).toBe(200);
    expect((await remove(project.store)).status).toBe(200);
  });

  it.each(['character', 'project', 'group'] as const)('a %s whose row is damaged keeps its store in the database', async (kind) => {
    const owner = await make(kind);
    damage(owner);
    const target = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'whose-store-')), 'out');
    try {
      await expect(deconvertStoreToFilesystem(owner.store, target)).rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining(owner.name) });
      expect(storeRow(owner.store)).toMatchObject({ mountType: 'database' });
    } finally {
      await fs.rm(path.dirname(target), { recursive: true, force: true });
    }
  });
});

/** What a refusal says of an owner whose row is damaged. */
const damagedSays = (owner: Owner) => `(id ${owner.id}; the record of this ${owner.kind} is damaged)`;

describe('a refusal over a holder whose row is damaged names the record', () => {
  it('on the store route, and what it says to do works', async () => {
    const owner = await make('character');
    damage(owner);
    const at = `mount-points/${owner.store}`;
    const refused = [
      await ask(storeRoute.DELETE, 'DELETE', at, owner.store),
      await ask(storeRoute.PATCH, 'PATCH', at, owner.store, { name: `Elsewhere ${++n}` }),
      await ask(storeRoute.PATCH, 'PATCH', at, owner.store, { storeType: 'documents' }),
      await ask(storeRoute.POST, 'POST', `${at}?action=deconvert`, owner.store, { targetPath: path.join(os.tmpdir(), `whose-${owner.id}`) }),
    ];
    for (const { status, body } of refused) {
      expect(status).toBe(409);
      expect(body.error).toContain(`This vault belongs to ${owner.name} ${damagedSays(owner)}`);
      expect(body.error).not.toContain('last Tuesday');
    }
    for (const { body } of refused.slice(0, 3)) {
      expect(body.error).toBe(`This vault belongs to ${owner.name} ${damagedSays(owner)}. A character whose record is damaged is missing from the list of characters. `
        + `Restore a backup from before the damage, or delete the character, with its memories, by sending the request DELETE /api/v1/characters/${owner.id}. Then try again.`);
    }

    expect((await ask(characterRoute.DELETE, 'DELETE', `characters/${owner.id}`, owner.id)).status).toBe(200);
    // The vault stays, as a store.
    expect(pathsIn(owner.store)).toContain('manifesto.md');
    expect((await ask(storeRoute.DELETE, 'DELETE', at, owner.store)).status).toBe(200);
    expect(storeRow(owner.store)).toBeUndefined();
  });

  it.each([['character', 'manifesto.md'], ['project', 'instructions.md']] as const)('in a document tool, for a %s', async (kind, at) => {
    const [actor, owner] = [await make('character'), await make(kind)];
    const write = () => useTool(actor, 'doc_write_file', { scope: 'document_store', mount_point: owner.store, path: at, content: 'The bell.', allow_shrink: true }, [owner.store]);
    expect((await write()).error).not.toContain('damaged');
    damage(owner);
    expect((await write()).error).toContain(damagedSays(owner));
  });
});

/** Two characters on the one vault. `odd` is the one a case does something to: the one made first, or the one made second. */
async function sharedVault(which: 'first' | 'second') {
  const [first, second] = [await make('character'), await make('character')];
  main().prepare('UPDATE characters SET characterDocumentMountPointId = ? WHERE id = ?').run(first.store, second.id);
  const pair = [first, { ...second, store: first.store }];
  return which === 'first' ? { odd: pair[0], other: pair[1] } : { odd: pair[1], other: pair[0] };
}
const putAway = (owner: Owner) => main().prepare('UPDATE characters SET archivedAt = ? WHERE id = ?').run('2026-01-02T00:00:00.000Z', owner.id);

describe.each(['first', 'second'] as const)('a vault that two characters have, the one in question being made %s', (which) => {
  it('is the shelf of the one who is not archived, and takes nothing new', async () => {
    const { odd: first, other: second } = await sharedVault(which);
    await writeDatabaseDocument(first.store, 'Scenarios/dusk.md', '# Dusk\n\nThe bell.');
    await writeDatabaseDocument(first.store, 'Disguises/Baron Orlov.md', `---\nid: ${crypto.randomUUID()}\nname: Baron Orlov\n---\n\nA visitor.`);
    putAway(first);

    expect(await lookupScenarioRef({ mountPointId: first.store, path: 'Scenarios/dusk.md' }, repos())).toMatchObject({ status: 'ok', location: { id: second.id } });
    const query = new URLSearchParams({ action: 'read', mountPointId: first.store, path: 'Scenarios/dusk.md' });
    expect(await ask(scenariosRoute.GET, 'GET', `scenarios?${query}`, '')).toMatchObject({ status: 200, body: { owner: { id: second.id } } });
    expect(await lookupDisguiseRef({ mountPointId: first.store, path: 'Disguises/Baron Orlov.md' }, repos())).toMatchObject({ status: 'ok', origin: { id: second.id } });
    expect(await mountOwnerResolver()(first.store)).toMatchObject({ ownerId: second.id, archivedOwner: { id: first.id, name: first.name } });
    expect(await storeOwnerOf({ id: first.store, storeType: 'character' })).toEqual({ ownerArchived: true });
  });

  it('is the shelf of the one whose row is sound', async () => {
    const { odd: first, other: second } = await sharedVault(which);
    await writeDatabaseDocument(first.store, 'Scenarios/dusk.md', '# Dusk\n\nThe bell.');
    main().prepare("UPDATE characters SET controlledBy = 'the wind' WHERE id = ?").run(first.id);
    expect(await lookupScenarioRef({ mountPointId: first.store, path: 'Scenarios/dusk.md' }, repos())).toMatchObject({ status: 'ok', location: { id: second.id } });
  });

  it('has no one shelf while a record of the two cannot be read, and a refusal still names both', async () => {
    const { odd: first, other: second } = await sharedVault(which);
    damage(first);
    const theRow = (sql: string) => /FROM "characters"[\s\S]*WHERE "id" = /.test(sql);
    const asked = await whileReadsFail(main(), theRow, () => classifyMountOrThrow(first.store));
    expect(asked.hits).toBeGreaterThan(0);
    expect(asked.error).toMatchObject({ code: 'READ_FAILED' });
    const refused = await whileReadsFail(main(), theRow, () => ask(storeRoute.DELETE, 'DELETE', `mount-points/${first.store}`, first.store));
    expect(refused.result).toMatchObject({ status: 409 });
    for (const { name } of [first, second]) expect(refused.result!.body.error).toContain(name);
    expect(await classifyMountOrThrow(first.store)).toMatchObject({ ownerId: second.id });
  });

  it('is refused a change in the names of both when both rows are damaged', async () => {
    const { odd, other } = await sharedVault(which);
    for (const owner of [odd, other]) damage(owner);
    const { status, body } = await ask(storeRoute.DELETE, 'DELETE', `mount-points/${odd.store}`, odd.store);
    expect(status).toBe(409);
    const ways = [[odd, other], [other, odd]].map(([a, b]) =>
      `Restore a backup from before the damage, or delete the characters, with their memories, by sending the requests DELETE /api/v1/characters/${a.id} and DELETE /api/v1/characters/${b.id}. Then try again.`);
    expect(ways.some((way) => (body.error as string).endsWith(way))).toBe(true);
  });

  it('is refused a change in the names of both, and what the refusal says is so', async () => {
    const { odd: first, other: second } = await sharedVault(which);
    damage(first);
    const at = `mount-points/${first.store}`;
    const remove = async () => (await ask(storeRoute.DELETE, 'DELETE', at, first.store)) as { status: number; body: { error: string } };
    for (const { status, body } of [await remove(), await ask(storeRoute.PATCH, 'PATCH', at, first.store, { name: `Elsewhere ${++n}` })]) {
      expect(status).toBe(409);
      expect(body.error).toContain(second.name);
      expect(body.error).toContain(`${first.name} ${damagedSays(first)}`);
      expect(body.error).toMatch(/Then try again\.$/);
    }
    expect((await ask(characterRoute.DELETE, 'DELETE', `characters/${first.id}`, first.id)).status).toBe(200);
    expect((await remove()).body.error).toBe(`This vault belongs to ${second.name}. Delete the character to delete the vault.`);
  });
});

/** The store of a character, which is the official store of a project as well. */
async function storeOfTwoKinds() {
  const [character, project] = [await make('character'), await make('project')];
  main().prepare('UPDATE projects SET officialMountPointId = ? WHERE id = ?').run(character.store, project.id);
  return { character, project: { ...project, store: character.store } };
}

describe('a store that a character and a project have', () => {
  it('is the vault of the character, whose row is damaged, for search and replace', async () => {
    const { character } = await storeOfTwoKinds();
    const vault = storeRow(character.store)!.name;
    for (const at of ['manifesto.md', 'Scenarios/dusk.md', 'papers/note.md']) await writeDatabaseDocument(character.store, at, 'The zeppelin.');
    damage(character);
    const run = { matcher: createTextMatcher('zeppelin', 'lantern'), userId: 'user-1', stopRequested: () => false };
    const wanted = new Set<ReplaceTargetId>(['documents']);
    const note = `"${vault}" belongs to ${character.name} ${damagedSays(character)}; the files that are part of that record were left alone.`;
    const ofVault = (notes: string[]) => notes.filter((text) => text.includes(`"${vault}"`));

    const [preview] = await storeDocumentsHandler.scan(run, wanted);
    expect(preview.records).toBe(1);
    expect(ofVault(preview.notes)).toEqual([note]);
    const [outcome] = await storeDocumentsHandler.apply(run, wanted, () => undefined);
    expect(ofVault(outcome.notes)).toEqual([note]);
    expect(await textOf(character.store, 'manifesto.md')).toBe('The zeppelin.');
    expect(await textOf(character.store, 'Scenarios/dusk.md')).toBe('The zeppelin.');
    expect(await textOf(character.store, 'papers/note.md')).toBe('The lantern.');
    index().prepare('DELETE FROM doc_mount_file_links WHERE mountPointId = ?').run(character.store);
  });

  it('stays in the database in the names of both, one of them archived or not', async () => {
    const { character, project } = await storeOfTwoKinds();
    const target = path.join(os.tmpdir(), `whose-${character.id}`);
    const why = async () => ((await deconvertStoreToFilesystem(character.store, target).catch((error: unknown) => error)) as Error).message;
    const stays = '; it has to stay in the database and cannot be moved out to a folder.';
    expect(await why()).toBe(`This store belongs to the character ${character.name} and the project ${project.name}${stays}`);
    putAway(character);
    expect(await why()).toBe(`This store belongs to the project ${project.name} and the character ${character.name}${stays}`);
  });
});

describe('a file in a store that a character and a project have', () => {
  it('is not taken out of it for another project', async () => {
    const [character, from, to] = [await make('character'), await make('project'), await make('project')];
    main().prepare('UPDATE characters SET characterDocumentMountPointId = ? WHERE id = ?').run(from.store, character.id);
    putAway(character);
    await writeDatabaseDocument(from.store, 'one.md', 'Page one');
    const { id: linkId } = index().prepare("SELECT id FROM doc_mount_file_links WHERE mountPointId = ? AND relativePath = 'one.md'").get(from.store) as { id: string };
    expect(await ask(projectRoute.POST, 'POST', `projects/${to.id}?action=add-file`, to.id, { linkId })).toMatchObject({ status: 400, body: { error: expect.stringContaining(character.name) } });
  });
});

describe('the title of an Inventory object in the vault of a character', () => {
  const objectFile = (name: string, title: string) => JSON.stringify({ id: crypto.randomUUID(), name, title, kind: 'item', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' });
  async function scene() {
    const [owner, group] = [await make('character'), await make('group')];
    await repos().groupCharacterMembers.addMember(group.id, owner.id);
    await writeDatabaseDocument(group.store, 'Inventory/sextant.json', objectFile('sextant', ''));
    return { owner, save: () => writeDatabaseDocument(owner.store, 'Inventory/mine.json', objectFile('brass-thing', 'Sextant')) };
  }

  it('is compared with the kinds of the groups of the character', async () => {
    const { owner, save } = await scene();
    await expect(save()).rejects.toMatchObject({ name: 'InventoryTitleShadowError' });
    expect(pathsIn(owner.store)).not.toContain('Inventory/mine.json');
    await writeDatabaseDocument(owner.store, 'Inventory/other.json', objectFile('brass-thing', 'Spyglass'));
    expect(pathsIn(owner.store)).toContain('Inventory/other.json');
  });

  it('is compared with them when the row of the character is damaged', async () => {
    const { owner, save } = await scene();
    damage(owner);
    await expect(save()).rejects.toThrow(/Sextant/);
    expect(pathsIn(owner.store)).not.toContain('Inventory/mine.json');
  });

  it('is compared with them when a project has the store as well', async () => {
    const { owner, save } = await scene();
    const project = await make('project');
    main().prepare('UPDATE projects SET officialMountPointId = ? WHERE id = ?').run(owner.store, project.id);
    await expect(save()).rejects.toMatchObject({ name: 'InventoryTitleShadowError' });
    damage(owner);
    await expect(save()).rejects.toMatchObject({ name: 'InventoryTitleCheckUnavailableError' });
    expect(pathsIn(owner.store)).not.toContain('Inventory/mine.json');
  });

  it('is not saved, by either door, when whose the vault is cannot be read', async () => {
    const { owner, save } = await scene();
    main().prepare('UPDATE characters SET systemTransparency = 1 WHERE id = ?').run(owner.id);
    // Whichever of the reads it is.
    for (let nth = 1; nth <= 4; nth++) {
      const direct = await whileReadsFail(main(), askingWhose('character'), save, nth);
      expect(direct.error).toBeDefined();
      const tool = await whileReadsFail(main(), askingWhose('character'), () => useTool(owner, 'doc_write_file', {
        scope: 'document_store', mount_point: owner.store, path: 'Inventory/mine.json', content: objectFile('brass-thing', 'Sextant'),
      }, [owner.store]), nth);
      expect(tool.result).toMatchObject({ success: false });
      expect(pathsIn(owner.store)).not.toContain('Inventory/mine.json');
    }
  });
});

describe('the vault of an archived character whose row is damaged', () => {
  it('is shown, searched and written to by one rule', async () => {
    const owner = await make('character');
    const shown = async () => (await ask(storeRoute.GET, 'GET', `mount-points/${owner.store}`, owner.store)).body.mountPoint as { ownerArchived?: boolean; capabilities: Record<string, boolean> };
    const searched = async () => (await resolveSearchableStores()).stores.some(({ id }) => id === owner.store);
    expect(await shown()).toMatchObject({ ownerArchived: false, capabilities: { canWrite: true, canMoveIn: true, canCreateFolder: true } });
    expect(await searched()).toBe(true);

    main().prepare('UPDATE characters SET archivedAt = ? WHERE id = ?').run('2026-01-02T00:00:00.000Z', owner.id);
    damage(owner);
    expect(await shown()).toMatchObject({ ownerArchived: true, capabilities: { canWrite: false, canMoveIn: false, canCreateFolder: false } });
    expect(await searched()).toBe(false);
  });
});

describe('a scenario or a disguise that is named by its file', () => {
  it('is found in the vault of its character, and the lookup fails when whose the store is cannot be read', async () => {
    const owner = await make('character');
    await writeDatabaseDocument(owner.store, 'Scenarios/dusk.md', '# Dusk\n\nThe bell.');
    const ref = { mountPointId: owner.store, path: 'Scenarios/dusk.md' };
    expect(await lookupScenarioRef(ref, repos())).toMatchObject({ status: 'ok', location: { scope: 'character', id: owner.id } });
    const reads: [string, (sql: string) => boolean][] = [
      ['a character', askingWhose('character')], ['a project', askingWhose('project')], ['a group', askingWhose('group')],
      ['the row', (sql) => /FROM "characters"[\s\S]*WHERE "id" = /.test(sql)],
    ];
    for (const [what, read] of reads) {
      const { error, hits } = await whileReadsFail(main(), read, () => lookupScenarioRef(ref, repos()));
      expect([what, hits > 0, (error as { code?: string } | undefined)?.code]).toEqual([what, true, 'READ_FAILED']);
    }

    await writeDatabaseDocument(owner.store, 'Disguises/Baron Orlov.md', `---\nid: ${crypto.randomUUID()}\nname: Baron Orlov\n---\n\nA visitor.`);
    const disguise = { mountPointId: owner.store, path: 'Disguises/Baron Orlov.md' };
    expect(await lookupDisguiseRef(disguise, repos())).toMatchObject({ status: 'ok', origin: { scope: 'character', id: owner.id } });
    expect((await whileReadsFail(main(), askingWhose('character'), () => lookupDisguiseRef(disguise, repos()))).error).toMatchObject({ code: 'READ_FAILED' });
  });
});

describe('the other acts that go by the owner', () => {
  it('an archived character whose row is damaged is still the owner, and archived', async () => {
    const owner = await make('character');
    main().prepare('UPDATE characters SET archivedAt = ? WHERE id = ?').run('2026-01-02T00:00:00.000Z', owner.id);
    damage(owner);
    expect(await storeOwnerOf({ id: owner.store, storeType: 'character' })).toEqual({ ownerArchived: true });
    await expect(writeDatabaseDocument(owner.store, 'papers/new.md', 'New.')).rejects.toThrow(/archived character/);
    expect(await mountOwnerResolver()(owner.store)).toEqual({ scope: 'character', ownerId: owner.id, ownerName: owner.name, archivedOwner: { id: owner.id, name: owner.name } });
  });

  it.each(['character', 'project', 'group'] as const)('search and replace leaves the files that are fields of a %s alone, its row damaged or not', async (kind) => {
    const owner = await make(kind);
    const field = kind === 'character' ? 'manifesto.md' : 'instructions.md';
    await writeDatabaseDocument(owner.store, field, 'The zeppelin.');
    await writeDatabaseDocument(owner.store, 'papers/note.md', 'The zeppelin.');
    const found = async () => {
      const [preview] = await storeDocumentsHandler.scan({
        matcher: createTextMatcher('zeppelin', 'lantern'), userId: 'user-1', stopRequested: () => false,
      }, new Set<ReplaceTargetId>(['documents']));
      return { records: preview.records, notes: preview.notes.filter((note) => note.includes(`"${storeRow(owner.store)!.name}"`)) };
    };
    const sound = await found();
    expect(sound.notes).toEqual([]);
    const unread = await whileReadsFail(main(), askingWhose(kind), found);
    expect(unread.result!.notes).toEqual([`"${storeRow(owner.store)!.name}": Could not read who this store belongs to; it was left alone.`]);
    damage(owner);
    expect(await found()).toEqual({
      records: sound.records,
      notes: [`"${storeRow(owner.store)!.name}" belongs to ${owner.name} ${damagedSays(owner)}; the files that are part of that record were left alone.`],
    });
    index().prepare('DELETE FROM doc_mount_file_links WHERE mountPointId = ?').run(owner.store);
  });

  it('a file is taken out of another project\'s store for a project, its row damaged or not, and not when that cannot be read', async () => {
    const [from, to] = [await make('project'), await make('project')];
    const linkOf = (at: string) => (index().prepare('SELECT id FROM doc_mount_file_links WHERE mountPointId = ? AND relativePath = ?').get(from.store, at) as { id: string }).id;
    const add = (linkId: string) => ask(projectRoute.POST, 'POST', `projects/${to.id}?action=add-file`, to.id, { linkId });
    for (const at of ['one.md', 'two.md']) await writeDatabaseDocument(from.store, at, `Page ${at}`);

    const unread = await whileReadsFail(main(), askingWhose('group'), () => add(linkOf('one.md')));
    const unreadProject = await whileReadsFail(main(), askingWhose('project'), () => add(linkOf('one.md')));
    for (const { result } of [unread, unreadProject]) expect(result).toMatchObject({ status: 503, body: { code: 'READ_FAILED' } });
    expect(pathsIn(from.store)).toContain('one.md');

    expect((await add(linkOf('one.md'))).status).toBe(200);
    damage(from);
    expect((await add(linkOf('two.md'))).status).toBe(200);
    expect(pathsIn(to.store)).toEqual(expect.arrayContaining(['one.md', 'two.md']));
  });
});
