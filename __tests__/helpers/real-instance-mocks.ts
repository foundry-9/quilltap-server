/**
 * The mocks a suite on a real instance needs. Import it before anything else:
 *
 *     import '../../helpers/real-instance-mocks'
 *     import { startRealInstance } from '../../helpers/real-instance'
 *
 * A mock set here holds for the whole test file, as one set in `jest.setup.ts`
 * does, but not for a module that was loaded before: that one has already
 * bound the stand-ins. So this file throws when the suite loaded any of the
 * source first.
 *
 * Jest runs a suite's own `jest.mock` calls before its imports, so for a module
 * named here this file has the last word. A suite that needs another stand-in
 * for one of them copies the block and does not import this file;
 * `gate-hygiene.test.ts` holds the list of those, and refuses a suite that does
 * both. A suite may mock or unmock any other module beside it.
 */

import path from 'node:path';

// The real driver, by its path: the root `__mocks__/better-sqlite3.ts` stands
// in for the bare name.
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: jest.requireActual(`${process.cwd()}/node_modules/better-sqlite3`),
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
    trace: jest.fn(),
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

/** The source modules this test file has loaded so far. */
const loadedBefore = Object.keys(require.cache)
  .map((file) => path.relative(process.cwd(), file).split(path.sep).join('/'))
  .filter((rel) => /^(?:lib|server|migrations|plugins)\//.test(rel) && !rel.includes('node_modules/'));
if (loadedBefore.length > 0) {
  throw new Error(
    `real-instance-mocks must be the suite's first import: ${loadedBefore[0]} was loaded before it ` +
      'and may hold the stand-ins of jest.setup.ts.',
  );
}

export {};
