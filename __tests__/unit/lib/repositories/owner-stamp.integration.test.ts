/**
 * @jest-environment node
 *
 * The owner is not the caller's to choose (refactor-4-17-data-model-leftovers
 * Phase 8). Every create of a row with an owner column stamps the single
 * user's id over whatever the data carries, and every update drops `userId`
 * from its patch: the user-owned base (`_create` / `_update`, so a
 * repository whose own `create` calls them is covered), characters, LLM logs
 * and API keys. This is what the retired per-user scoped container did for
 * its callers; a row from an old backup or bundle cannot bring a retired id
 * back. Read back with raw SQL, past every repository.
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

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { requireMainDb } from '@/lib/database/repositories/main-db';
import { getRawLLMLogsDatabase } from '@/lib/database/backends/sqlite/llm-logs-client';

/** An owner id from before the single-user fold. */
const RETIRED_USER_ID = '2e3f4a5b-0000-4000-8000-00000000c0de';

let instance: RealInstance;

beforeAll(async () => {
  instance = await startRealInstance('qt-owner-stamp');
}, 60_000);

afterAll(async () => {
  await instance?.stop();
});

function ownerOf(table: string, id: string): string | undefined {
  const db = table === 'llm_logs' ? getRawLLMLogsDatabase() : requireMainDb('owner-stamp test');
  if (!db) throw new Error('database not open');
  const row = db.prepare(`SELECT "userId" FROM "${table}" WHERE "id" = ?`).get(id) as { userId: string } | undefined;
  return row?.userId;
}

describe('create stamps the single user; update keeps the owner', () => {
  it('a tag (the user-owned base, through TagsRepository.create)', async () => {
    const repos = getRepositories();
    const tag = await repos.tags.create({ userId: RETIRED_USER_ID, name: 'Velvet Rope', nameLower: 'velvet rope' } as never);
    expect(tag.userId).toBe(SINGLE_USER_ID);
    expect(ownerOf('tags', tag.id)).toBe(SINGLE_USER_ID);

    const updated = await repos.tags.update(tag.id, { userId: RETIRED_USER_ID, name: 'Velvet Cord' } as never);
    expect(updated?.name).toBe('Velvet Cord');
    expect(ownerOf('tags', tag.id)).toBe(SINGLE_USER_ID);
  });

  it('a tag created without an owner', async () => {
    const tag = await getRepositories().tags.create({ name: 'Gaslight', nameLower: 'gaslight' } as never);
    expect(ownerOf('tags', tag.id)).toBe(SINGLE_USER_ID);
  });

  it('an image profile (the user-owned base create)', async () => {
    const repos = getRepositories();
    const profile = await repos.imageProfiles.create({
      userId: RETIRED_USER_ID, name: 'Magic Lantern', provider: 'OPENAI', apiKeyId: null, baseUrl: null,
      modelName: 'gpt-image-1', parameters: {}, isDefault: false, tags: [],
    } as never);
    expect(ownerOf('image_profiles', profile.id)).toBe(SINGLE_USER_ID);
    const updated = await repos.imageProfiles.update(profile.id, { userId: RETIRED_USER_ID, name: 'Magic Lantern II' } as never);
    expect(updated?.name).toBe('Magic Lantern II');
    expect(ownerOf('image_profiles', profile.id)).toBe(SINGLE_USER_ID);
  });

  it('a connection profile (its own create, through _create)', async () => {
    const profile = await getRepositories().connections.create({
      userId: RETIRED_USER_ID, name: 'Speaking Tube', provider: 'OPENAI', apiKeyId: null, baseUrl: null,
      modelName: 'gpt-4o-mini', parameters: {}, isDefault: false, isCheap: false, allowWebSearch: false, tags: [],
    } as never);
    expect(ownerOf('connection_profiles', profile.id)).toBe(SINGLE_USER_ID);
  });

  it('a character', async () => {
    const repos = getRepositories();
    const character = await repos.characters.create({ userId: RETIRED_USER_ID, name: 'Percival Odell' } as never);
    expect(ownerOf('characters', character.id)).toBe(SINGLE_USER_ID);
    const updated = await repos.characters.update(character.id, { userId: RETIRED_USER_ID, isFavorite: true } as never);
    expect(updated?.isFavorite).toBe(true);
    expect(ownerOf('characters', character.id)).toBe(SINGLE_USER_ID);
  });

  it('an LLM log', async () => {
    const log = await getRepositories().llmLogs.create({
      userId: RETIRED_USER_ID, type: 'TITLE_GENERATION', provider: 'OPENAI', modelName: 'gpt-4o-mini',
      request: { messageCount: 0, messages: [], toolCount: 0 }, response: { content: '', contentLength: 0 },
    } as never);
    expect(log.userId).toBe(SINGLE_USER_ID);
    expect(ownerOf('llm_logs', log.id)).toBe(SINGLE_USER_ID);
  });

  it('an API key', async () => {
    const repos = getRepositories();
    const key = await repos.connections.createApiKey({
      userId: RETIRED_USER_ID, label: 'Pneumatic key', provider: 'OPENAI',
      key_value: 'sk-test-owner-stamp-not-a-real-key', isActive: true,
    } as never);
    expect(ownerOf('api_keys', key.id)).toBe(SINGLE_USER_ID);
    const updated = await repos.connections.updateApiKey(key.id, { userId: RETIRED_USER_ID, label: 'Pneumatic key II' } as never);
    expect(updated?.label).toBe('Pneumatic key II');
    expect(ownerOf('api_keys', key.id)).toBe(SINGLE_USER_ID);
  });
});
