/**
 * A scenario is changed where the change names it (refactor 5.1, S2.P3): the routes of
 * General, a project and a group change the properties and the text a request names, in
 * the file as it is when it is written. What somebody else saved meanwhile stands, a
 * file that is gone stays gone, and a new scenario replaces nothing. A real instance,
 * the real route table and the shelf's own request bodies.
 */

import '../../../helpers/real-instance-mocks';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getServerSession } from '@/lib/auth/session';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { deleteDatabaseDocument, readDatabaseDocumentIfExists, writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { getRepositories } from '@/lib/repositories/factory';
import { startupState } from '@/lib/startup/startup-state';
import { archivedScenarioInput, defaultScenarioInput } from '@/lib/ui/scenario/scenario-file';
import { createRouter } from '@/server/http/router';
import { ROUTE_TABLE } from '@/server/http/route-table.generated';

const router = createRouter(ROUTE_TABLE);
const ID = '7d4c1f5e-2a0b-4c3d-8e9f-0a1b2c3d4e5f';
const PIER = 'Scenarios/pier.md';
const FERRY = 'Scenarios/ferry.md';

let instance: RealInstance;
let store: string;
let base: string;
let counter = 0;

const call = (url: string, method = 'GET', body?: unknown) =>
  router.handle(new Request(`http://localhost:3000${base}${url}`, {
    method,
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  }));
const text = (path: string) => readDatabaseDocumentIfExists(store, path);

/** The store keeps milliseconds, so the next save gets a time of its own. */
async function save(path: string, content: string): Promise<void> {
  await writeDatabaseDocument(store, path, content);
  const now = Date.now();
  while (Date.now() <= now) await new Promise((resolve) => setTimeout(resolve, 1));
}

const pier = (lines: string, body: string) => `---\nid: ${ID}\nname: The Pier\n${lines}---\n\n${body}`;

beforeAll(async () => {
  instance = await startRealInstance('scenario-updates', { template: true });
  const repos = getRepositories();
  if (!(await repos.users.findById(SINGLE_USER_ID))) {
    await repos.users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
  Object.assign(startupState, { areMigrationsComplete: () => true });
  jest.mocked(getServerSession).mockResolvedValue({ user: { id: SINGLE_USER_ID } } as never);
}, 240_000);
afterAll(async () => { await instance?.stop(); });
beforeEach(async () => {
  counter += 1;
  const { id } = await getRepositories().projects.create({ name: `Harbor ${counter}` } as never);
  store = (await getRepositories().projects.findByIdRaw(id))!.officialMountPointId!;
  base = `/api/v1/projects/${id}/scenarios`;
});
afterEach(() => { jest.restoreAllMocks(); });

/** Do each of `acts` once, right after the reads of `path` that come before the store is written. */
function afterEachRead(path: string, ...acts: Array<() => Promise<unknown>>): void {
  const documents = getRepositories().docMountDocuments;
  const real = documents.findByMountPointAndPath.bind(documents);
  let acting = false;
  jest.spyOn(documents, 'findByMountPointAndPath').mockImplementation(async (mount, at) => {
    const found = await real(mount, at);
    if (!acting && mount === store && at === path && acts.length > 0) {
      acting = true;
      try { await acts.shift()!(); } finally { acting = false; }
    }
    return found;
  });
}

describe('what a shelf sends for a scenario whose text was edited since it was listed', () => {
  beforeEach(async () => {
    await save(PIER, pier('description: Low tide\n', 'Gulls.'));
    await call('');
    await save(PIER, pier('description: High tide\n', 'Gulls and a brass band.'));
  });

  it('"Set as default" changes the default and nothing else', async () => {
    const res = await call('/pier', 'PUT', defaultScenarioInput());
    expect(res.status).toBe(200);
    expect(await text(PIER)).toBe(pier('description: High tide\nisDefault: true\n', 'Gulls and a brass band.'));
  });

  it('"Archive" and "Restore" change that flag and nothing else', async () => {
    expect((await call('/pier', 'PUT', archivedScenarioInput(true))).status).toBe(200);
    expect(await text(PIER)).toBe(pier('description: High tide\narchived: true\n', 'Gulls and a brass band.'));
    expect((await call('/pier', 'PUT', archivedScenarioInput(false))).status).toBe(200);
    expect(await text(PIER)).toBe(pier('description: High tide\n', 'Gulls and a brass band.'));
  });
});

describe('an update', () => {
  const FULL = pier('description: Low tide\nisDefault: true\nmood: grim\n', 'Gulls.');

  it('of the text alone keeps the name, the description, the default and what Quilltap does not know', async () => {
    await save(PIER, FULL);
    expect((await call('/pier', 'PUT', { body: 'Fog.' })).status).toBe(200);
    expect(await text(PIER)).toBe(FULL.replace('Gulls.', 'Fog.'));
  });

  it('with an empty description removes it', async () => {
    await save(PIER, FULL);
    expect((await call('/pier', 'PUT', { description: '' })).status).toBe(200);
    expect(await text(PIER)).toBe(FULL.replace('description: Low tide\n', ''));
  });

  it('that names nothing writes nothing', async () => {
    await save(PIER, FULL);
    const before = await getRepositories().docMountDocuments.findByMountPointAndPath(store, PIER);
    expect((await call('/pier', 'PUT', {})).status).toBe(200);
    expect(await getRepositories().docMountDocuments.findByMountPointAndPath(store, PIER)).toEqual(before);
  });

  it('is laid over what somebody else saves while it runs', async () => {
    await save(PIER, FULL);
    afterEachRead(PIER,
      () => save(PIER, FULL.replace('Gulls.', 'Gulls and a band.')),
      () => save(PIER, FULL.replace('Gulls.', 'Gulls and a brass band.')));
    expect((await call('/pier', 'PUT', { description: 'Storm' })).status).toBe(200);
    expect(await text(PIER)).toBe(FULL.replace('Low tide', 'Storm').replace('Gulls.', 'Gulls and a brass band.'));
  });

  it.each([[{ body: 'Fog.' }], [{ isDefault: true }]])('%j refuses front matter that somebody broke while it ran', async (patch) => {
    const broken = '---\nname: Pier: the long one\n---\nGulls.';
    const old = '---\nisDefault: true\n---\nEngines.';
    await save(FERRY, old);
    await save(PIER, pier('', 'Gulls.'));
    afterEachRead(PIER, () => save(PIER, broken));
    const res = await call('/pier', 'PUT', patch);
    expect(res.status).toBe(409);
    expect((await res.json()).error).toContain('cannot be read');
    expect(await text(PIER)).toBe(broken);
    expect(await text(FERRY)).toBe(old);
  });

  it.each([[1], [2]])('does not make a scenario again that somebody deletes after read %i', async (n) => {
    await save(PIER, FULL);
    const wait = async () => undefined;
    afterEachRead(PIER, ...(n === 1 ? [] : [wait]), () => deleteDatabaseDocument(store, PIER));
    expect((await call('/pier', 'PUT', { body: 'Fog.' })).status).toBe(404);
    expect(await text(PIER)).toBeNull();
  });

  it('says so when the file goes on changing under it, and leaves their text', async () => {
    await save(PIER, FULL);
    let n = 0;
    const rival = () => save(PIER, FULL.replace('Gulls.', `Gull ${n += 1}.`));
    afterEachRead(PIER, rival, rival, rival, rival);
    const res = await call('/pier', 'PUT', { description: 'Storm' });
    expect(res.status).toBe(409);
    expect(await text(PIER)).toContain('Low tide');
  });

  it('of a file with no text is a 404 that writes nothing, as reading it is', async () => {
    await save(PIER, '---\nname: The Pier\n---\n');
    expect((await call('/pier', 'PUT', { isDefault: true })).status).toBe(404);
    expect(await text(PIER)).toBe('---\nname: The Pier\n---\n');
  });
});

describe('the default', () => {
  it('leaves the old one with an edit that was made after the folder was read', async () => {
    await save(FERRY, '---\nisDefault: true\n---\nEngines.');
    await save(PIER, pier('', 'Gulls.'));
    const documents = getRepositories().docMountDocuments;
    const real = documents.findManyByMountPointsInFolder.bind(documents);
    jest.spyOn(documents, 'findManyByMountPointsInFolder').mockImplementation(async (...args) => {
      const docs = await real(...args);
      const ferry = await text(FERRY);
      if (/isDefault: true/.test(ferry!)) await save(FERRY, `${ferry} And bells.`);
      return docs;
    });
    expect((await call('/pier', 'PUT', { isDefault: true })).status).toBe(200);
    expect(await text(FERRY)).toBe('---\nisDefault: false\n---\nEngines. And bells. And bells.');
  });

  it('is found under another letter case of its name, as the file is, and keeps the id it answers to', async () => {
    await save(FERRY, '---\nisDefault: true\n---\nEngines.');
    await save(PIER, 'Gulls.');
    const listed = async () => (await (await call('')).json()).scenarios as Array<{ id: string; path: string; isDefault: boolean }>;
    const before = (await listed()).find(({ path }) => path === PIER)!;
    expect((await call('/PIER', 'PUT', { isDefault: true })).status).toBe(200);
    expect((await listed()).find(({ id }) => id === before.id)).toMatchObject({ path: PIER, isDefault: true });
    expect(await text(PIER)).toContain(`id: ${before.id}`);
    expect(await text(FERRY)).toContain('isDefault: false');
  });

  it('stays where it was when the new one is deleted before the old one is told', async () => {
    const old = '---\nisDefault: true\n---\nEngines.';
    await save(FERRY, old);
    await save(PIER, pier('', 'Gulls.'));
    const documents = getRepositories().docMountDocuments;
    const real = documents.findManyByMountPointsInFolder.bind(documents);
    jest.spyOn(documents, 'findManyByMountPointsInFolder').mockImplementation(async (...args) => {
      if (/isDefault: true/.test((await text(PIER)) ?? '')) await deleteDatabaseDocument(store, PIER);
      return real(...args);
    });
    expect((await call('/pier', 'PUT', { isDefault: true })).status).toBe(404);
    expect(await text(PIER)).toBeNull();
    expect(await text(FERRY)).toBe(old);
  });
});

it('of two scenarios made at once under one name, one is made and the other is refused', async () => {
  const answers = await Promise.all(['Gulls.', 'Fog.'].map(async (body) =>
    ({ body, status: (await call('', 'POST', { filename: 'pier', name: 'The Pier', body })).status })));
  expect(answers.map(({ status }) => status).sort()).toEqual([201, 400]);
  expect(await text(PIER)).toContain(answers.find(({ status }) => status === 201)!.body);
});
