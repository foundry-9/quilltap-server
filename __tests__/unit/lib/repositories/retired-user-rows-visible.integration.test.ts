/**
 * @jest-environment node
 *
 * T-a (refactor-4-17-data-model-leftovers §4, Phase 7): a row whose `userId`
 * is not the single user's is missing from every list the scoped layer and
 * `findByUserId(SINGLE_USER_ID)` build, and from a scoped `findById`, while
 * the unscoped `getRepositories().characters.findById` — which API routes and
 * jobs use — still finds it. So such a row is reachable by id but absent from
 * lists, exports, backups and a replace-mode restore's delete pass.
 *
 * Asserted here as it should be: every door finds the row once the start-up
 * re-home (`rehome-retired-user-rows-v1`) has run. Before that migration
 * existed, the three list and scoped-lookup cases failed on this instance.
 */

// --- Mocks (hoisted). The block a real-instance suite copies; see
// __tests__/helpers/real-instance.ts.
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')),
}));
jest.unmock('@/lib/database/manager');
jest.unmock('@/lib/repositories/factory');
// The setup file's stand-in lacks functions the profile reads call; the real
// module answers for a provider the (empty) plugin registry does not know.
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
// The periodic checkpoint timers would keep the worker alive; the checks and
// one-off checkpoints are real.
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
import { requireMainDb } from '@/lib/database/repositories/main-db';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { rehomeRetiredUserRowsMigration } from '@/migrations/scripts/rehome-retired-user-rows-v1';
import { closeSQLite } from '@/migrations/lib/database-utils';

/** An owner id from before the single-user fold; any id that is not the single user's. */
const RETIRED_USER_ID = '1b2c3d4e-0000-4000-8000-00000000a11e';

let instance: RealInstance;
let characterId: string;

beforeAll(async () => {
  instance = await startRealInstance('qt-retired-user-rows');
  const character = await getRepositories().characters.create({
    userId: RETIRED_USER_ID,
    name: 'Marguerite Fenwick',
    description: 'A cartographer who signs every map in the margin.',
  } as never);
  characterId = character.id;
  // A create always stamps the single user's id (Phase 8); a row under a
  // retired id is what an old database holds, written to the column directly.
  requireMainDb('retired-user-rows test')
    .prepare('UPDATE "characters" SET "userId" = ? WHERE "id" = ?')
    .run(RETIRED_USER_ID, characterId);

  // The next start: the migration finds the row and re-homes it, on its own
  // connection, as it does before the server opens its databases.
  expect(await rehomeRetiredUserRowsMigration.shouldRun()).toBe(true);
  const result = await rehomeRetiredUserRowsMigration.run();
  closeSQLite();
  expect(result.success).toBe(true);
  expect(result.message).toContain('characters 1');
}, 60_000);

afterAll(async () => {
  await instance?.stop();
});

describe('a character saved under a retired user id', () => {
  it('is found by id through the unscoped repositories', async () => {
    const found = await getRepositories().characters.findById(characterId);
    expect(found?.name).toBe('Marguerite Fenwick');
  });

  it('is listed by findByUserId(SINGLE_USER_ID)', async () => {
    const listed = await getRepositories().characters.findByUserId(SINGLE_USER_ID);
    expect(listed.map((c) => c.id)).toContain(characterId);
  });

  it('is found by id through the scoped repositories', async () => {
    // The retired scoped container's findById is the base findById (Phase 8).
    const found = await getRepositories().characters.findById(characterId);
    expect(found?.id).toBe(characterId);
  });

  it('is listed by the scoped findAll', async () => {
    // The retired scoped container's findAll is findByUserId(SINGLE_USER_ID) (Phase 8).
    const listed = await getRepositories().characters.findByUserId(SINGLE_USER_ID);
    expect(listed.map((c) => c.id)).toContain(characterId);
  });
});
