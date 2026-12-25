/**
 * A `%` in a file name is part of the name. The router decodes each path
 * segment once; the store's file routes and the scenario paths take what it
 * gives them as it stands, so `100% wool.md` can be read and `50%20off.md` never
 * reaches `50 off.md`. A path that is not valid percent-encoding is the
 * router's 400. A real instance, the real route table and the real URL
 * builders.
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

import { startRealInstance, type RealInstance } from '../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { getServerSession } from '@/lib/auth/session';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { resolveScenarioSelection } from '@/lib/chat/scenario-selection';
import { buildMountBlobUrl, buildMountFileItemUrl } from '@/lib/files/mount-file-url';
import { readDatabaseDocument, writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { resolveScenarioLocation, type StoreScenarioLocation } from '@/lib/scenarios/location';
import { startupState } from '@/lib/startup/startup-state';
import { createRouter } from '@/server/http/router';
import { ROUTE_TABLE } from '@/server/http/route-table.generated';

const ORIGIN = 'http://localhost:3000';
const router = createRouter(ROUTE_TABLE);

let instance: RealInstance;
let storeId: string;

const call = (url: string, method = 'GET', body?: unknown) =>
  router.handle(new Request(`${ORIGIN}${url}`, {
    method,
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  }));
const text = async (relativePath: string) => (await readDatabaseDocument(storeId, relativePath)).content;
const paths = async () => (await getRepositories().docMountFileLinks.findByMountPointId(storeId)).map((l) => l.relativePath).sort();

beforeAll(async () => {
  instance = await startRealInstance('percent-names');
  const repos = getRepositories();
  if (!(await repos.users.findById(SINGLE_USER_ID))) {
    await repos.users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
  Object.assign(startupState, { areMigrationsComplete: () => true });
  jest.mocked(getServerSession).mockResolvedValue({ user: { id: SINGLE_USER_ID } } as never);
  storeId = (await repos.docMountPoints.create({
    name: 'Patterns', basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [],
    enabled: true, lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle',
    conversionError: null, fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never)).id;
}, 240_000);

afterAll(async () => { await instance?.stop(); });

describe('a store file with "%" in its name', () => {
  it('is read, overwritten, renamed and deleted at its own address', async () => {
    await writeDatabaseDocument(storeId, 'yarn/100% wool.md', 'Two skeins.');
    const url = buildMountFileItemUrl(storeId, 'yarn/100% wool.md');

    const read = await call(url);
    expect(read.status).toBe(200);
    expect((await read.json()).content).toBe('Two skeins.');

    expect((await call(url, 'PUT', { content: 'Three skeins.', force: true })).status).toBe(200);
    expect(await text('yarn/100% wool.md')).toBe('Three skeins.');

    expect((await call(url, 'PATCH', { rename: 'yarn/90% wool.md' })).status).toBe(200);
    expect(await paths()).toEqual(['yarn/90% wool.md']);

    expect((await call(buildMountFileItemUrl(storeId, 'yarn/90% wool.md'), 'DELETE')).status).toBe(200);
    expect(await paths()).toEqual([]);
  });

  it('is never mistaken for the file its escape would spell', async () => {
    await writeDatabaseDocument(storeId, '50 off.md', 'innocent');
    await writeDatabaseDocument(storeId, '50%20off.md', 'target');
    const url = buildMountFileItemUrl(storeId, '50%20off.md');

    expect((await (await call(url)).json()).content).toBe('target');
    expect((await call(url, 'PUT', { content: 'changed', force: true })).status).toBe(200);
    expect(await text('50%20off.md')).toBe('changed');
    expect((await call(url, 'DELETE')).status).toBe(200);
    expect(await paths()).toEqual(['50 off.md']);
    expect(await text('50 off.md')).toBe('innocent');
  });

  it('is served and captioned at its /blobs address', async () => {
    const data = Buffer.from([0, 1, 2, 3]);
    await storeMountFile({ mountPointId: storeId, relativePath: '100%.bin', data, enqueueEmbedding: false });
    const url = buildMountBlobUrl(storeId, '100%.bin');
    const served = await call(url);
    expect(served.status).toBe(200);
    expect(Buffer.from(await served.arrayBuffer())).toEqual(data);
    expect((await call(url, 'PATCH', { description: 'Four bytes' })).status).toBe(200);
    expect((await call(url, 'DELETE')).status).toBe(200);
  });

  it.each(['files', 'blobs'])('answers 400 to a /%s path that is not valid percent-encoding', async (surface) => {
    for (const method of ['GET', 'DELETE']) {
      expect((await call(`/api/v1/mount-points/${storeId}/${surface}/100%`, method)).status).toBe(400);
    }
    expect((await call(`/api/v1/mount-points/${storeId}/${surface}/100%`, 'PATCH', { description: 'd' })).status).toBe(400);
  });

  it('still refuses a path that leaves the store', async () => {
    expect((await call(`/api/v1/mount-points/${storeId}/files/a%2F..%2F..%2Fb.md`)).status).toBe(400);
  });
});

describe('a scenario with "%" in its name', () => {
  let location: StoreScenarioLocation;
  const url = (name: string, query = '') => `/api/v1/scenarios/${encodeURIComponent(name)}${query}`;
  const listed = async () => (await location.list()).scenarios.map((s) => s.path);

  beforeAll(async () => {
    location = (await resolveScenarioLocation('general', null, getRepositories(), { ensure: true })) as StoreScenarioLocation;
  });

  it('is created, read, picked for a chat, edited, renamed and deleted', async () => {
    await location.create({ filename: '100% Proof', name: '100% Proof', body: 'Rain.' });
    expect(await listed()).toContain('Scenarios/100% Proof.md');

    expect((await call(url('100% Proof.md'))).status).toBe(200);
    const picked = await resolveScenarioSelection(
      { generalScenarioPath: 'Scenarios/100% Proof.md' } as never,
      { repos: getRepositories(), userId: SINGLE_USER_ID, projectId: null, characterId: null } as never,
    );
    expect(JSON.stringify(picked)).toContain('Rain.');

    expect((await call(url('100% Proof.md'), 'PUT', { name: '100% Proof', body: 'Hail.' })).status).toBe(200);
    expect((await call(url('100% Proof.md', '?action=rename'), 'POST', { newFilename: '80% Proof' })).status).toBe(200);
    expect(await listed()).toContain('Scenarios/80% Proof.md');
    expect((await call(url('80% Proof.md'), 'DELETE')).status).toBe(200);
    expect(await listed()).not.toContain('Scenarios/80% Proof.md');
  });

  it('is deleted, and not the scenario its escape would spell', async () => {
    await location.create({ filename: 'A B', name: 'A B', body: 'The innocent one.' });
    await location.create({ filename: 'A%20B', name: 'A%20B', body: 'The odd one.' });
    expect((await call(url('A%20B.md'), 'DELETE')).status).toBe(200);
    expect(await listed()).toContain('Scenarios/A B.md');
    expect(await listed()).not.toContain('Scenarios/A%20B.md');
  });
});
