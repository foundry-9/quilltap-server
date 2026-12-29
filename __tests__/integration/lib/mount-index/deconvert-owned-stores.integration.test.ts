/**
 * Which stores may be written out to a folder, on a real instance: the store
 * routes' `mayDeconvert` and the refusal are one rule, whoever the store
 * belongs to, and the owner still opens afterwards (L175). Quilltap General is
 * every chat's, and its readers too read only the database (L383).
 */

jest.unmock('@/lib/auth/session');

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

import '../../../helpers/real-instance-mocks';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { getGeneralMountPointIdOrThrow } from '@/lib/instance-settings';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { readGeneralState, writeGeneralState } from '@/lib/mount-index/general-state';
import { convertStoreToDatabase, deconvertStoreToFilesystem } from '@/lib/mount-index/store-admin';
import { stopMountWatchers } from '@/lib/mount-index/watcher';
import { GET as listStores } from '@/server/routes/v1/mount-points/route';
import { GET as getStore } from '@/server/routes/v1/mount-points/[id]/route';
import { GET as listScenarios, POST as createScenario } from '@/server/routes/v1/scenarios/route';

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

const scenariosUrl = 'http://localhost/api/v1/scenarios';
const generalScenarios = async (): Promise<string[]> =>
  (await (await (listScenarios as any)(new Request(scenariosUrl))).json()).scenarios.map((s: { name: string }) => s.name);
const setGeneral = (id: string | null) => {
  const db = getRawDatabase()!;
  db.prepare("DELETE FROM instance_settings WHERE key = 'generalMountPointId'").run();
  if (id) db.prepare("INSERT INTO instance_settings (key, value) VALUES ('generalMountPointId', ?)").run(id);
};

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
  stores.general = { id: (await getGeneralMountPointIdOrThrow())!, may: false };
  stores.shelf = { id: shelf.id, may: true };

  await writeGeneralState({ season: 'winter' });
  const made = await (createScenario as any)(new Request(scenariosUrl, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ filename: 'Harbor', name: 'Harbor at Dusk', body: 'The lamps are lit.' }),
  }));
  expect(made.status).toBeLessThan(300);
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

it('refuses each owned store and writes out the others, and what they hold is still read', async () => {
  for (const [what, { id, may }] of Object.entries(stores)) {
    const target = path.join(root, what);
    const outcome = await deconvertStoreToFilesystem(id, target).then(() => 'written', (err) => err.code);
    expect([what, outcome]).toEqual([what, may ? 'written' : 'CONFLICT']);
    expect(await fsp.access(target).then(() => true, () => false)).toBe(may);
  }

  expect((await repos().characters.findById(ada))?.name).toBe('Ada');
  expect(await readGeneralState()).toEqual({ season: 'winter' });
  expect(await generalScenarios()).toEqual(['Harbor at Dusk']);
  // A folder already: there is nothing more to offer.
  expect((await oneStore(stores.shelf.id)).mayDeconvert).toBe(false);
});

it('takes Quilltap General back from a folder an earlier version moved it to, with its state and scenarios', async () => {
  const { id } = stores.general;
  // As that version left it: written out, and still the store the pointer names.
  setGeneral(null);
  await deconvertStoreToFilesystem(id, path.join(root, 'general-moved-out'));
  setGeneral(id);
  expect((await oneStore(id)).mayDeconvert).toBe(false);
  expect(await readGeneralState()).toEqual({});
  expect(await generalScenarios()).toEqual([]);

  expect((await convertStoreToDatabase(id)).mountPoint?.mountType).toBe('database');

  expect(await readGeneralState()).toEqual({ season: 'winter' });
  expect(await generalScenarios()).toEqual(['Harbor at Dusk']);
});
