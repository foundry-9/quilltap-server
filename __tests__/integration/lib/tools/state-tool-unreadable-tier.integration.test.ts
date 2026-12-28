/**
 * The `state` tool never writes over a tier it could not read, and never says
 * that nothing is there (refactor 5.1, S2.P22). State is written whole, and a
 * `state.json` with a typing error in it reads as `{}`, so a `set` of one key
 * erased the rest. The handler, the repositories and the stores are real, on a
 * throwaway instance.
 */

// --- Mocks (hoisted). The block a real-instance suite copies; see
// __tests__/helpers/real-instance.ts.
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')),
}));
jest.unmock('@/lib/database/manager');
jest.unmock('@/lib/repositories/factory');
jest.unmock('@/lib/embedding/vector-store');
jest.unmock('@/lib/file-storage/character-vault-bridge');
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

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { strictRepositoryFailuresActive } from '@/lib/database/repositories/strict-failures';
import { getGeneralMountPointId } from '@/lib/instance-settings';
import { deleteDatabaseDocument, readDatabaseDocumentIfExists, writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { executeStateTool } from '@/lib/tools/handlers/state-handler';

const PATH = 'state.json';
const TYPO = '{\n  "era": "gilded",\n  "toll": 3,\n}';
const LIST = '["gilded", 3]';
const GOOD = JSON.stringify({ era: 'gilded', toll: 3 }, null, 2);
const TIERS = ['general', 'project', 'group'] as const;
type Tier = (typeof TIERS)[number];

let instance: RealInstance;
let characterId: string;
let chatId: string;
let projectId: string;
let otherGroupStore: string;
let otherGroupId: string;
const stores = {} as Record<Tier, string>;
const repos = () => getRepositories();
const text = (tier: Tier) => readDatabaseDocumentIfExists(stores[tier], PATH);
const use = (input: object) => executeStateTool(input, { userId: 'user-1', chatId, projectId, characterId });

beforeAll(async () => {
  instance = await startRealInstance('state-unreadable');
  characterId = (await repos().characters.create({ name: 'Ottoline' } as never)).id;
  const project = await repos().projects.create({ name: 'The Harbour' } as never);
  projectId = project.id;
  const group = await repos().groups.create({ name: 'Lamplighters' } as never);
  const other = await repos().groups.create({ name: 'Tollkeepers' } as never);
  otherGroupId = other.id;
  await repos().groupCharacterMembers.addMember(group.id, characterId);
  stores.project = (await repos().projects.findByIdRaw(project.id))!.officialMountPointId!;
  stores.group = (await repos().groups.findByIdRaw(group.id))!.officialMountPointId!;
  otherGroupStore = (await repos().groups.findByIdRaw(other.id))!.officialMountPointId!;
  stores.general = (await getGeneralMountPointId())!;
  chatId = (await repos().chats.create({ title: 'The toll', participants: [], projectId } as never)).id;
}, 240_000);
afterAll(async () => { await instance?.stop(); });

beforeEach(async () => {
  for (const tier of TIERS) await writeDatabaseDocument(stores[tier], PATH, GOOD);
});
afterEach(() => { jest.restoreAllMocks(); });

describe.each(TIERS)('the %s tier', (tier) => {
  it.each([['a trailing comma', TYPO], ['a list', LIST]])('refuses every use of a state.json with %s', async (_what, broken) => {
    await writeDatabaseDocument(stores[tier], PATH, broken);
    for (const input of [
      { operation: 'set', path: 'weather', value: 'rain' },
      { operation: 'delete', path: 'era' },
      { operation: 'delete', path: '[0]' },
      { operation: 'fetch', path: 'era' },
    ]) {
      const out = await use({ ...input, context: tier });
      expect(await text(tier)).toBe(broken);
      expect(out).toMatchObject({ success: false, context: tier });
      expect(out.error).toContain(`${tier} state`);
      expect(out.error).toMatch(/state\.json.*must be mended/);
    }
  });

  it('leaves the other tiers in use', async () => {
    await writeDatabaseDocument(stores[tier], PATH, TYPO);
    for (const context of [...TIERS.filter((t) => t !== tier), 'chat']) {
      expect(await use({ operation: 'set', path: 'weather', value: 'rain', context })).toMatchObject({ success: true });
    }
    expect(await text(tier)).toBe(TYPO);
  });

  it('keeps the other keys when the reading failed, and does not say that nothing is there', async () => {
    const documents = repos().docMountDocuments;
    const one = documents.findByMountPointAndPath.bind(documents);
    const many = documents.findManyByMountPointsAndPath.bind(documents);
    // The first query for this tier's file fails. What the repository does then: its
    // fallback, or a throw in the strict scope.
    let failed = false;
    const fails = (mounts: string[], path: string) => {
      if (path !== PATH || failed || !mounts.includes(stores[tier])) return false;
      failed = true;
      if (strictRepositoryFailuresActive()) throw new Error('disk I/O error');
      return true;
    };
    jest.spyOn(documents, 'findByMountPointAndPath').mockImplementation(async (mount, path) => (fails([mount], path) ? null : one(mount, path)));
    jest.spyOn(documents, 'findManyByMountPointsAndPath').mockImplementation(async (mounts, path) => (fails(mounts, path) ? [] : many(mounts, path)));
    const out = await use({ operation: 'set', path: 'weather', value: 'rain', context: tier });
    jest.restoreAllMocks();
    expect(failed).toBe(true);
    expect(await text(tier)).toBe(GOOD);
    expect(out.success).toBe(false);
    expect(out.error).toContain('could not be read');
    expect(out.error).not.toContain('mended');
  });

  it('takes a set when there is no file, and when the file is empty of keys', async () => {
    await deleteDatabaseDocument(stores[tier], PATH);
    expect(await use({ operation: 'set', path: 'weather', value: 'rain', context: tier })).toMatchObject({ success: true });
    expect(JSON.parse((await text(tier))!)).toEqual({ weather: 'rain' });

    await writeDatabaseDocument(stores[tier], PATH, '{}');
    expect(await use({ operation: 'set', path: 'weather', value: 'fog', context: tier })).toMatchObject({ success: true });
    expect(await use({ operation: 'fetch', path: 'weather', context: tier })).toMatchObject({ success: true, value: 'fog' });
  });
});

describe('two groups, one of which cannot be read', () => {
  const settings = 'properties.json';
  let kept: string;
  beforeEach(async () => {
    await repos().groupCharacterMembers.addMember(otherGroupId, characterId);
    kept = (await readDatabaseDocumentIfExists(otherGroupStore, settings))!;
    await writeDatabaseDocument(otherGroupStore, settings, '{ broken');
  });
  afterEach(async () => {
    await writeDatabaseDocument(otherGroupStore, settings, kept);
    await repos().groupCharacterMembers.removeMember(otherGroupId, characterId);
  });

  it('does not take the other for the only one', async () => {
    const out = await use({ operation: 'set', path: 'weather', value: 'rain', context: 'group' });
    expect(await text('group')).toBe(GOOD);
    expect(out.success).toBe(false);
    expect(out.error).toContain('Lamplighters');
  });

  it('writes to the one that is named', async () => {
    const out = await use({ operation: 'set', path: 'weather', value: 'rain', context: 'group', group: 'Lamplighters' });
    expect(out.success).toBe(true);
    expect(JSON.parse((await text('group'))!)).toEqual({ era: 'gilded', toll: 3, weather: 'rain' });
  });
});

it('a project whose store is broken does not stop the chat\'s own state', async () => {
  const kept = (await readDatabaseDocumentIfExists(stores.project, 'properties.json'))!;
  await writeDatabaseDocument(stores.project, 'properties.json', '{ broken');
  try {
    expect(await use({ operation: 'set', path: 'round', value: 2 })).toMatchObject({ success: true, context: 'chat' });
    const out = await use({ operation: 'fetch', path: 'era', context: 'project' });
    expect(out.success).toBe(false);
    expect(out.error).toContain('project state could not be read');
  } finally {
    await writeDatabaseDocument(stores.project, 'properties.json', kept);
  }
});
