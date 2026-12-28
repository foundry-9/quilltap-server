/**
 * A store's settings, and its folder watcher, while the store is converted.
 *
 * Convert stops the watcher once, at its start. A settings change made while it
 * ran started a new one on the store as it still was, and nothing stopped that
 * one: it watched the old folder of what was now a database-backed store, and
 * the next edit of a leftover file there took the document out of the database.
 * A real instance and real folders; the watcher's core is a stand-in that says
 * which watchers are open and hands them an event.
 */

// --- Mocks (hoisted). The block a real-instance suite copies; see
// __tests__/helpers/real-instance.ts.
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')),
}));
jest.unmock('@/lib/database/manager');
jest.unmock('@/lib/repositories/factory');
jest.unmock('@/lib/plugins/provider-validation');
jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});
jest.mock('@/lib/database/backends/sqlite/protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/protection'),
  startPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/llm-logs-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/llm-logs-protection'),
  startLLMLogsPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/mount-index-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/mount-index-protection'),
  startMountIndexPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/instance-lock', () => ({
  acquireInstanceLock: jest.fn(),
  releaseActiveInstanceLock: jest.fn(),
  releaseInstanceLock: jest.fn(),
  startLockHeartbeat: jest.fn(),
  stopLockHeartbeat: jest.fn(),
  registerInstanceLockShutdownHandler: jest.fn(),
  InstanceLockError: class InstanceLockError extends Error {},
}));

/** Every folder watcher made, and whether it is still open. */
const mockWatchers: Array<{ root: string; open: boolean; on: { file: (rel: string, stat: unknown) => Promise<void> } }> = [];
jest.mock('@/lib/files/recursive-watcher', () => ({
  createRecursiveWatcher: jest.fn((spec: { root: string; on: { file: (rel: string, stat: unknown) => Promise<void> } }) => {
    const made = { root: spec.root, open: true, on: spec.on };
    mockWatchers.push(made);
    return { mode: 'native', close: () => { made.open = false; } };
  }),
}));

import fsp from 'fs/promises';
import os from 'os';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { convertStoreToDatabase, deconvertStoreToFilesystem, updateStore } from '@/lib/mount-index/store-admin';
import { scanMountPoint } from '@/lib/mount-index/scanner';
import { startMountWatchers, stopMountWatchers } from '@/lib/mount-index/watcher';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';

let instance: RealInstance;
let root: string;
let shelfDir: string;
let shelf: string;
let counter = 0;

const shelfRow = async () => (await getRepositories().docMountPoints.findById(shelf)) as DocMountPoint;
const openWatchers = () => mockWatchers.filter((watcher) => watcher.open);
/** Let everything that is not waiting on the test run: file calls and the promises behind them. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

/** Hold the first call of a file function until `release`; `reached` says it was called. */
function holdFirst(method: 'readFile' | 'access') {
  let release!: () => void;
  let arrive!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const reached = new Promise<void>((resolve) => { arrive = resolve; });
  const real = (fsp[method] as (...args: unknown[]) => Promise<unknown>).bind(fsp);
  let held = false;
  const spy = jest.spyOn(fsp, method as 'readFile').mockImplementation((async (...args: unknown[]) => {
    if (!held && String(args[0]).startsWith(shelfDir)) {
      held = true;
      arrive();
      await gate;
    }
    return real(...args);
  }) as never);
  return { reached, release, restore: () => spy.mockRestore() };
}

/** Another program saves the file left behind in the old folder; every open watcher hears of it. */
async function editLeftover(text: string) {
  await fsp.writeFile(path.join(shelfDir, 'plan.md'), text);
  const stat = await fsp.lstat(path.join(shelfDir, 'plan.md'));
  for (const watcher of openWatchers()) await watcher.on.file('plan.md', stat);
}

const storedText = async () =>
  (await getRepositories().docMountDocuments.findByMountPointAndPath(shelf, 'plan.md'))?.content;

beforeAll(async () => {
  instance = await startRealInstance('convert-and-settings');
}, 240_000);

afterAll(async () => {
  await instance?.stop();
});

beforeEach(async () => {
  counter += 1;
  root = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'convert-and-settings-')));
  shelfDir = path.join(root, 'shelf');
  await fsp.mkdir(shelfDir);
  await fsp.writeFile(path.join(shelfDir, 'plan.md'), 'The first plan for the lighthouse.');
  shelf = (await getRepositories().docMountPoints.create({
    name: `Shelf ${counter}`, basePath: shelfDir, mountType: 'filesystem', storeType: 'documents',
    includePatterns: ['*.md'], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  })).id;
  await scanMountPoint(await shelfRow());
  mockWatchers.length = 0;
  await startMountWatchers();
  expect(openWatchers().map((watcher) => watcher.root)).toEqual([shelfDir]);
});

afterEach(async () => {
  jest.restoreAllMocks();
  await settle();
  stopMountWatchers();
  await getRepositories().docMountPoints.update(shelf, { enabled: false });
  await fsp.rm(root, { recursive: true, force: true });
});

describe('a settings change while the store is being converted', () => {
  it.each<[string, Parameters<typeof updateStore>[1]]>([
    ['patterns', { excludePatterns: ['drafts'] }],
    ['the folder', { basePath: '/srv/elsewhere' }],
    ['the enabled switch', { enabled: false }],
    ['the kind of folder', { mountType: 'obsidian' }],
  ])('is refused when it names %s, and changes nothing', async (_what, patch) => {
    const read = holdFirst('readFile');
    const converting = convertStoreToDatabase(shelf);
    await read.reached;

    const outcome = await updateStore(shelf, patch).then(() => 'saved', (err: unknown) => err);
    read.release();
    await converting;

    expect(outcome).toMatchObject({ name: 'StoreAdminError', code: 'CONFLICT' });
    expect(await shelfRow()).toMatchObject({
      mountType: 'database', basePath: '', enabled: true, excludePatterns: [], conversionStatus: 'idle',
    });
  });

  it('leaves no watcher on the old folder, so an edit there leaves the document in the database', async () => {
    const read = holdFirst('readFile');
    const converting = convertStoreToDatabase(shelf);
    await read.reached;
    await updateStore(shelf, { excludePatterns: ['drafts'] }).catch(() => undefined);
    await settle();
    read.release();
    await converting;
    await settle();

    const left = openWatchers();
    await editLeftover('Somebody else wrote this in the old folder.');
    expect(await storedText()).toBe('The first plan for the lighthouse.');
    expect(left).toEqual([]);
  });

  it('leaves no watcher when one was still starting as Convert was pressed', async () => {
    const access = holdFirst('access');
    await updateStore(shelf, { excludePatterns: ['drafts'] });
    await access.reached;

    const converting = convertStoreToDatabase(shelf);
    await settle();
    access.release();
    await converting;
    await settle();

    const left = openWatchers();
    await editLeftover('Somebody else wrote this in the old folder.');
    expect(await storedText()).toBe('The first plan for the lighthouse.');
    expect(left).toEqual([]);
  });

  it('accepts a new name, which stays, and the conversion ends as it would have', async () => {
    const read = holdFirst('readFile');
    const converting = convertStoreToDatabase(shelf);
    await read.reached;
    await updateStore(shelf, { name: `Renamed ${counter}` });
    read.release();
    await converting;
    await settle();

    expect(await shelfRow()).toMatchObject({ name: `Renamed ${counter}`, mountType: 'database', conversionStatus: 'idle' });
    expect(openWatchers()).toEqual([]);
  });
});

describe('the watcher outside a conversion', () => {
  it('goes on as it is through a rename, and is replaced when the patterns change', async () => {
    const [first] = mockWatchers;
    await updateStore(shelf, { name: `Renamed ${counter}` });
    await settle();
    expect(openWatchers()).toEqual([first]);

    await updateStore(shelf, { excludePatterns: ['drafts'] });
    await settle();
    expect(first.open).toBe(false);
    expect(openWatchers()).toHaveLength(1);
  });

  it('changes nothing when another store takes the name before the write', async () => {
    const points = getRepositories().docMountPoints;
    const name = `Taken ${counter}`;
    // The other store arrives between the look for a holder and the write.
    jest.spyOn(points, 'findNameHolder').mockImplementationOnce(async () => {
      await points.create({ ...(await shelfRow()), name, basePath: '', mountType: 'database' });
      return null;
    });
    await expect(updateStore(shelf, { name, basePath: '/srv/elsewhere' })).rejects.toMatchObject({ code: 'CONFLICT' });
    await settle();

    expect(await shelfRow()).toMatchObject({ name: `Shelf ${counter}`, basePath: shelfDir });
    expect(openWatchers().map((watcher) => watcher.root)).toEqual([shelfDir]);
  });

  it('follows the new folder even when the store cannot be read after the write', async () => {
    const points = getRepositories().docMountPoints;
    const elsewhere = path.join(root, 'elsewhere');
    await fsp.mkdir(elsewhere);
    const write = points.updateSettingsUnlessConverting.bind(points);
    jest.spyOn(points, 'updateSettingsUnlessConverting').mockImplementationOnce(async (...args) => {
      const written = await write(...args);
      jest.spyOn(points, 'findById').mockResolvedValueOnce(null); // what a failed read answers
      return written;
    });
    await updateStore(shelf, { basePath: elsewhere }).catch(() => undefined);
    await settle();
    expect((await shelfRow()).basePath).toBe(elsewhere);
    expect(openWatchers().map((watcher) => watcher.root)).toEqual([elsewhere]);
  });

  it('watches the folder again when a conversion failed', async () => {
    await fsp.rename(shelfDir, `${shelfDir}-away`);
    await expect(convertStoreToDatabase(shelf)).rejects.toThrow();
    await settle();
    expect(openWatchers()).toEqual([]);
    await fsp.rename(`${shelfDir}-away`, shelfDir);

    await updateStore(shelf, { enabled: true });
    await settle();
    expect(openWatchers().map((watcher) => watcher.root)).toEqual([shelfDir]);
  });

  it('watches the new folder after a deconversion', async () => {
    await convertStoreToDatabase(shelf);
    const target = path.join(root, 'out');
    await deconvertStoreToFilesystem(shelf, target);
    await settle();
    expect(openWatchers().map((watcher) => watcher.root)).toEqual([target]);
  });
});
