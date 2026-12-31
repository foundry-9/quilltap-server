/**
 * A store that is frozen takes no sync that would write into it (refactor 5.1,
 * S9.P31, #1499): nothing changes in the store, in the folder or in the sync's own
 * record. The same holds for one frozen while the sync is planned. A run that only
 * reads the store goes ahead (S9.P33, #1512): a dry run, whichever way it looks,
 * and a sync towards the disk; no row of the store changes. A sync that has begun to change things finishes. A
 * real instance and the real route, which is the one way
 * in: `quilltap stores sync` posts to it.
 */

jest.unmock('@/lib/auth/session');
// The route middleware asks whether start-up is over.
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: () => true, waitForReady: async () => true, areMigrationsComplete: () => true,
    isPepperResolved: () => true, getPhase: () => 'complete', getPepperState: () => 'resolved',
    getStructuralProblems: () => [], getStartupStop: () => null,
  },
}));
// ESM only, and reached through the route's imports.
jest.mock('fontkit', () => ({}));
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
// The watcher queues a store's chunks two seconds after a write, and would outlast the suite.
jest.mock('@/lib/mount-index/db-store-events', () => ({
  ...jest.requireActual('@/lib/mount-index/db-store-events'), onDocumentWritten: jest.fn(),
}));

/** Run after each change the sync makes. */
let mockAfterChange: (() => Promise<void>) | undefined;
/** Run once the sync has read both sides. */
let mockAfterWalk: (() => Promise<void>) | undefined;
jest.mock('@/lib/mount-index/sync/walk-disk', () => {
  const actual = jest.requireActual('@/lib/mount-index/sync/walk-disk');
  return {
    ...actual,
    walkDisk: async (...args: unknown[]) => { const walk = await actual.walkDisk(...args); await mockAfterWalk?.(); return walk; },
  };
});
jest.mock('@/lib/mount-index/sync/apply-disk', () => {
  const actual = jest.requireActual('@/lib/mount-index/sync/apply-disk');
  return {
    ...actual,
    applyDiskAction: async (...args: unknown[]) => { await actual.applyDiskAction(...args); await mockAfterChange?.(); },
  };
});
jest.mock('@/lib/mount-index/sync/apply-store', () => {
  const actual = jest.requireActual('@/lib/mount-index/sync/apply-store');
  return {
    ...actual,
    applyStoreAction: async (...args: unknown[]) => { await actual.applyStoreAction(...args); await mockAfterChange?.(); },
  };
});

import '../../../../helpers/real-instance-mocks';

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getRepositories } from '@/lib/repositories/factory';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { deleteDatabaseDocument, writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { linkFile } from '@/lib/mount-index/file-ops';
import type { SyncReport } from '@/lib/mount-index/sync';
import { POST } from '@/server/routes/v1/mount-points/[id]/route';

const MANIFEST = '.quilltap-sync.json';

let instance: RealInstance | undefined;
let workDir: string;
let count = 0;
let store: string;
let folder: string;
const repos = () => getRepositories();
const index = () => getRawMountIndexDatabase()!;

const setStore = (patch: object) => repos().docMountPoints.update(store, patch as never);

async function sync(body: object = {}): Promise<{ status: number; body: SyncReport & { error?: string } }> {
  const answer = await POST(
    new Request(`http://localhost:3000/api/v1/mount-points/${store}?action=sync`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetPath: folder, ...body }),
    }),
    { params: Promise.resolve({ id: store }) },
  );
  return { status: answer.status, body: await answer.json() };
}

/** Every row the store has, its texts included. */
function storeRows() {
  const all = (sql: string) => index().prepare(sql).all(store);
  return {
    links: all('SELECT * FROM doc_mount_file_links WHERE mountPointId = ? ORDER BY id'),
    folders: all('SELECT * FROM doc_mount_folders WHERE mountPointId = ? ORDER BY id'),
    chunks: all('SELECT id, linkId FROM doc_mount_chunks WHERE mountPointId = ? ORDER BY id'),
    texts: all('SELECT d.* FROM doc_mount_documents d JOIN doc_mount_file_links l ON l.fileId = d.fileId WHERE l.mountPointId = ? ORDER BY d.id'),
  };
}

/** Every entry of the folder with its text and time, the sync's record included; null when it is not there. */
async function folderNow(): Promise<Record<string, string> | null> {
  const names = await fs.readdir(folder, { recursive: true }).catch(() => null);
  if (!names) return null;
  const out: Record<string, string> = {};
  for (const name of names.sort()) {
    const at = path.join(folder, name);
    const stat = await fs.stat(at);
    out[name] = stat.isDirectory() ? 'folder' : `${stat.mtimeMs} ${await fs.readFile(at, 'utf-8')}`;
  }
  return out;
}

const textInStore = async (relativePath: string) => {
  const link = await repos().docMountFileLinks.findByMountPointAndPath(store, relativePath);
  return link ? (await repos().docMountDocuments.findByFileId(link.fileId))?.content : undefined;
};
const onDisk = (relativePath: string, text: string) => fs.writeFile(path.join(folder, relativePath), text);
const textOnDisk = (relativePath: string) => fs.readFile(path.join(folder, relativePath), 'utf-8').catch(() => undefined);

/** A store and a folder that agreed once, and have since changed on both sides: new, edited and deleted files. */
async function changedOnBothSides() {
  for (const name of ['edited-in-store', 'edited-on-disk', 'deleted-in-store', 'deleted-on-disk']) {
    await writeDatabaseDocument(store, `${name}.md`, `${name}, as agreed`);
  }
  expect((await sync()).status).toBe(200);
  await writeDatabaseDocument(store, 'new-in-store.md', 'new in the store');
  await writeDatabaseDocument(store, 'edited-in-store.md', 'edited in the store');
  await deleteDatabaseDocument(store, 'deleted-in-store.md');
  await onDisk('new-on-disk.md', 'new on disk');
  await onDisk('edited-on-disk.md', 'edited on disk');
  await fs.rm(path.join(folder, 'deleted-on-disk.md'));
}

/** Both sides hold every change, and the next run has nothing to do. */
async function expectInStep() {
  const expected = {
    'new-in-store.md': 'new in the store', 'edited-in-store.md': 'edited in the store', 'deleted-in-store.md': undefined,
    'new-on-disk.md': 'new on disk', 'edited-on-disk.md': 'edited on disk', 'deleted-on-disk.md': undefined,
  };
  for (const [name, text] of Object.entries(expected)) {
    expect([name, await textInStore(name)]).toEqual([name, text]);
    expect([name, await textOnDisk(name)]).toEqual([name, text]);
  }
  const again = await sync();
  expect(again.status).toBe(200);
  expect(again.body.actions).toEqual([]);
}

beforeAll(async () => {
  instance = await startRealInstance('sync-switched-off');
  workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sync-switched-off-work-'));
  if (!(await repos().users.findById(SINGLE_USER_ID))) {
    await repos().users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
}, 240_000);

beforeEach(async () => {
  store = (await repos().docMountPoints.create({
    name: `Boathouse ${++count}`, basePath: '', mountType: 'database', storeType: 'documents',
    includePatterns: [], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never)).id;
  folder = path.join(workDir, `folder-${count}`);
});

afterEach(() => { mockAfterChange = undefined; mockAfterWalk = undefined; });

afterAll(async () => {
  await instance?.stop();
  if (workDir) await fs.rm(workDir, { recursive: true, force: true });
});

const FROZEN = () => `Cannot sync the document store "Boathouse ${count}": the store is frozen. Unfreeze it and try again.`;

describe('a sync of a frozen store', () => {
  it.each(['both', 'to-store'])('direction %s: is refused, and neither side nor the record changes', async (direction) => {
    await changedOnBothSides();
    await setStore({ enabled: false });
    const before = { rows: storeRows(), folder: await folderNow() };
    expect(before.folder).toHaveProperty([MANIFEST]);

    const refused = await sync({ direction });

    expect({ rows: storeRows(), folder: await folderNow() }).toEqual(before);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe(FROZEN());

    // Unfrozen, the same store syncs.
    await setStore({ enabled: true });
    expect((await sync()).body.summary.failed).toBe(0);
    await expectInStep();
  });

  it.each(['both', 'to-store', 'to-disk'])('a dry run, direction %s, answers with the plan of an open store, and nothing changes', async (direction) => {
    await changedOnBothSides();
    const open = await sync({ direction, dryRun: true });
    await setStore({ enabled: false });
    const before = { rows: storeRows(), folder: await folderNow() };

    const frozen = await sync({ direction, dryRun: true });

    expect(frozen.status).toBe(200);
    expect(frozen.body.actions).toEqual(open.body.actions);
    expect(frozen.body.actions.length).toBeGreaterThan(0);
    expect({ rows: storeRows(), folder: await folderNow() }).toEqual(before);
  });

  it('towards the disk: the folder takes what the store has, and the store does not change', async () => {
    await changedOnBothSides();
    await setStore({ enabled: false });
    const before = { rows: storeRows(), store: await repos().docMountPoints.findById(store) };

    const done = await sync({ direction: 'to-disk' });

    expect(done.status).toBe(200);
    expect(done.body.summary.failed).toBe(0);
    expect({ rows: storeRows(), store: await repos().docMountPoints.findById(store) }).toEqual(before);
    expect(await textOnDisk('new-in-store.md')).toBe('new in the store');
    expect(await textOnDisk('edited-in-store.md')).toBe('edited in the store');
    // What only the folder has stays there for the store to take once it is open.
    expect(await textOnDisk('new-on-disk.md')).toBe('new on disk');
    expect(await textOnDisk('edited-on-disk.md')).toBe('edited on disk');
    await setStore({ enabled: true });
    expect((await sync()).body.summary.failed).toBe(0);
    await expectInStep();
  });

  it.each([{ dryRun: true }, { direction: 'to-disk' }])('one that is being converted is refused all the same: %j', async (body) => {
    await setStore({ conversionStatus: 'converting' });
    expect((await sync(body)).status).toBe(409);
  });

  it('does not make the folder when it is not there', async () => {
    await writeDatabaseDocument(store, 'a.md', 'a');
    await setStore({ enabled: false });
    expect((await sync()).status).toBe(409);
    expect(await folderNow()).toBeNull();
  });
});

describe('a store frozen, or no longer the same, while the sync is planned', () => {
  it.each(['both', 'to-store'])('direction %s: is refused, and neither side nor the record changes', async (direction) => {
    await changedOnBothSides();
    let before: object | undefined;
    mockAfterWalk = async () => {
      mockAfterWalk = undefined;
      await setStore({ enabled: false });
      before = { rows: storeRows(), folder: await folderNow() };
    };

    const refused = await sync({ direction });

    expect(before).toBeDefined();
    expect({ rows: storeRows(), folder: await folderNow() }).toEqual(before);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toContain('the store is frozen');
    await setStore({ enabled: true });
    expect((await sync()).body.summary.failed).toBe(0);
    await expectInStep();
  });

  it('direction to-disk: goes on, and the store does not change', async () => {
    await changedOnBothSides();
    let before: object | undefined;
    mockAfterWalk = async () => { mockAfterWalk = undefined; await setStore({ enabled: false }); before = storeRows(); };
    expect((await sync({ direction: 'to-disk' })).status).toBe(200);
    expect(storeRows()).toEqual(before);
  });

  it.each([
    ['being converted', 409, 'being written back to a folder', () => setStore({ conversionStatus: 'deconverting' })],
    ['deleted', 404, 'no longer exists', () => repos().docMountPoints.delete(store)],
  ])('is refused too when it is %s', async (_what, status, words, change) => {
    await writeDatabaseDocument(store, 'a.md', 'a');
    mockAfterWalk = async () => { mockAfterWalk = undefined; await change(); };
    const refused = await sync();
    expect(refused.status).toBe(status);
    expect(refused.body.error).toContain(words);
    expect(await folderNow()).toEqual({});
  });
});

/**
 * One change can be two actions: a new file and its description, or the two
 * names of a linked file. A run that stopped between them left the next one to
 * settle the second half by the clock, and the older half won.
 */
describe('a store switched off after the sync has begun', () => {
  /** Switch the store off once the run has made `n` changes; answers whether it came to that. */
  const switchOffAfter = (n: number) => {
    let made = 0;
    mockAfterChange = async () => { if (++made === n) await setStore({ enabled: false }); };
    return () => made >= n;
  };
  const ago = (relativePath: string, minutes: number) => {
    const at = new Date(Date.now() - minutes * 60_000);
    return fs.utimes(path.join(folder, relativePath), at, at);
  };
  const again = async () => {
    mockAfterChange = undefined;
    await setStore({ enabled: true });
    expect((await sync()).body.summary).toMatchObject({ failed: 0, conflicts: 0 });
  };

  it.each([1, 2])('finishes a new picture and its older description, off after change %i', async (n) => {
    await fs.mkdir(folder);
    await onDisk('k.bin', 'not much of a file');
    await onDisk('k.bin.description.md', 'The key to the boathouse\n');
    await ago('k.bin.description.md', 60);
    await ago('k.bin', 1);
    const reached = switchOffAfter(n);

    expect((await sync()).body.summary).toMatchObject({ created: 1, described: 1, failed: 0 });
    expect(reached()).toBe(true);

    await again();
    expect((await repos().docMountFileLinks.findByMountPointAndPath(store, 'k.bin'))?.description).toBe('The key to the boathouse');
    expect((await textOnDisk('k.bin.description.md'))?.trim()).toBe('The key to the boathouse');
  });

  it.each([1, 2, 3])('finishes the two names of a linked file, off after change %i', async (n) => {
    await writeDatabaseDocument(store, 'p.md', 'the old text');
    await linkFile({ sourceMountPointId: store, sourcePath: 'p.md', destMountPointId: store, destPath: 'q.md' } as never);
    await fs.mkdir(folder);
    await onDisk('p.md', 'the edited text');
    await onDisk('q.md', 'the old text');
    await ago('p.md', -10);
    await ago('q.md', -20);
    const reached = switchOffAfter(n);

    expect((await sync({ useManifest: false })).body.summary.failed).toBe(0);
    expect(reached()).toBe(true);

    await again();
    for (const name of ['p.md', 'q.md']) {
      expect([name, await textInStore(name), await textOnDisk(name)]).toEqual([name, 'the edited text', 'the edited text']);
    }
  });
});
