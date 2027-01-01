/**
 * A store, a name or an owner that cannot be read is not one that is missing
 * (refactor 5.1, S1.P4), on a real instance.
 *
 * Each of these acted on "nothing there": an owner got a second, empty store,
 * the bundle of an archived character was deleted, a folder's row was pruned,
 * and a one-time repair was marked as done. A damaged row is damaged in the
 * file, and a failed read is the driver's own error for a bad disk.
 */

jest.unmock('@/lib/auth/session');
// The route middleware asks whether start-up is over.
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: () => true,
    waitForReady: async () => true,
    areMigrationsComplete: () => true,
    isPepperResolved: () => true,
    getPhase: () => 'complete',
    getPepperState: () => 'resolved',
    getStructuralProblems: () => [],
    getStartupStop: () => null,
  },
}));

import '../../../helpers/real-instance-mocks';

jest.setTimeout(60_000);

import { promises as fs, renameSync } from 'fs';
import os from 'os';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { whileReadsFail } from '../../../helpers/failing-reads';
import { archiveBundleExistsSync, writeArchiveBundleBytes } from '@/lib/characters/archive-bundles';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { readInstanceSettingTextSync, writeInstanceSettingTextSync } from '@/lib/instance-settings/raw-sync';
import { ensureCharacterVault } from '@/lib/mount-index/character-vault';
import { ensureOwnerOfficialStore } from '@/lib/mount-index/ensure-owner-store';
import { reconcileStoreNames } from '@/lib/mount-index/reconcile-store-names';
import { scanMountPoint } from '@/lib/mount-index/scanner';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { getRepositories } from '@/lib/repositories/factory';
import { rekeyProjectRoleplayTemplatePointers } from '@/lib/startup/rekey-project-roleplay-template-pointers';
import { inspectCharacterVault, repairCharacterVault } from '@/lib/characters/vault/health';
import { readDatabaseDocument, writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { backfillGroupStores } from '@/lib/startup/backfill-group-stores';
import { backfillProjectStores } from '@/lib/startup/backfill-project-stores';
import { processOneCharacter } from '@/migrations/scripts/cutover-characters-to-vault';
import { DELETE } from '@/server/routes/v1/files/[id]/route';
import * as groupRoute from '@/server/routes/v1/groups/[id]/route';
import * as groupScenarios from '@/server/routes/v1/groups/[id]/scenarios/route';
import * as groupsRoute from '@/server/routes/v1/groups/route';
import * as projectRoute from '@/server/routes/v1/projects/[id]/route';
import * as projectScenarios from '@/server/routes/v1/projects/[id]/scenarios/route';
import * as projectsRoute from '@/server/routes/v1/projects/route';

let instance: RealInstance;
const repos = () => getRepositories();
const main = () => getRawDatabase()!;
const index = () => getRawMountIndexDatabase()!;

beforeAll(async () => { instance = await startRealInstance('qt-stores-owners', { template: true }); }, 240_000);
afterAll(async () => { await instance?.stop(); });
beforeEach(() => jest.clearAllMocks());

/** Put a value in a stored row that its schema refuses. Returns the cure. */
function damage(db: 'main' | 'index', table: string, id: string, column: string, value: unknown): () => void {
  const handle = db === 'main' ? main() : index();
  const { was } = handle.prepare(`SELECT "${column}" AS was FROM "${table}" WHERE id = ?`).get(id) as { was: unknown };
  const set = (to: unknown) => handle.prepare(`UPDATE "${table}" SET "${column}" = ? WHERE id = ?`).run(to, id).changes;
  expect(set(value)).toBe(1);
  return () => { set(was); };
}

const storeCount = () => (index().prepare('SELECT count(*) AS n FROM doc_mount_points').get() as { n: number }).n;
const storeNameOf = (id: string) => (index().prepare('SELECT name FROM doc_mount_points WHERE id = ?').get(id) as { name: string }).name;

describe.each(['project', 'group'] as const)('the official store of a %s (L016)', (kind) => {
  const owners = () => (kind === 'project' ? repos().projects : repos().groups);
  const linksTable = `${kind}_doc_mount_links`;
  const make = async () => {
    const { id, name, officialMountPointId } = await owners().create({ name: `Lantern ${crypto.randomUUID()}` } as never);
    return { id, name, store: officialMountPointId! };
  };
  const pointerOf = (id: string) => (main().prepare(`SELECT officialMountPointId AS p FROM "${kind}s" WHERE id = ?`).get(id) as { p: string | null }).p;
  const losePointer = (id: string) => main().prepare(`UPDATE "${kind}s" SET officialMountPointId = NULL WHERE id = ?`).run(id);
  // Under another name than its store has, as after a rename: the store's own name is taken, and that alone would stop a second one.
  const ensure = (owner: { id: string }) => ensureOwnerOfficialStore(kind, owner.id, `Renamed ${crypto.randomUUID()}`);

  it('is kept when the row of the store is damaged', async () => {
    const owner = await make();
    const before = storeCount();
    const mend = damage('index', 'doc_mount_points', owner.store, 'scanStatus', 'dozing');
    try {
      expect(await ensure(owner)).toEqual({ mountPointId: owner.store, created: false });
    } finally {
      mend();
    }
    expect(storeCount()).toBe(before);
    expect(pointerOf(owner.id)).toBe(owner.store);
  });

  it('is kept when the store cannot be looked up, whichever read fails', async () => {
    const owner = await make();
    const before = storeCount();
    for (let nth = 1; nth <= 3; nth++) {
      await whileReadsFail(index(), (sql) => /doc_mount_points/.test(sql), () => ensure(owner), nth);
      expect(pointerOf(owner.id)).toBe(owner.store);
      expect(storeCount()).toBe(before);
    }
    const outcome = await whileReadsFail(index(), (sql) => /doc_mount_points/.test(sql), () => ensure(owner));
    expect(storeCount()).toBe(before);
    expect(pointerOf(owner.id)).toBe(owner.store);
    expect(outcome.error).toMatchObject({ code: 'READ_FAILED' });
  });

  it('is not replaced by a new one when its links cannot be read', async () => {
    const owner = await make();
    losePointer(owner.id);
    const before = storeCount();

    const outcome = await whileReadsFail(index(), (sql) => sql.includes(linksTable), () => ensure(owner));

    expect(outcome.hits).toBeGreaterThan(0);
    expect(outcome.error).toMatchObject({ code: 'READ_FAILED' });
    expect(storeCount()).toBe(before);
    expect(pointerOf(owner.id)).toBeNull();
  });

  it.each([
    ['a store it is linked to', 'doc_mount_points', 'scanStatus', 'dozing'],
    ['the link to its store', linksTable, 'createdAt', 'last Tuesday'],
  ])('is neither made nor adopted while the row of %s is damaged', async (_what, table, column, value) => {
    const owner = await make();
    losePointer(owner.id);
    const before = storeCount();
    const rowId = table === linksTable
      ? (index().prepare(`SELECT id FROM "${linksTable}" WHERE mountPointId = ?`).get(owner.store) as { id: string }).id
      : owner.store;
    const mend = damage('index', table, rowId, column, value);
    try {
      await expect(ensure(owner)).rejects.toMatchObject({ code: 'INVALID_ROW', id: rowId });
    } finally {
      mend();
    }
    expect(storeCount()).toBe(before);
    expect(pointerOf(owner.id)).toBeNull();
    // Mended, it is found again.
    expect(await ensure(owner)).toMatchObject({ mountPointId: owner.store, created: false, adopted: true });
  });

  it('is made anew when the store is truly gone', async () => {
    const owner = await make();
    index().prepare('DELETE FROM doc_mount_points WHERE id = ?').run(owner.store);

    const ensured = await ensure(owner);

    expect(ensured).toMatchObject({ created: true });
    expect(pointerOf(owner.id)).toBe(ensured!.mountPointId);
  });

  it('is an error, and not "no such owner", when the row of the owner cannot be read', async () => {
    const owner = await make();

    const outcome = await whileReadsFail(main(), (sql) => sql.includes(`"${kind}s"`), () => ensure(owner));

    expect(outcome.hits).toBeGreaterThan(0);
    expect(outcome.error).toMatchObject({ code: 'READ_FAILED' });
    const mend = damage('main', `${kind}s`, owner.id, 'createdAt', 'last Tuesday');
    await expect(ensure(owner)).rejects.toMatchObject({ code: 'INVALID_ROW', id: owner.id });
    mend();
    expect(await ensureOwnerOfficialStore(kind, crypto.randomUUID(), 'Nobody')).toBeNull();
  });
});

describe.each([
  ['project', projectRoute, projectsRoute, projectScenarios, backfillProjectStores],
  ['group', groupRoute, groupsRoute, groupScenarios, backfillGroupStores],
] as const)('the own store of a %s beside a damaged row that is not it', (kind, one, all, scenarios, backfill) => {
  const owners = () => (kind === 'project' ? repos().projects : repos().groups);
  const links = () => (kind === 'project' ? repos().projectDocMountLinks : repos().groupDocMountLinks);
  const at = (rest: string, init?: RequestInit) => new Request(`http://localhost:3000/api/v1/${kind}s${rest}`, init);

  /** An owner with no usable pointer, linked to its own sound store and to a second one. */
  async function ownerWithNeighbour(shape: { mountType: string; storeType: string }, pointer: string | null = null) {
    const { id, name, officialMountPointId } = await owners().create({ name: `Almanac ${crypto.randomUUID()}` } as never);
    const neighbour = (await repos().docMountPoints.create({
      name: `Shelf ${crypto.randomUUID()}`, basePath: shape.mountType === 'database' ? '' : '/nowhere/shelf', includePatterns: [], excludePatterns: [], enabled: true,
      lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
      fileCount: 0, chunkCount: 0, totalSizeBytes: 0, ...shape,
    } as never)).id;
    const link = (await links().link(id, neighbour)).id;
    main().prepare(`UPDATE "${kind}s" SET officialMountPointId = ? WHERE id = ?`).run(pointer, id);
    return { id, name, own: officialMountPointId!, neighbour, link };
  }

  const CASES = [
    ['a database-backed store', { mountType: 'database', storeType: 'documents' }, 'store', null],
    ['a folder-backed store', { mountType: 'filesystem', storeType: 'documents' }, 'store', null],
    ['a store of type character', { mountType: 'database', storeType: 'character' }, 'store', null],
    ['the link to a store', { mountType: 'database', storeType: 'documents' }, 'link', null],
    ['a database-backed store, with a stale pointer', { mountType: 'database', storeType: 'documents' }, 'store', crypto.randomUUID()],
  ] as const;

  it.each(CASES)('is adopted, and its pages open: %s', async (_what, shape, damagedRow, pointer) => {
    const owner = await ownerWithNeighbour(shape, pointer);
    const mend = damagedRow === 'store'
      ? damage('index', 'doc_mount_points', owner.neighbour, 'scanStatus', 'dozing')
      : damage('index', `${kind}_doc_mount_links`, owner.link, 'createdAt', 'last Tuesday');
    try {
      expect(await backfill()).toMatchObject({ errors: 0 });
      const params = { params: Promise.resolve({ id: owner.id }) };
      expect((await owners().findByIdRaw(owner.id))?.officialMountPointId).toBe(owner.own);
      expect((await one.GET(at(`/${owner.id}`), params)).status).toBe(200);
      expect(JSON.stringify(await (await all.GET(at(''))).json())).toContain(owner.id);
      const made = await scenarios.POST(
        at(`/${owner.id}/scenarios`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ filename: 'harbour', name: 'Harbour', body: 'Fog.' }) }), params);
      expect(made.status).toBe(201);
    } finally {
      mend();
    }
  });

  it.each([
    ['folder-backed', { mountType: 'filesystem', storeType: 'documents' }],
    ['of type character', { mountType: 'database', storeType: 'character' }],
  ] as const)('is adopted under a name of before a rename too, when the damaged store is %s', async (_what, shape) => {
    const owner = await ownerWithNeighbour(shape);
    const mend = damage('index', 'doc_mount_points', owner.neighbour, 'scanStatus', 'dozing');
    try {
      expect(await ensureOwnerOfficialStore(kind, owner.id, 'Another name')).toMatchObject({ mountPointId: owner.own, adopted: true });
    } finally {
      mend();
    }
  });

  it('is not guessed at when the damaged store may be it: the store of another name is not taken', async () => {
    const owner = await ownerWithNeighbour({ mountType: 'database', storeType: 'documents' });
    const before = storeCount();
    const mend = damage('index', 'doc_mount_points', owner.neighbour, 'scanStatus', 'dozing');
    try {
      await expect(ensureOwnerOfficialStore(kind, owner.id, 'Another name')).rejects.toMatchObject({ code: 'INVALID_ROW', id: owner.neighbour });
    } finally {
      mend();
    }
    expect(storeCount()).toBe(before);
  });

  it('is told of by the routes when its own row is damaged, as the middleware tells it', async () => {
    const { id, officialMountPointId } = await owners().create({ name: `Almanac ${crypto.randomUUID()}` } as never);
    main().prepare(`UPDATE "${kind}s" SET officialMountPointId = NULL WHERE id = ?`).run(id);
    const mend = damage('index', 'doc_mount_points', officialMountPointId!, 'scanStatus', 'dozing');
    try {
      const params = { params: Promise.resolve({ id }) };
      const made = await scenarios.POST(
        at(`/${id}/scenarios`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ filename: 'harbour', name: 'Harbour', body: 'Fog.' }) }), params);
      expect(made.status).toBe(500);
      expect(await made.json()).toMatchObject({ code: 'INVALID_ROW', details: { table: 'doc_mount_points', id: officialMountPointId } });
      const got = await one.GET(at(`/${id}`), params);
      expect(got.status).toBe(503);
      expect(await got.json()).toMatchObject({ [`${kind}Id`]: id });
    } finally {
      mend();
    }
  });
});

describe.each(['project', 'group'] as const)('a store that somebody else points at, and a %s linked to it', (kind) => {
  const owners = () => (kind === 'project' ? repos().projects : repos().groups);
  const links = () => (kind === 'project' ? repos().projectDocMountLinks : repos().groupDocMountLinks);
  const prefix = kind === 'project' ? 'Project Files: ' : 'Group Files: ';
  const other = kind === 'project' ? 'group' : 'project';
  const pointerOf = (id: string, of: string = kind) => (main().prepare(`SELECT officialMountPointId AS p FROM "${of}s" WHERE id = ?`).get(id) as { p: string | null }).p;
  // The links of an owner come in the order of the ids of their stores, so a case says which id is the lower.
  const storeId = (place: 'low' | 'high') => `${place === 'low' ? '0' : 'f'}${crypto.randomUUID().slice(1)}`;
  const makeStore = async (name: string, id: string) => (await repos().docMountPoints.create({
    name, basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null, fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never, { id })).id;
  const makeOwner = async (name: string, store: string) => {
    const { id } = await owners().createBoundToStore({ name } as never, store);
    await links().link(id, store);
    return id;
  };
  const ensure = (id: string, name: string) => ensureOwnerOfficialStore(kind, id, name);

  /** B is called X and has `<prefix>X`. A is linked to that store too, has one of its own, and its pointer is lost. */
  async function scene(ownIs: 'low' | 'high', ownNameOf: (x: string) => string) {
    const x = `Saga ${crypto.randomUUID()}`;
    const theirs = await makeStore(`${prefix}${x}`, storeId(ownIs === 'low' ? 'high' : 'low'));
    const own = await makeStore(ownNameOf(x), storeId(ownIs));
    const b = await makeOwner(x, theirs);
    const a = await makeOwner(x, own);
    await links().link(a, theirs);
    main().prepare(`UPDATE "${kind}s" SET officialMountPointId = NULL WHERE id = ?`).run(a);
    return { x, a, b, own, theirs };
  }
  const SCENES = [
    ['the two have one name', 'low', (x: string) => `${prefix}${x} (2)`],
    ['the two have one name', 'high', (x: string) => `${prefix}${x} (2)`],
    ['it took the name of the other', 'low', () => `${prefix}Before ${crypto.randomUUID()}`],
    ['it took the name of the other', 'high', () => `${prefix}Before ${crypto.randomUUID()}`],
    ['its store has a name of its own', 'high', () => `Shelf ${crypto.randomUUID()}`],
  ] as const;

  it.each(SCENES)('gets its own store back, where %s (its store has the %s id)', async (_what, ownIs, ownNameOf) => {
    const { x, a, b, own, theirs } = await scene(ownIs, ownNameOf);

    expect(await ensure(a, x)).toEqual({ mountPointId: own, created: false, adopted: true });

    expect([pointerOf(a), pointerOf(b)]).toEqual([own, theirs]);
  });

  it.each([
    ['its store', 'low'], ['its store', 'high'], ['the link to its store', 'low'], ['the link to its store', 'high'],
  ] as const)('is told of its own damaged row, and not given the other store: %s (the %s id)', async (which, ownIs) => {
    const { x, a, b, own, theirs } = await scene(ownIs, (name) => `${prefix}${name} (2)`);
    const before = storeCount();
    const linkId = (index().prepare(`SELECT id FROM "${kind}_doc_mount_links" WHERE "${kind}Id" = ? AND mountPointId = ?`).get(a, own) as { id: string }).id;
    const mend = which === 'its store'
      ? damage('index', 'doc_mount_points', own, 'scanStatus', 'dozing')
      : damage('index', `${kind}_doc_mount_links`, linkId, 'createdAt', 'last Tuesday');
    try {
      await expect(ensure(a, x)).rejects.toMatchObject({ code: 'INVALID_ROW', id: which === 'its store' ? own : linkId });
    } finally {
      mend();
    }
    expect([pointerOf(a), pointerOf(b), storeCount()]).toEqual([null, theirs, before]);
  });

  it.each([false, true])('gets a new one when it is linked to that store alone (the row of that store damaged: %s)', async (isDamaged) => {
    const x = `Saga ${crypto.randomUUID()}`;
    const theirs = await makeStore(`${prefix}${x}`, storeId('low'));
    const b = await makeOwner(x, theirs);
    const a = await makeOwner(x, theirs);
    main().prepare(`UPDATE "${kind}s" SET officialMountPointId = NULL WHERE id = ?`).run(a);
    const row = () => index().prepare('SELECT * FROM doc_mount_points WHERE id = ?').get(theirs);
    const mend = isDamaged ? damage('index', 'doc_mount_points', theirs, 'scanStatus', 'dozing') : () => undefined;
    const before = row();

    const ensured = await ensure(a, x);

    expect(row()).toEqual(before);
    mend();
    expect(ensured).toMatchObject({ created: true });
    expect(storeNameOf(ensured!.mountPointId)).toBe(`${prefix}${x} (2)`);
    expect([pointerOf(a), pointerOf(b)]).toEqual([ensured!.mountPointId, theirs]);
  });

  it(`does not take the store of a ${other} or of a character either`, async () => {
    const x = `Saga ${crypto.randomUUID()}`;
    const ofOther = await (kind === 'project' ? repos().groups : repos().projects).create({ name: x } as never);
    const ofCharacter = await makeStore(`Shelf ${crypto.randomUUID()}`, storeId('low'));
    const character = await repos().characters.create({ name: x } as never);
    main().prepare('UPDATE characters SET characterDocumentMountPointId = ? WHERE id = ?').run(ofCharacter, character.id);
    const a = await makeOwner(x, ofOther.officialMountPointId!);
    await links().link(a, ofCharacter);
    main().prepare(`UPDATE "${kind}s" SET officialMountPointId = NULL WHERE id = ?`).run(a);

    expect(await ensure(a, x)).toMatchObject({ created: true });

    expect(pointerOf(ofOther.id, other)).toBe(ofOther.officialMountPointId);
  });

  it('stays without one when it cannot be read who points at the stores', async () => {
    const { x, a, theirs, b } = await scene('low', (name) => `${prefix}${name} (2)`);
    const before = storeCount();
    for (const pointer of ['"projects" WHERE "officialMountPointId" IN', '"groups" WHERE "officialMountPointId" IN', '"characters" WHERE "characterDocumentMountPointId" IN']) {
      const { hits, error } = await whileReadsFail(main(), (sql) => sql.includes(pointer), () => ensure(a, x));
      expect(hits).toBe(1);
      expect(error).toMatchObject({ code: 'READ_FAILED' });
    }
    expect([pointerOf(a), pointerOf(b), storeCount()]).toEqual([null, theirs, before]);
  });

  it('is adopted as before when nobody points at it, by its name or as the only one there is', async () => {
    const x = `Saga ${crypto.randomUUID()}`;
    for (const name of [`${prefix}${x}`, `Shelf ${x}`]) {
      const store = await makeStore(name, storeId('low'));
      const a = await makeOwner(x, store);
      main().prepare(`UPDATE "${kind}s" SET officialMountPointId = NULL WHERE id = ?`).run(a);
      expect(await ensure(a, x)).toEqual({ mountPointId: store, created: false, adopted: true });
    }
  });

  const setPointer = (of: string, id: string, to: string | null) =>
    expect(main().prepare(`UPDATE "${of}s" SET officialMountPointId = ? WHERE id = ?`).run(to, id).changes).toBe(1);

  /** B is called X and has the store of that name. A is a guest of it. Both have lost their pointers. */
  async function bothLost({ theirs: place, ownOfA, ofB = kind, pointerOfB = null }: { theirs: 'low' | 'high'; ownOfA: boolean; ofB?: 'project' | 'group'; pointerOfB?: string | null }) {
    const x = `Saga ${crypto.randomUUID()}`;
    const theirs = await makeStore(`${ofB === 'project' ? 'Project Files: ' : 'Group Files: '}${x}`, storeId(place));
    const repo = ofB === 'project' ? repos().projects : repos().groups;
    const b = (await repo.createBoundToStore({ name: x } as never, theirs)).id;
    await (ofB === 'project' ? repos().projectDocMountLinks : repos().groupDocMountLinks).link(b, theirs);
    const own = ownOfA ? await makeStore(`${prefix}Before ${crypto.randomUUID()}`, storeId(place === 'low' ? 'high' : 'low')) : null;
    const a = await makeOwner(`Guest ${x}`, own ?? theirs);
    await links().link(a, theirs);
    setPointer(kind, a, null);
    setPointer(ofB, b, pointerOfB);
    return { x, a, b, own, theirs, ensureA: () => ensure(a, `Guest ${x}`), ensureB: () => ensureOwnerOfficialStore(ofB, b, x) };
  }

  describe.each([
    ['lost its pointer', kind, null],
    ['has a pointer to a store that is gone', kind, crypto.randomUUID()],
    [`is a ${other}`, other, null],
  ] as const)('whose owner %s, like the guest', (_how, ofB, pointerOfB) => {
    it.each([
      ['the guest', 'low', false], ['the guest', 'low', true], ['the guest', 'high', true],
      ['the owner', 'low', false], ['the owner', 'low', true], ['the owner', 'high', true],
    ] as const)('goes back to its owner when %s is looked at first (its id is %s; the guest has one of its own: %s)', async (first, theirs, ownOfA) => {
      const scene = await bothLost({ theirs, ownOfA, ofB, pointerOfB });

      const order = first === 'the guest' ? [scene.ensureA, scene.ensureB] : [scene.ensureB, scene.ensureA];
      for (const look of order) await look();

      expect(pointerOf(scene.b, ofB)).toBe(scene.theirs);
      const ofGuest = pointerOf(scene.a)!;
      if (scene.own) expect(ofGuest).toBe(scene.own);
      else expect(storeNameOf(ofGuest)).toBe(`${prefix}Guest ${scene.x}`);
    });
  });

  it('is left alone when it cannot be read which owners have lost theirs', async () => {
    const { a, b, ensureA } = await bothLost({ theirs: 'low', ownOfA: true });
    const before = storeCount();
    for (const table of ['projects', 'groups']) {
      const { hits, error } = await whileReadsFail(main(), (sql) => sql.includes(`SELECT "id", "name" FROM "${table}"`), ensureA);
      expect(hits).toBe(1);
      expect(error).toMatchObject({ code: 'READ_FAILED' });
    }
    expect([pointerOf(a), pointerOf(b), storeCount()]).toEqual([null, null, before]);
  });

  describe.each(['generalMountPointId', 'userUploadsMountPointId', 'lanternBackgroundsMountPointId'])('a built-in store (%s)', (key) => {
    const row = (id: string) => index().prepare('SELECT * FROM doc_mount_points WHERE id = ?').get(id);
    // One that adopted it all the same would hold it, and the next case would prove nothing.
    afterEach(() => { main().prepare(`UPDATE "${kind}s" SET officialMountPointId = NULL WHERE officialMountPointId = ?`).run(readInstanceSettingTextSync(key)); });
    const guest = async () => {
      const builtIn = readInstanceSettingTextSync(key)!;
      const x = `Saga ${crypto.randomUUID()}`;
      const a = await makeOwner(x, builtIn);
      setPointer(kind, a, null);
      return { builtIn, x, a };
    };

    it.each(['as it is', 'named as the own store would be', 'damaged'])('is never adopted: %s', async (how) => {
      const { builtIn, x, a } = await guest();
      const mend = how === 'as it is' ? () => undefined
        : how === 'damaged' ? damage('index', 'doc_mount_points', builtIn, 'scanStatus', 'dozing')
          : damage('index', 'doc_mount_points', builtIn, 'name', `${prefix}${x}`);
      try {
        const before = row(builtIn);
        expect(before).toBeDefined();

        const ensured = await ensure(a, x);

        expect(ensured).toMatchObject({ created: true });
        expect(ensured!.mountPointId).not.toBe(builtIn);
        expect(pointerOf(a)).toBe(ensured!.mountPointId);
        expect(row(builtIn)).toEqual(before);
      } finally {
        mend();
      }
    });

    it('makes the owner wait when it cannot be read which one it is', async () => {
      const { x, a } = await guest();
      const before = storeCount();

      const { hits, error } = await whileReadsFail(main(), (sql, args) => sql.includes('"instance_settings"') && JSON.stringify(args).includes(key), () => ensure(a, x));

      expect(hits).toBeGreaterThan(0);
      expect(error).toMatchObject({ code: 'READ_FAILED' });
      expect([pointerOf(a), storeCount()]).toEqual([null, before]);
    });
  });
});

describe('the old vault of a character that lost its link (L016)', () => {
  const unlinked = async (name: string) => {
    const character = await repos().characters.create({ name } as never);
    await repos().characters.update(character.id, { characterDocumentMountPointId: null } as never);
    return { id: character.id, name, vault: character.characterDocumentMountPointId! };
  };
  const ensure = ({ id, name }: { id: string; name: string }) => ensureCharacterVault({ id, name, characterDocumentMountPointId: null });

  it.each([
    ['the stores', 'index', /FROM "?doc_mount_points/],
    ['the files of the vault', 'index', /doc_mount_file_links/],
    ['whose vault it is', 'main', /characterDocumentMountPointId"? IN /],
  ] as const)('gets no second vault when it cannot be read: %s', async (_what, database, sqlOf) => {
    const wren = await unlinked(`Wren ${crypto.randomUUID()}`);
    const before = storeCount();

    const outcome = await whileReadsFail(database === 'main' ? main() : index(), (sql) => sqlOf.test(sql), () => ensure(wren));

    expect(outcome.hits).toBeGreaterThan(0);
    expect(outcome.error).toMatchObject({ code: 'READ_FAILED' });
    expect(storeCount()).toBe(before);
    expect(await ensure(wren)).toMatchObject({ mountPointId: wren.vault, adopted: true });
  });

  /** One character with a vault and a damaged row, and a second of the same name whose vault is gone. */
  const namesakes = async (secondName = (name: string) => name) => {
    const name = `Isolde ${crypto.randomUUID()}`;
    const first = await repos().characters.create({ name, description: 'The first, and her own.' } as never);
    const second = await repos().characters.create({ name: secondName(name), description: 'The second.' } as never);
    index().prepare('DELETE FROM doc_mount_points WHERE id = ?').run(second.characterDocumentMountPointId);
    damage('main', 'characters', first.id, 'controlledBy', 'nobody');
    const textOfFirst = async () => (await readDatabaseDocument(first.characterDocumentMountPointId!, 'description.md')).content;
    return { first, second, name, textOfFirst };
  };
  const pointerOf = (id: string) => (main().prepare('SELECT characterDocumentMountPointId AS p FROM characters WHERE id = ?').get(id) as { p: string | null }).p;

  it.each([
    ['the same letters', (name: string) => name],
    ['another case', (name: string) => name.toUpperCase()],
  ])('is not the vault of a namesake whose row is damaged: it gets its own, in %s', async (_what, secondName) => {
    const { first, second, textOfFirst } = await namesakes(secondName);
    const before = await textOfFirst();

    const result = await ensure({ id: second.id, name: second.name });

    expect(result.created).toBe(true);
    expect(result.mountPointId).not.toBe(first.characterDocumentMountPointId);
    expect(pointerOf(second.id)).toBe(result.mountPointId);
    expect(pointerOf(first.id)).toBe(first.characterDocumentMountPointId);
    expect(storeNameOf(result.mountPointId)).toBe(`${second.name} Character Vault (2)`);
    expect(await textOfFirst()).toBe(before);
  });

  it.each(['its pointer names a vault that is gone', 'it has no pointer'])('is not taken from a namesake by the cutover migration: %s', async (which) => {
    const { first, second, textOfFirst } = await namesakes();
    const before = await textOfFirst();
    const row = { ...(await repos().characters.findByIdRaw(second.id)), description: 'The second.', identity: '', manifesto: '', personality: '', exampleDialogues: '', readPropertiesFromDocumentStore: 0 };
    if (which === 'it has no pointer') Object.assign(row, { characterDocumentMountPointId: null });

    const outcome = await processOneCharacter(row as never);

    expect(outcome).toMatchObject({ action: which === 'it has no pointer' ? 'vault-created' : 'vault-recreated' });
    expect(outcome.vaultMountPointId).not.toBe(first.characterDocumentMountPointId);
    expect(pointerOf(second.id)).toBe(outcome.vaultMountPointId);
    expect((await readDatabaseDocument(outcome.vaultMountPointId!, 'description.md')).content).toContain('The second.');
    expect(await textOfFirst()).toBe(before);
  });

  it('is named when its own row is damaged, and no second one is made', async () => {
    const wren = await unlinked(`Wren ${crypto.randomUUID()}`);
    const before = storeCount();
    const mend = damage('index', 'doc_mount_points', wren.vault, 'scanStatus', 'dozing');
    try {
      await expect(ensure(wren)).rejects.toMatchObject({ code: 'INVALID_ROW', id: wren.vault });
    } finally {
      mend();
    }
    expect(storeCount()).toBe(before);
  });

  it('gives a new one a free name beside a damaged vault that a namesake holds', async () => {
    const { first, second } = await namesakes();
    const mend = damage('index', 'doc_mount_points', first.characterDocumentMountPointId!, 'scanStatus', 'dozing');
    const result = await ensure({ id: second.id, name: second.name });
    mend();

    expect(result.created).toBe(true);
    expect(storeNameOf(result.mountPointId)).toBe(`${second.name} Character Vault (2)`);
  });
});

describe('the repair of a vault', () => {
  const withVault = async () => {
    const character = await repos().characters.create({ name: `Hester ${crypto.randomUUID()}`, description: 'Keeps bees.' } as never);
    return { id: character.id, vault: character.characterDocumentMountPointId! };
  };
  const rowOf = async (id: string) => (await repos().characters.findByIdRaw(id))!;

  it('makes no second vault beside one whose row is damaged, also after a rename', async () => {
    const { id, vault } = await withVault();
    main().prepare('UPDATE characters SET name = ? WHERE id = ?').run(`Hester Vane ${crypto.randomUUID()}`, id);
    const before = storeCount();
    const mend = damage('index', 'doc_mount_points', vault, 'scanStatus', 'dozing');
    try {
      const { seeded, health } = await repairCharacterVault(await rowOf(id));
      expect({ seeded, linked: health.linked }).toEqual({ seeded: [], linked: true });
    } finally {
      mend();
    }
    expect(storeCount()).toBe(before);
    expect((await rowOf(id)).characterDocumentMountPointId).toBe(vault);
  });

  it('changes nothing when a read of it fails, whichever, in a frozen vault too', async () => {
    const { id, vault } = await withVault();
    const was = JSON.parse((await readDatabaseDocument(vault, 'properties.json')).content) as object;
    await writeDatabaseDocument(vault, 'properties.json', JSON.stringify({ ...was, aliases: ['Bee'] }));
    const settings = (await readDatabaseDocument(vault, 'properties.json')).content;
    const row = await rowOf(id);
    const before = storeCount();
    for (const enabled of [0, 1]) {
      index().prepare('UPDATE doc_mount_points SET enabled = ? WHERE id = ?').run(enabled, vault);
      for (let nth = 1; ; nth++) {
        const { hits } = await whileReadsFail(index(), () => true, () => repairCharacterVault(row), nth);
        expect(storeCount()).toBe(before);
        expect((await rowOf(id)).characterDocumentMountPointId).toBe(vault);
        expect((await readDatabaseDocument(vault, 'properties.json')).content).toBe(settings);
        if (hits < nth) break;
      }
    }
    const asked = await whileReadsFail(index(), (sql) => /FROM "?doc_mount_points"?/.test(sql), () => inspectCharacterVault(row));
    expect(asked.error).toMatchObject({ code: 'READ_FAILED' });
  });
});

describe('the bundle of an archived character (L017)', () => {
  const held = async () => {
    const bundle = crypto.randomUUID();
    await writeArchiveBundleBytes(bundle, Buffer.from('effects'));
    const { id } = await repos().characters.create({ name: 'Ambrose' } as never);
    main().prepare('UPDATE characters SET archiveFileId = ?, archivedAt = ? WHERE id = ?').run(bundle, '2026-08-01T00:00:00.000Z', id);
    return { bundle, id };
  };
  const remove = (id: string, query = '') =>
    DELETE(new Request(`http://localhost:3000/api/v1/files/${id}${query}`, { method: 'DELETE' }), { params: Promise.resolve({ id }) });

  it('is kept when it cannot be read who holds it', async () => {
    const { bundle } = await held();

    const { hits, result } = await whileReadsFail(main(), (sql) => /FROM "?characters"?/.test(sql), () => remove(bundle));

    expect(hits).toBeGreaterThan(0);
    expect(result!.status).toBe(503);
    expect(await result!.json()).toMatchObject({ code: 'READ_FAILED' });
    expect(archiveBundleExistsSync(bundle)).toBe(true);
  });

  it('is kept when the row of its holder is damaged, and names them', async () => {
    const { bundle, id } = await held();
    damage('main', 'characters', id, 'controlledBy', 'nobody');

    const response = await remove(bundle);

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: expect.stringContaining('Ambrose'), details: { code: 'ARCHIVE_BUNDLE_HELD', characterId: id },
    });
    expect(archiveBundleExistsSync(bundle)).toBe(true);
  });

  it('is found held by an id in capitals, which a disk may take for the same folder', async () => {
    const { bundle, id } = await held();

    expect(await repos().characters.findArchiveHolder(bundle.toUpperCase())).toEqual({ id, name: 'Ambrose' });
  });

  it('goes when nobody holds it, and when the delete is forced', async () => {
    const loose = crypto.randomUUID();
    await writeArchiveBundleBytes(loose, Buffer.from('effects'));
    const { bundle } = await held();

    expect((await remove(loose)).status).toBe(200);
    expect((await remove(bundle, '?force=true')).status).toBe(200);
    expect(archiveBundleExistsSync(loose)).toBe(false);
    expect(archiveBundleExistsSync(bundle)).toBe(false);
  });
});

describe('the folder rows of a folder-backed store (L024)', () => {
  let root: string;
  let store: string;
  beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'qt-folder-rows-')));
    await fs.mkdir(path.join(root, 'maps', 'old'), { recursive: true });
    await fs.writeFile(path.join(root, 'maps', 'old', 'bay.md'), 'The bay.');
    await fs.writeFile(path.join(root, 'kept.md'), 'Kept.');
    store = (await repos().docMountPoints.create({
      name: `Charts ${crypto.randomUUID()}`, basePath: root, mountType: 'filesystem', storeType: 'documents',
      includePatterns: [], excludePatterns: [], enabled: true, lastScannedAt: null, scanStatus: 'idle', lastScanError: null,
      conversionStatus: 'idle', conversionError: null, fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
    } as never)).id;
    await scan();
    expect(folders()).toEqual(['maps', 'maps/old']);
    await fs.rm(path.join(root, 'maps'), { recursive: true });
  });
  afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

  const scan = async () => scanMountPoint((await repos().docMountPoints.findById(store))!);
  const folders = () => (index().prepare('SELECT path FROM doc_mount_folders WHERE mountPointId = ? ORDER BY path').all(store) as { path: string }[]).map((row) => row.path);
  const scanStatus = () => (index().prepare('SELECT scanStatus FROM doc_mount_points WHERE id = ?').get(store) as { scanStatus: string }).scanStatus;
  const folderId = (at: string) => (index().prepare('SELECT id FROM doc_mount_folders WHERE mountPointId = ? AND path = ?').get(store, at) as { id: string }).id;

  it('go when their directories have gone', async () => {
    const result = await scan();

    expect(result.foldersPruned).toBe(2);
    expect(folders()).toEqual([]);
  });

  it('stay when the folders cannot be read, and the scan ends as it should', async () => {
    const { hits, result } = await whileReadsFail(index(), (sql) => /FROM "?doc_mount_folders"?/.test(sql), scan);

    expect(hits).toBeGreaterThan(0);
    expect(result!.errors).toEqual([]);
    expect(folders()).toEqual(['maps', 'maps/old']);
    expect(scanStatus()).toBe('idle');
  });

  it('stay when it cannot be read what is filed under them, and the scan ends as it should', async () => {
    // The only bytes of an upload are in the database, and nothing of it is on disk.
    await storeMountFile({
      mountPointId: store, relativePath: 'maps/old/chart.pdf', data: Buffer.from('ink'), originalMimeType: 'application/pdf',
      transcodeImages: false, extractText: false, treatNativeTextAsDocument: false, assetStorage: 'database', collisionStrategy: 'overwrite',
    });
    await fs.rm(path.join(root, 'maps'), { recursive: true, force: true });

    // The list of files that is read once the folders are known, and not the scan's own before it.
    let foldersRead = false;
    const { hits, result } = await whileReadsFail(index(), (sql) => {
      foldersRead ||= /FROM "?doc_mount_folders"?/.test(sql);
      return foldersRead && /l\.relativePath[\s\S]*WHERE l\.mountPointId = \?\s*$/.test(sql);
    }, scan);

    expect(hits).toBe(1);
    expect(folders()).toEqual(['maps', 'maps/old']);
    expect(result!.errors).toEqual([]);
    expect(scanStatus()).toBe('idle');
    // With the read back, the upload holds its folders all the same.
    await scan();
    expect(folders()).toEqual(['maps', 'maps/old']);
  });

  it('stay when the folder of the store goes away while they are looked at', async () => {
    const away = `${root}-away`;
    let looked = 0;
    await whileReadsFail(index(), (sql) => {
      if (/FROM "?doc_mount_folders"?/.test(sql) && looked++ === 0) renameSync(root, away);
      return false;
    }, scan);
    renameSync(away, root);

    expect(looked).toBeGreaterThan(0);
    expect(folders()).toEqual(['maps', 'maps/old']);
  });

  it('that is damaged stays, with the folders above it, and the others go', async () => {
    const mend = damage('index', 'doc_mount_folders', folderId('maps/old'), 'createdAt', 'last Tuesday');

    const result = await scan();

    expect(folders()).toEqual(['maps', 'maps/old']);
    expect(result.errors).toEqual([expect.stringMatching(/^maps\/old: /)]);
    expect(scanStatus()).toBe('idle');
    mend();
    expect((await scan()).errors).toEqual([]);
    expect(folders()).toEqual([]);
  });

  it('that is damaged and has no path is named by its id', async () => {
    const id = folderId('maps/old');
    index().prepare(`UPDATE doc_mount_folders SET path = '', createdAt = 'last Tuesday' WHERE id = ?`).run(id);

    expect((await scan()).errors).toEqual([expect.stringMatching(new RegExp(`^folder ${id}: the record of this folder is damaged`))]);
  });

  it('go beside a damaged one of another place', async () => {
    await fs.mkdir(path.join(root, 'charts'));
    await fs.writeFile(path.join(root, 'charts', 'bay.md'), 'The bay, again.');
    await fs.mkdir(path.join(root, 'maps', 'old'), { recursive: true });
    await fs.writeFile(path.join(root, 'maps', 'old', 'bay.md'), 'The bay.');
    await scan();
    expect(folders()).toEqual(['charts', 'maps', 'maps/old']);
    await fs.rm(path.join(root, 'maps'), { recursive: true });
    await fs.rm(path.join(root, 'charts'), { recursive: true });
    damage('index', 'doc_mount_folders', folderId('charts'), 'createdAt', 'last Tuesday');

    const result = await scan();

    expect(folders()).toEqual(['charts']);
    expect(result.foldersPruned).toBe(2);
    expect(result.errors).toEqual([expect.stringMatching(/^charts: /)]);
  });
});

// The damaged row of a character is in `every-row-accounted-for.integration.test.ts` (S1.P10).
describe('the names of the stores (L030)', () => {
  const vaultOf = async (name: string) => {
    const { id, characterDocumentMountPointId } = await repos().characters.create({ name } as never);
    return { id, vault: characterDocumentMountPointId! };
  };

  it('stay when the characters or the stores cannot be read', async () => {
    const { vault } = await vaultOf('Cordelia');

    const noCharacters = await whileReadsFail(main(), (sql) => /FROM "?characters"?/.test(sql), () => reconcileStoreNames('test'));
    const noStores = await whileReadsFail(index(), (sql) => /FROM "?doc_mount_points"?/.test(sql), () => reconcileStoreNames('test'));

    expect([noCharacters.hits, noStores.hits].every((hits) => hits > 0)).toBe(true);
    expect(storeNameOf(vault)).toBe('Cordelia Character Vault');
  });

  it('are brought into line in a frozen store and in the vault of an archived character too', async () => {
    const frozen = await vaultOf('Rosalind');
    const archived = await vaultOf('Tobias');
    index().prepare('UPDATE doc_mount_points SET enabled = 0 WHERE id = ?').run(frozen.vault);
    main().prepare('UPDATE characters SET name = ? WHERE id = ?').run('Rosalind Vane', frozen.id);
    main().prepare('UPDATE characters SET name = ?, archivedAt = ? WHERE id = ?').run('Tobias Vane', '2026-08-01T00:00:00.000Z', archived.id);

    await reconcileStoreNames('test');

    expect(storeNameOf(frozen.vault)).toBe('Rosalind Vane Character Vault');
    expect(storeNameOf(archived.vault)).toBe('Tobias Vane Character Vault');
  });
});

describe('the repair of the projects\' roleplay templates (L032)', () => {
  const KEY = 'builtInRoleplayTemplateRekeys';
  const OLD = '0b0e2a51-6a5c-4d0f-9d7a-0d6d3f1f0a01';
  const FIXED = '0b0e2a51-6a5c-4d0f-9d7a-0d6d3f1f0a02';
  const project = async () => (await repos().projects.create({ name: `Folio ${crypto.randomUUID()}`, defaultRoleplayTemplateId: OLD } as never));
  const templateOf = async (id: string) => (await repos().projects.findById(id))?.defaultRoleplayTemplateId;
  const mapKept = () => readInstanceSettingTextSync(KEY) !== null;
  beforeEach(() => {
    main().exec('DELETE FROM projects');
    writeInstanceSettingTextSync(KEY, JSON.stringify({ [OLD]: FIXED }));
  });

  it('is done, and the map goes, when every project was looked at', async () => {
    const { id } = await project();

    expect(await rekeyProjectRoleplayTemplatePointers()).toEqual({ scanned: 1, updated: 1, errors: 0 });
    expect(await templateOf(id)).toBe(FIXED);
    expect(mapKept()).toBe(false);
  });

  it('keeps the map when the row of a project is damaged, and repairs the others', async () => {
    const damaged = await project();
    const sound = await project();
    const mend = damage('main', 'projects', damaged.id, 'createdAt', 'last Tuesday');

    const result = await rekeyProjectRoleplayTemplatePointers();

    mend();
    expect(result).toEqual({ scanned: 2, updated: 1, errors: 1 });
    expect(await templateOf(sound.id)).toBe(FIXED);
    expect(mapKept()).toBe(true);
    // The next start finishes it.
    await rekeyProjectRoleplayTemplatePointers();
    expect(await templateOf(damaged.id)).toBe(FIXED);
    expect(mapKept()).toBe(false);
  });

  it('keeps the map when the store of a project cannot be used, and repairs the others', async () => {
    const broken = await project();
    const sound = await project();
    // Its settings file has gone from the list of the store.
    const moved = index().prepare(`UPDATE doc_mount_file_links SET relativePath = 'away.json' WHERE mountPointId = ? AND relativePath = 'properties.json'`);
    expect(moved.run(broken.officialMountPointId).changes).toBe(1);

    const result = await rekeyProjectRoleplayTemplatePointers();

    expect(result).toEqual({ scanned: 2, updated: 1, errors: 1 });
    expect(await templateOf(sound.id)).toBe(FIXED);
    expect(mapKept()).toBe(true);
  });

  it('keeps the map when the projects cannot be read', async () => {
    await project();

    const { hits } = await whileReadsFail(main(), (sql) => /FROM "?projects"?/.test(sql), rekeyProjectRoleplayTemplatePointers);

    expect(hits).toBeGreaterThan(0);
    expect(mapKept()).toBe(true);
  });
});
