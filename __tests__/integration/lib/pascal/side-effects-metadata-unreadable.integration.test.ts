/**
 * A custom tool's effects never write over a fact sheet that could not be read
 * (refactor 5.1, S2.P22). The sheet is written whole, and one with a typing
 * error in it hydrates as `{}`, so the write that set one key erased the rest.
 * The run service, the core, the applier, the repositories and the vault are
 * real, on a throwaway instance.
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
import { deleteDatabaseDocument, readDatabaseDocumentIfExists, writeDatabaseDocument } from '@/lib/mount-index/database-store';
import type { DiscoveredCustomTool } from '@/lib/pascal/custom-tools';
import { QtapCustomToolSchema } from '@/lib/pascal/custom-tool.types';
import { runCustomTool } from '@/lib/pascal/run-service';

const SHEET_PATH = 'metadata.json';
const TYPO = '{\n  "faction": "Guild",\n  "clearance": 3,\n}';
const GOOD = JSON.stringify({ faction: 'Guild', clearance: 3 }, null, 2);

const SET_TIRED = { target: 'metadata.tired', value: true };
const ARM_LANTERN = { target: 'progress.lantern.endTime', value: "'2030-06-01T12:00:00.000Z'" };
const COUNT_CLIMB = { target: 'state.climbs', value: 1 };

let instance: RealInstance;
let characterId: string;
let vaultId: string;
let chatId: string;
const repos = () => getRepositories();
const sheetText = () => readDatabaseDocumentIfExists(vaultId, SHEET_PATH);

/** One run, from the sheet as an entrance reads it. */
async function run(...effects: object[]): Promise<string[]> {
  const character = await repos().characters.findById(characterId);
  const outcome = await runCustomTool({
    userId: 'user-1',
    chatId,
    entry: {
      definition: QtapCustomToolSchema.parse({
        name: 'climb', description: 'Climb the wall.', roll: { min: 0.2, max: 0.2 },
        outcomes: [{ when: true, message: 'Up you go.', state: 'success' }], effects,
      }),
      tier: 'project', mountPointId: 'store-1', mountName: 'Store', definitionPath: 'Tools/climb.tool.json',
    } as DiscoveredCustomTool,
    parameters: null,
    private: undefined,
    characterId,
    characterName: 'Ottoline',
    metadata: character!.metadata ?? {},
    whisperTargetIds: null,
    invokedBy: 'llm',
    mayHold: false,
    callerParticipantId: null,
  });
  if (outcome.ok !== true) throw new Error('the run was not dealt');
  return outcome.appliedEffects.map((effect) => effect.target);
}

beforeAll(async () => {
  instance = await startRealInstance('sheet-unreadable');
  characterId = (await repos().characters.create({ name: 'Ottoline' } as never)).id;
  vaultId = (await repos().characters.findByIdRaw(characterId))!.characterDocumentMountPointId!;
}, 240_000);
afterAll(async () => { await instance?.stop(); });

beforeEach(async () => {
  chatId = (await repos().chats.create({ title: 'The wall', participants: [] } as never)).id;
  await writeDatabaseDocument(vaultId, SHEET_PATH, GOOD);
});
afterEach(() => {
  jest.restoreAllMocks();
  delete process.env.QUILLTAP_JOB_CHILD;
});

it.each([
  ['a trailing comma', TYPO],
  ['a list', '["Guild", 3]'],
  ['nothing at all in the file', ''],
])('leaves a sheet with %s alone, and reports the effect as not applied', async (_what, text) => {
  await writeDatabaseDocument(vaultId, SHEET_PATH, text);
  const applied = await run(SET_TIRED);
  expect(await sheetText()).toBe(text);
  expect(applied).toEqual([]);
});

it('does the same for a progression', async () => {
  await writeDatabaseDocument(vaultId, SHEET_PATH, TYPO);
  const applied = await run(ARM_LANTERN);
  expect(await sheetText()).toBe(TYPO);
  expect(applied).toEqual([]);
});

it('still lands the run\'s state effect', async () => {
  await writeDatabaseDocument(vaultId, SHEET_PATH, TYPO);
  const applied = await run(SET_TIRED, COUNT_CLIMB, ARM_LANTERN);
  expect(await sheetText()).toBe(TYPO);
  expect(applied).toEqual(['state.climbs']);
  expect((await repos().chats.findById(chatId))!.state).toEqual({ climbs: 1 });
});

it('drops the effect when the sheet cannot be read before the write', async () => {
  const documents = repos().docMountDocuments;
  const real = documents.findByMountPointAndPath.bind(documents);
  // What the repository does with a failed query: its fallback, or a throw in the strict scope.
  const spy = jest.spyOn(documents, 'findByMountPointAndPath').mockImplementation(async (mount, path) => {
    if (path !== SHEET_PATH) return real(mount, path);
    if (strictRepositoryFailuresActive()) throw new Error('disk I/O error');
    return null;
  });
  const applied = await run(SET_TIRED, COUNT_CLIMB);
  spy.mockRestore();
  expect(applied).toEqual(['state.climbs']);
  expect(await sheetText()).toBe(GOOD);
});

it.each([['the server', undefined], ['the job child', '1']])(
  'keeps the other keys when the reading the run began with had failed, in %s',
  async (_where, child) => {
    if (child) process.env.QUILLTAP_JOB_CHILD = child;
    const documents = repos().docMountDocuments;
    const real = documents.findManyByMountPointsAndPath.bind(documents);
    jest.spyOn(documents, 'findManyByMountPointsAndPath').mockImplementation(async (mounts, path) => {
      if (path !== SHEET_PATH) return real(mounts, path);
      if (strictRepositoryFailuresActive()) throw new Error('disk I/O error');
      return [];
    });
    const applied = await run(SET_TIRED);
    jest.restoreAllMocks();
    // Whether the effect lands or is dropped, nothing else on the sheet is lost.
    expect(JSON.parse((await sheetText())!)).toMatchObject({ faction: 'Guild', clearance: 3 });
    expect(applied.length === 1).toBe('tired' in JSON.parse((await sheetText())!));
  },
);

it('writes to a sheet that is there, one that is empty, and one that is not there', async () => {
  expect(await run(SET_TIRED)).toEqual(['metadata.tired']);
  expect(JSON.parse((await sheetText())!)).toEqual({ faction: 'Guild', clearance: 3, tired: true });

  await writeDatabaseDocument(vaultId, SHEET_PATH, '{}');
  expect(await run(SET_TIRED)).toEqual(['metadata.tired']);

  await deleteDatabaseDocument(vaultId, SHEET_PATH);
  expect(await run(SET_TIRED)).toEqual(['metadata.tired']);
  expect(JSON.parse((await sheetText())!)).toEqual({ tired: true });
});
