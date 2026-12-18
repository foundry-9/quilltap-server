/**
 * A fresh instance settles every migration on its first boot, whether it is
 * created at the current schema (the bootstrap, `migrations/bootstrap`) or
 * built by running every migration.
 *
 * Migrations run before the repositories create their tables, so on a new
 * instance a secondary database (the mount index, the LLM logs) can exist
 * while a table in it does not. A migration that compiles a statement
 * against such a table fails ("no such table"); a resumable one is deferred
 * to the next boot, which `runMigrations` still reports as a success. A
 * migration that waits on a startup task when it has nothing to wait for
 * also leaves the ledger short until a second boot. Either way the first
 * boot ends with work outstanding; this suite fails on both. The bootstrap
 * settles the migrations unrun, and must leave none out either.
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
import { loadMigrationState } from '@/migrations/state';
import { migrations } from '@/migrations/scripts';

describe.each([
  { built: 'created at the current schema', replayChain: false },
  { built: 'built by the migration chain', replayChain: true },
])('a fresh instance $built', ({ replayChain }) => {
  let instance: RealInstance;

  beforeAll(async () => {
    // Throws, naming the migration, if any one failed (deferred or not).
    instance = await startRealInstance('fresh-boot-settles', { replayChain });
  }, 240_000);

  afterAll(async () => {
    await instance?.stop();
  });

  it('records every migration in the ledger after one boot', async () => {
    const state = await loadMigrationState();
    const settled = new Set(state.completedMigrations.map((record) => record.id));
    const outstanding = migrations.map((migration) => migration.id).filter((id) => !settled.has(id));
    expect(outstanding).toEqual([]);
  });
});
