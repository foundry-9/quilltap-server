/**
 * Which stores may be written out to a folder, on a real instance: the store
 * routes' `mayDeconvert` and the refusal are one rule, whoever the store
 * belongs to, and the owner still opens afterwards (L175).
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
jest.unmock('@/lib/auth/session');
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

jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: () => true, waitForReady: async () => true, areMigrationsComplete: () => true,
    isPepperResolved: () => true, getPepperState: () => 'resolved', getPhase: () => 'complete',
    getStructuralProblems: () => [], getStartupStop: () => null,
  },
}));
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));

import fsp from 'fs/promises';
import os from 'os';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { getGeneralMountPointIdOrThrow } from '@/lib/instance-settings';
import { deconvertStoreToFilesystem } from '@/lib/mount-index/store-admin';
import { stopMountWatchers } from '@/lib/mount-index/watcher';
import { GET as listStores } from '@/server/routes/v1/mount-points/route';
import { GET as getStore } from '@/server/routes/v1/mount-points/[id]/route';

let instance: RealInstance;
let root: string;
const repos = () => getRepositories();
/** Every kind of store there is, by what it is, and whether it may leave the database. */
const stores: Record<string, { id: string; may: boolean }> = {};
let ada: string;

const url = 'http://localhost/api/v1/mount-points';
const listed = async (): Promise<Array<{ id: string; mayDeconvert?: boolean }>> =>
  (await (await (listStores as any)(new Request(url))).json()).mountPoints;
const oneStore = async (id: string): Promise<{ mayDeconvert?: boolean }> =>
  (await (await (getStore as any)(new Request(`${url}/${id}`), { params: Promise.resolve({ id }) })).json()).mountPoint;

beforeAll(async () => {
  instance = await startRealInstance('deconvert-owned-stores');
  root = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'deconvert-owned-stores-')));

  const character = await repos().characters.create({ name: 'Ada' } as any);
  ada = character.id;
  const sleeper = await repos().characters.create({ name: 'Bertram' } as any);
  await repos().characters.update(sleeper.id, { archivedAt: new Date().toISOString() } as any);
  const project = await repos().projects.create({ name: 'The Lighthouse' } as any);
  const group = await repos().groups.create({ name: 'The Keepers' } as any);
  const shelf = await repos().docMountPoints.create({
    name: 'Shelf', basePath: '', mountType: 'database', storeType: 'documents',
    includePatterns: [], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  });
  stores.vault = { id: character.characterDocumentMountPointId!, may: false };
  stores.archivedVault = { id: sleeper.characterDocumentMountPointId!, may: false };
  stores.project = { id: project.officialMountPointId!, may: false };
  stores.group = { id: group.officialMountPointId!, may: false };
  stores.general = { id: (await getGeneralMountPointIdOrThrow())!, may: true };
  stores.shelf = { id: shelf.id, may: true };
}, 240_000);

afterEach(() => jest.restoreAllMocks());

afterAll(async () => {
  stopMountWatchers();
  await instance?.stop();
  await fsp.rm(root, { recursive: true, force: true });
});

it('says of every store what the refusal will say, in the list and on its own', async () => {
  const list = new Map((await listed()).map((store) => [store.id, store.mayDeconvert]));
  for (const [what, { id, may }] of Object.entries(stores)) {
    expect([what, list.get(id), (await oneStore(id)).mayDeconvert]).toEqual([what, may, may]);
  }
});

it('lists the stores without the answer when the owners cannot be read', async () => {
  jest.spyOn(repos().projects, 'findStorePointersOrThrow').mockRejectedValue(new Error('disk I/O error'));

  const list = await listed();

  expect(list.map((store) => store.id)).toEqual(expect.arrayContaining(Object.values(stores).map(({ id }) => id)));
  expect(list.every((store) => !('mayDeconvert' in store))).toBe(true);
});

it('refuses each owned store and writes out the others, and the character still opens', async () => {
  for (const [what, { id, may }] of Object.entries(stores)) {
    const target = path.join(root, what);
    const outcome = await deconvertStoreToFilesystem(id, target).then(() => 'written', (err) => err.code);
    expect([what, outcome]).toEqual([what, may ? 'written' : 'CONFLICT']);
    expect(await fsp.access(target).then(() => true, () => false)).toBe(may);
  }

  expect((await repos().characters.findById(ada))?.name).toBe('Ada');
  // Quilltap General's empty folders went with it.
  expect((await fsp.readdir(path.join(root, 'general'))).length).toBeGreaterThan(0);
  // A folder already: there is nothing more to offer.
  expect((await oneStore(stores.shelf.id)).mayDeconvert).toBe(false);
});
