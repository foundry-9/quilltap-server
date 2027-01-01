/**
 * The files that cut-off saves leave in a store's folder, shown to the person who
 * decides about them (the owner's ruling on refactor 5.1's S8.P12): the list, the
 * removal and the keeping, through the routes, on a real instance and real folders.
 */

jest.unmock('@/lib/auth/session');
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: () => true, waitForReady: async () => true, areMigrationsComplete: () => true,
    isPepperResolved: () => true, getPhase: () => 'complete', getPepperState: () => 'resolved',
    getStructuralProblems: () => [], getStartupStop: () => null, addMigrationWarning: () => undefined,
  },
}));
// ESM only, and reached through the routes' imports.
jest.mock('fontkit', () => ({}));
jest.mock('@/lib/services/markdown-render-html', () => ({}));
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
// Started and not waited for by a save, and it would outlive the suite.
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));

import '../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { afterSync } from '../../helpers/failing-writes';
import { looksUnder } from '../../helpers/disk-looks';
import { startRealInstance, type RealInstance } from '../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getRepositories } from '@/lib/repositories/factory';
import { writeOverFile } from '@/lib/mount-index/disk-write';
import { scanMountPoint } from '@/lib/mount-index/scanner';
import type { StoreLeftover, StoreLeftovers } from '@/lib/mount-index/store-leftovers.types';
import { forgetLeftovers } from '@/lib/mount-index/write-leftovers';
import * as storeRoute from '@/server/routes/v1/mount-points/[id]/route';

const OLD = '# Harbour\n\nThe old text.';
// Whole seconds, which every disk gives back as they were.
const LONG_AGO = new Date(Math.floor(Date.now() / 1000) * 1000 - 24 * 60 * 60_000);
const posix = process.platform === 'win32' ? it.skip : it;

let instance: RealInstance;
let store: string;
let root: string;
const made: Array<{ id: string; root: string }> = [];

const at = (relativePath: string) => path.join(root, relativePath);
const read = (relativePath: string) => fs.readFile(at(relativePath), 'utf-8');
const row = async () => (await getRepositories().docMountPoints.findById(store))!;
const scan = async () => scanMountPoint(await row());
const unfinished = (name: string) => `.${name}.${randomUUID()}.qtwrite`;
const earlier = (name: string) => `.${name}.${randomUUID()}.qtkeep`;

async function leave(relativePath: string, text: string, when = LONG_AGO): Promise<string> {
  await fs.mkdir(path.dirname(at(relativePath)), { recursive: true });
  await fs.writeFile(at(relativePath), text);
  await fs.utimes(at(relativePath), when, when);
  return relativePath;
}

type Handler = (request: Request, context: unknown) => Promise<Response>;
async function call<T = { error?: string; code?: string }>(method: 'GET' | 'POST', action: string, body?: object, id = store) {
  const res = await (storeRoute[method] as Handler)(
    new Request(`http://localhost:3000/api/v1/mount-points/${id}?action=${action}`, {
      method, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    }),
    { params: Promise.resolve({ id }) },
  );
  return { status: res.status, body: await res.json() as T };
}
const list = async (): Promise<StoreLeftovers> => {
  const { status, body } = await call<StoreLeftovers>('GET', 'leftovers');
  expect({ status, body }).toMatchObject({ status: 200 });
  return body;
};
const listed = async (relativePath: string): Promise<StoreLeftover> => (await list()).leftovers.find((one) => one.path === relativePath)!;
const act = async (action: 'remove-leftover' | 'keep-leftover', { path: file, sizeBytes, mtimeMs }: StoreLeftover) =>
  call<{ error?: string; code?: string; keptAs?: string; leftoverRemoved?: boolean }>('POST', action, { path: file, sizeBytes, mtimeMs });

beforeAll(async () => {
  instance = await startRealInstance('store-leftovers');
  if (!(await getRepositories().users.findById(SINGLE_USER_ID))) {
    await getRepositories().users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
}, 240_000);

afterAll(async () => { await instance?.stop(); });

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'store-leftovers-')));
  store = (await getRepositories().docMountPoints.create({
    name: `Harbour Shelf ${randomUUID().slice(0, 8)}`, basePath: root, mountType: 'filesystem', storeType: 'documents',
    includePatterns: [], excludePatterns: ['attic'], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never)).id;
  made.push({ id: store, root });
  await fs.writeFile(at('notes.md'), OLD);
});

afterEach(async () => {
  jest.restoreAllMocks();
  const { docMountFileLinks: links, docMountPoints } = getRepositories();
  for (const { id, root: folder } of made.splice(0)) {
    for (const link of await links.findByMountPointId(id)) await links.deleteWithGC(link.id);
    await docMountPoints.delete(id);
    await fs.chmod(folder, 0o755).catch(() => undefined);
    await fs.rm(folder, { recursive: true, force: true });
  }
});

describe('the list', () => {
  it('says what each is, whose it is and whether that is there', async () => {
    const save = await leave(unfinished('notes.md'), 'half');
    const first = await leave(`Letters/${unfinished('never saved.md')}`, 'all there is');
    const copy = await leave(earlier('notes.md'), OLD);
    await leave(`attic/${unfinished('notes.md')}`, 'left out by the patterns');
    const { leftovers, ...rest } = await list();
    expect(rest).toEqual({ notShown: 0, notRead: 0, lookedAt: expect.any(String) });
    expect(leftovers).toHaveLength(3);
    expect(leftovers).toEqual(expect.arrayContaining([
      { path: save, kind: 'unfinished-save', sizeBytes: 4, mtimeMs: LONG_AGO.getTime(), documentPath: 'notes.md', documentExists: true },
      { path: first, kind: 'unfinished-save', sizeBytes: 12, mtimeMs: LONG_AGO.getTime(), documentPath: 'Letters/never saved.md', documentExists: false },
      { path: copy, kind: 'earlier-text', sizeBytes: OLD.length, mtimeMs: LONG_AGO.getTime(), documentPath: 'notes.md', documentExists: true },
    ]));
  });

  it('does not walk the folder again after a scan, and looks at each file again', async () => {
    const gone = await leave(unfinished('notes.md'), 'half');
    const stays = await leave(unfinished('other.md'), 'half');
    await scan();
    await fs.unlink(at(gone));
    const { answer, looks } = await looksUnder(root, list);
    expect(answer.leftovers.map((one) => one.path)).toEqual([stays]);
    expect(looks.filter((look) => /readdir|opendir/.test(look))).toEqual([]);
  });

  it('walks again after a save that left its safety copy', async () => {
    if (process.platform === 'win32') return;
    await scan();
    expect((await list()).leftovers).toEqual([]);
    await fs.link(at('notes.md'), at('twin.md'));
    // Another program replaces the file while it is written in place, so the copy stays.
    const handle = await fs.open(at('notes.md'), 'r');
    const prototype = Object.getPrototypeOf(handle) as { writeFile: (...args: unknown[]) => Promise<void> };
    await handle.close();
    const real = prototype.writeFile;
    jest.spyOn(prototype, 'writeFile').mockImplementation(async function (this: unknown, ...args: unknown[]) {
      await real.apply(this, args);
      await fs.unlink(at('notes.md'));
    });
    await expect(writeOverFile(at('notes.md'), 'new')).rejects.toMatchObject({ name: 'ReplacedMeanwhileError' });
    jest.restoreAllMocks();
    const copy = (await fs.readdir(root)).find((name) => name.endsWith('.qtkeep'))!;
    // At once, though it was made a moment ago: this process knows that its save is over.
    expect((await list()).leftovers).toMatchObject([{ path: copy, kind: 'earlier-text', documentExists: false }]);
  });

  posix.each([['one name', false, '.qtwrite'], ['two names', true, '.qtkeep']])('leaves out the file of a save that is running, and neither action takes it: %s', async (_names, linked, suffix) => {
    if (linked) await fs.link(at('notes.md'), at('twin.md'));
    let during: { shown: number; answers: unknown[] } | undefined;
    const mine = async () => (await fs.readdir(root)).find((name) => name.endsWith(suffix));
    await afterSync(async () => (await mine()) !== undefined, async () => {
      const name = (await mine())!;
      const stat = await fs.stat(at(name));
      // As old as can be: only the account of running saves tells.
      await fs.utimes(at(name), LONG_AGO, LONG_AGO);
      forgetLeftovers();
      const fake = { path: name, sizeBytes: stat.size, mtimeMs: LONG_AGO.getTime() } as StoreLeftover;
      during = { shown: (await list()).leftovers.length, answers: [await act('remove-leftover', fake), await act('keep-leftover', fake)] };
    });
    await writeOverFile(at('notes.md'), 'The new text.');
    const refused = { status: 409, body: { error: expect.stringContaining('still running') } };
    expect(during).toMatchObject({ shown: 0, answers: [refused, refused] });
    expect(await read('notes.md')).toBe('The new text.');
    expect((await fs.readdir(root)).sort()).toEqual(linked ? ['notes.md', 'twin.md'] : ['notes.md']);
  });

  it('describes at most 200, and counts the rest', async () => {
    for (let n = 0; n < 203; n++) await leave(unfinished(`note ${n}.md`), 'half');
    const answer = await list();
    expect(answer.leftovers).toHaveLength(200);
    expect(answer.notShown).toBe(3);
  });

  it('leaves out a fresh one that another process may be writing', async () => {
    await leave(unfinished('notes.md'), 'half', new Date());
    await leave(earlier('notes.md'), 'half', new Date(Date.now() - 1000));
    expect((await list()).leftovers).toEqual([]);
  });

  it('a folder that is away is no empty list', async () => {
    await scan();
    await fs.rename(root, `${root}-away`);
    const { status, body } = await call('GET', 'leftovers');
    await fs.rename(`${root}-away`, root);
    expect(status).toBe(409);
    expect(body.error).toMatch(/does not exist/);
    expect(JSON.stringify(body)).not.toContain(root);
  });

  posix('counts a folder that cannot be read', async () => {
    if (process.getuid?.() === 0) return;
    await fs.mkdir(at('shut'), { mode: 0o000 });
    const answer = await list();
    await fs.chmod(at('shut'), 0o755);
    expect(answer).toMatchObject({ leftovers: [], notRead: 1 });
  });

  it('looks at nothing of a store that no scan has finished', async () => {
    await leave(unfinished('notes.md'), 'half');
    await getRepositories().docMountPoints.update(store, { enabled: false } as never);
    const { answer, looks } = await looksUnder(root, () => call('GET', 'leftovers'));
    expect(answer.status).toBe(409);
    expect(looks).toEqual([]);
  });

  it('a store that is not there is a 404', async () => {
    expect((await call('GET', 'leftovers', undefined, randomUUID())).status).toBe(404);
  });
});

describe('removing one', () => {
  it('deletes that file and no other, once', async () => {
    const one = await listed(await leave(unfinished('notes.md'), 'half'));
    const other = await leave(earlier('notes.md'), OLD);
    const answers = await Promise.all([act('remove-leftover', one), act('remove-leftover', one)]);
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 404]);
    expect((await fs.readdir(root)).sort()).toEqual([other, 'notes.md'].sort());
    expect(await read('notes.md')).toBe(OLD);
  });

  it('refuses one that changed since it was listed', async () => {
    const one = await listed(await leave(unfinished('notes.md'), 'half'));
    await leave(one.path, 'something else');
    for (const action of ['remove-leftover', 'keep-leftover'] as const) {
      expect(await act(action, one)).toMatchObject({ status: 409, body: { code: 'CONFLICT', error: expect.stringContaining('has changed') } });
    }
    expect(await read(one.path)).toBe('something else');
  });

  it.each(['notes.md', '../outside', `../${unfinished('x.md')}`, `.notes.md.${randomUUID()}.txt`])('takes nothing but the name of a leftover: %s', async (name) => {
    for (const action of ['remove-leftover', 'keep-leftover'] as const) {
      expect((await act(action, { path: name, sizeBytes: OLD.length, mtimeMs: 0 } as StoreLeftover)).status).toBe(400);
    }
    expect(await read('notes.md')).toBe(OLD);
  });

  posix('does not follow a linked folder out of the store', async () => {
    const outside = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'outside-')));
    const name = unfinished('x.md');
    await fs.writeFile(path.join(outside, name), 'half');
    await fs.utimes(path.join(outside, name), LONG_AGO, LONG_AGO);
    await fs.symlink(outside, at('door'));
    expect((await list()).leftovers).toEqual([]);
    expect((await act('remove-leftover', { path: `door/${name}`, sizeBytes: 4, mtimeMs: LONG_AGO.getTime() } as StoreLeftover)).status).toBe(400);
    expect(await fs.readFile(path.join(outside, name), 'utf-8')).toBe('half');
    await fs.rm(outside, { recursive: true });
  });

  it('a frozen store shows its leftovers and keeps them', async () => {
    await leave(unfinished('notes.md'), 'half');
    await scan();
    await getRepositories().docMountPoints.update(store, { enabled: false } as never);
    forgetLeftovers();
    const [one] = (await list()).leftovers;
    for (const action of ['remove-leftover', 'keep-leftover'] as const) {
      expect(await act(action, one)).toMatchObject({ status: 409, body: { storeShut: true, error: expect.stringContaining('Harbour Shelf') } });
    }
    expect(await read(one.path)).toBe('half');
  });

  it('a body that names no size is a 400', async () => {
    const name = await leave(unfinished('notes.md'), 'half');
    expect((await call('POST', 'remove-leftover', { path: name })).status).toBe(400);
    expect(await read(name)).toBe('half');
  });
});

describe('keeping one', () => {
  const entry = (relativePath: string) => getRepositories().docMountFileLinks.findByMountPointAndPath(store, relativePath);

  it('gives the first save of a document the name it was to have', async () => {
    const one = await listed(await leave(`Letters/${unfinished('never saved.md')}`, 'all there is'));
    expect(await act('keep-leftover', one)).toMatchObject({ status: 200, body: { keptAs: 'Letters/never saved.md', leftoverRemoved: true } });
    expect(await fs.readdir(at('Letters'))).toEqual(['never saved.md']);
    expect(await read('Letters/never saved.md')).toBe('all there is');
    expect(await entry('Letters/never saved.md')).not.toBeNull();
  });

  it('puts it beside a document that is there, and writes over nothing', async () => {
    await fs.writeFile(at('notes (earlier text).md'), 'somebody\'s own');
    const [copyPath, savePath] = [await leave(earlier('notes.md'), 'the old text'), await leave(unfinished('notes.md'), 'the new text')];
    const [copy, save] = [await listed(copyPath), await listed(savePath)];
    expect((await act('keep-leftover', copy)).body.keptAs).toBe('notes (earlier text 2).md');
    expect((await act('keep-leftover', save)).body.keptAs).toBe('notes (unfinished save).md');
    expect((await fs.readdir(root)).sort()).toEqual(['notes (earlier text 2).md', 'notes (earlier text).md', 'notes (unfinished save).md', 'notes.md']);
    expect([await read('notes.md'), await read('notes (earlier text).md'), await read('notes (earlier text 2).md')]).toEqual([OLD, 'somebody\'s own', 'the old text']);
  });

  it('closes the text of a file that was closed by another of its names', async () => {
    const closed = '---\ncharacter_read: false\n---\nThe harbormaster lied.';
    const one = await listed(await leave(earlier('secret.txt'), closed));
    expect((await act('keep-leftover', one)).body.keptAs).toBe('secret.txt');
    expect(await entry('secret.txt')).toMatchObject({ allowCharacterRead: false });
  });

  it('is not offered where the name was cut, and refused', async () => {
    const one = await listed(await leave(earlier('n'.repeat(209)), 'the old text'));
    expect(one).toMatchObject({ documentPath: null, documentExists: null });
    expect((await act('keep-leftover', one)).status).toBe(400);
    expect(await read(one.path)).toBe('the old text');
  });
});
