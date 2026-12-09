/**
 * @jest-environment node
 *
 * `UsersRepository.migrateUserId` — the start-up fold of a legacy user into
 * the single user — moves every owner table the re-home covers, through the
 * same door as `rehome-retired-user-rows-v1` (`lib/database/rehome-owner-rows.ts`),
 * with the same collision rules, plus the LLM logs in their own database and
 * the user's own primary key. Before 4.17 it moved eight tables and left the
 * rest of a legacy user's rows behind, reachable only by id
 * (refactor-4-17-data-model-leftovers §5.7, U1).
 *
 * Runs on a real instance: the main-database moves share the transaction
 * `withTransaction` opens, so this also shows they commit with it.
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
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { requireMainDb } from '@/lib/database/repositories/main-db';
import { getRawLLMLogsDatabase } from '@/lib/database/backends/sqlite/llm-logs-client';

const LEGACY_USER_ID = '3c4d5e6f-0000-4000-8000-0000000001e9';

let instance: RealInstance;

/**
 * Put a row under another owner. A repository create always stamps the single
 * user's id (Phase 8), so a legacy owner's row is made the way an old
 * database holds one: by writing the column directly.
 */
function setOwner(table: string, id: string, owner: string): void {
  const db = table === 'llm_logs' ? getRawLLMLogsDatabase() : requireMainDb('users-migrate-user-id test');
  if (!db) throw new Error('LLM logs database is not open');
  db.prepare(`UPDATE "${table}" SET "userId" = ? WHERE "id" = ?`).run(owner, id);
}

beforeAll(async () => {
  instance = await startRealInstance('qt-migrate-user-id');
}, 60_000);

afterAll(async () => {
  await instance?.stop();
});

it('moves every covered owner table, settling collisions, and then the user id', async () => {
  const repos = getRepositories();
  await repos.users.create(
    { username: 'legacy', email: 'user@localhost.localdomain', name: 'Legacy' } as never,
    { id: LEGACY_USER_ID },
  );
  const character = await repos.characters.create({ userId: LEGACY_USER_ID, name: 'Rosalind Pike' } as never);
  setOwner('characters', character.id, LEGACY_USER_ID);
  // The legacy tag and config are written (and moved to the legacy owner)
  // before the single user's, whose unique keys they would otherwise collide with.
  const legacyTag = await repos.tags.create({ userId: LEGACY_USER_ID, name: 'Lamplight', nameLower: 'lamplight' } as never);
  setOwner('tags', legacyTag.id, LEGACY_USER_ID);
  await repos.tags.create({ userId: SINGLE_USER_ID, name: 'Lamplight', nameLower: 'lamplight' } as never);
  const legacyConfig = await repos.pluginConfigs.upsertForUserPlugin(LEGACY_USER_ID, 'qtap-plugin-orrery', { old: true }, true);
  setOwner('plugin_configs', legacyConfig.id, LEGACY_USER_ID);
  await repos.pluginConfigs.upsertForUserPlugin(SINGLE_USER_ID, 'qtap-plugin-orrery', { mine: true }, true);
  const template = await repos.promptTemplates.create({
    userId: LEGACY_USER_ID, name: 'Almanac Entry', content: 'Write it as an almanac entry.', isBuiltIn: false, tags: [],
  } as never);
  const log = await repos.llmLogs.create({
    userId: LEGACY_USER_ID, type: 'TITLE_GENERATION', provider: 'OPENAI', modelName: 'gpt-4o-mini',
    request: { messageCount: 0, messages: [], toolCount: 0 }, response: { content: '', contentLength: 0 },
  } as never);
  setOwner('llm_logs', log.id, LEGACY_USER_ID);

  await repos.users.migrateUserId(LEGACY_USER_ID, SINGLE_USER_ID);

  expect((await repos.characters.findByUserId(SINGLE_USER_ID)).map((c) => c.id)).toContain(character.id);
  expect(await repos.tags.findById(legacyTag.id)).toEqual(
    expect.objectContaining({ userId: SINGLE_USER_ID, name: 'Lamplight (2)', nameLower: 'lamplight (2)' }),
  );
  expect(await repos.pluginConfigs.findByUserAndPlugin(SINGLE_USER_ID, 'qtap-plugin-orrery')).toEqual(
    expect.objectContaining({ config: { mine: true } }),
  );
  expect(await repos.pluginConfigs.findByUserId(LEGACY_USER_ID)).toEqual([]);
  expect((await repos.promptTemplates.findByUserId(SINGLE_USER_ID)).map((t) => t.id)).toContain(template.id);
  expect((await repos.llmLogs.findById(log.id))?.userId).toBe(SINGLE_USER_ID);
  expect(await repos.users.findById(SINGLE_USER_ID)).toEqual(expect.objectContaining({ name: 'Legacy' }));
  expect(await repos.users.findById(LEGACY_USER_ID)).toBeNull();
});
