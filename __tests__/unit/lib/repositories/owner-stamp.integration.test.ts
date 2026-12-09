/**
 * @jest-environment node
 *
 * The legacy owner column is filled at insert (refactor-4-17-data-model-leftovers
 * §5.7, U3; the Phase 9 raw-SQL test of §7). No schema declares `userId`, so
 * every table in `LEGACY_OWNER_COLUMN_TABLES` gets the single user's id from
 * the insert builder (`SQLiteCollection.insertOne` / `insertMany`), whatever
 * the data carries: one row per table, written through its repository on a
 * real instance, read back with raw SQL. The template tables are not
 * registered and keep a NULL owner. An update never moves a row: the patch is
 * validated through the schema, which no longer has the field.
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
import { LEGACY_OWNER_COLUMN_TABLES } from '@/lib/database/legacy-owner-columns';
import { newJobRow } from '@/lib/background-jobs/queue-service';

/** An owner id from before the single-user fold, carried by an old backup or bundle. */
const RETIRED_USER_ID = '2e3f4a5b-0000-4000-8000-00000000c0de';

let instance: RealInstance;

beforeAll(async () => {
  instance = await startRealInstance('qt-owner-stamp');
}, 60_000);

afterAll(async () => {
  await instance?.stop();
});

function dbFor(table: string) {
  const db = table === 'llm_logs' ? getRawLLMLogsDatabase() : requireMainDb('owner-stamp test');
  if (!db) throw new Error('database not open');
  return db;
}

function hasOwnerColumn(table: string): boolean {
  const columns = dbFor(table).prepare('SELECT name FROM pragma_table_info(?)').all(table) as Array<{ name: string }>;
  return columns.some((c) => c.name === 'userId');
}

function ownerOf(table: string, id: string): string | null | undefined {
  const row = dbFor(table).prepare(`SELECT "userId" FROM "${table}" WHERE "id" = ?`).get(id) as { userId: string | null } | undefined;
  return row?.userId;
}

/** One row written through each owner table's repository; returns its id. */
const WRITERS: Record<string, () => Promise<string>> = {
  api_keys: async () => (await getRepositories().connections.createApiKey({
    userId: RETIRED_USER_ID, label: 'Pneumatic key', provider: 'OPENAI',
    key_value: 'sk-test-owner-stamp-not-a-real-key', isActive: true,
  } as never)).id,
  background_jobs: async () => (await getRepositories().backgroundJobs.create(
    newJobRow(SINGLE_USER_ID, 'MEMORY_MAINTENANCE' as never, { characterId: 'c0ffee00-0000-4000-8000-000000000001' }),
  )).id,
  characters: async () => (await getRepositories().characters.create({ userId: RETIRED_USER_ID, name: 'Percival Odell' } as never)).id,
  chat_settings: async () => {
    // One row per owner (UNIQUE "userId"); the frozen repository's only create path.
    dbFor('chat_settings').prepare('DELETE FROM "chat_settings"').run();
    const row = await getRepositories().chatSettings.updateForUser(SINGLE_USER_ID, {});
    if (!row) throw new Error('chat settings row not written');
    return row.id;
  },
  chats: async () => (await getRepositories().chats.create({ userId: RETIRED_USER_ID, title: 'The Gaslit Parlour', participants: [] } as never)).id,
  connection_profiles: async () => (await getRepositories().connections.create({
    userId: RETIRED_USER_ID, name: 'Speaking Tube', provider: 'OPENAI', apiKeyId: null, baseUrl: null,
    modelName: 'gpt-4o-mini', parameters: {}, isDefault: false, isCheap: false, allowWebSearch: false, tags: [],
  } as never)).id,
  embedding_profiles: async () => (await getRepositories().embeddingProfiles.create({
    userId: RETIRED_USER_ID, name: `Card Index ${Math.random().toString(36).slice(2, 8)}`, provider: 'OPENAI', apiKeyId: null, baseUrl: null,
    modelName: 'text-embedding-3-small', dimensions: 1536, isDefault: false, tags: [],
  } as never)).id,
  embedding_status: async () => {
    const row = await getRepositories().embeddingStatus.markAsEmbedded(
      'MEMORY', 'c0ffee00-0000-4000-8000-000000000002', 'c0ffee00-0000-4000-8000-000000000003',
    );
    if (!row) throw new Error('embedding status row not written');
    return row.id;
  },
  files: async () => (await getRepositories().files.create({
    userId: RETIRED_USER_ID, sha256: 'c'.repeat(64), originalFilename: 'calling-card.png', mimeType: 'image/png',
    size: 512, width: 8, height: 8, linkedTo: [], source: 'UPLOADED', category: 'IMAGE', tags: [],
    projectId: null, folderPath: '/', storageKey: 'files/calling-card.png',
  } as never)).id,
  folders: async () => (await getRepositories().folders.ensureByPath({
    userId: RETIRED_USER_ID, path: '/cards/', name: 'cards', parentFolderId: null, projectId: null,
  } as never)).id,
  image_profiles: async () => (await getRepositories().imageProfiles.create({
    userId: RETIRED_USER_ID, name: 'Magic Lantern', provider: 'OPENAI', apiKeyId: null, baseUrl: null,
    modelName: 'gpt-image-1', parameters: {}, isDefault: false, tags: [],
  } as never)).id,
  llm_logs: async () => (await getRepositories().llmLogs.create({
    userId: RETIRED_USER_ID, type: 'TITLE_GENERATION', provider: 'OPENAI', modelName: 'gpt-4o-mini',
    request: { messageCount: 0, messages: [], toolCount: 0 }, response: { content: '', contentLength: 0 },
  } as never)).id,
  plugin_configs: async () => (await getRepositories().pluginConfigs.upsertForPlugin('qtap-plugin-owner-stamp', { units: 'fathoms' })).id,
  tags: async () => (await getRepositories().tags.create({ userId: RETIRED_USER_ID, name: 'Velvet Rope', nameLower: 'velvet rope' } as never)).id,
  tfidf_vocabularies: async () => (await getRepositories().tfidfVocabularies.create({
    profileId: await WRITERS.embedding_profiles(), userId: RETIRED_USER_ID,
    vocabulary: '[]', idf: '[]', avgDocLength: 1, vocabularySize: 1, includeBigrams: true, fittedAt: new Date().toISOString(),
  } as never)).id,
};

describe('the insert fills the legacy owner column (U3)', () => {
  it('has a writer for every registered table', () => {
    expect(Object.keys(WRITERS).sort()).toEqual([...LEGACY_OWNER_COLUMN_TABLES].sort());
  });

  it.each([...LEGACY_OWNER_COLUMN_TABLES].sort())('%s: a row written through its repository carries the single user', async (table) => {
    expect(hasOwnerColumn(table)).toBe(true);
    const id = await WRITERS[table]();
    expect(ownerOf(table, id)).toBe(SINGLE_USER_ID);
  });

  it('createBatch (insertMany) fills it on every job row', async () => {
    const ids = await getRepositories().backgroundJobs.createBatch([
      newJobRow(SINGLE_USER_ID, 'MEMORY_MAINTENANCE' as never, { characterId: 'c0ffee00-0000-4000-8000-000000000005' }),
      newJobRow(SINGLE_USER_ID, 'MEMORY_MAINTENANCE' as never, { characterId: 'c0ffee00-0000-4000-8000-000000000006' }),
    ]);
    expect(ids).toHaveLength(2);
    for (const id of ids) expect(ownerOf('background_jobs', id)).toBe(SINGLE_USER_ID);
  });

  it('an update carrying an owner leaves the column as it was', async () => {
    const repos = getRepositories();
    const tag = await repos.tags.create({ name: 'Gaslight', nameLower: 'gaslight' } as never);
    const updated = await repos.tags.update(tag.id, { userId: RETIRED_USER_ID, name: 'Gaslamp' } as never);
    expect(updated?.name).toBe('Gaslamp');
    expect(ownerOf('tags', tag.id)).toBe(SINGLE_USER_ID);

    const key = await repos.connections.createApiKey({
      label: 'Brass key', provider: 'OPENAI', key_value: 'sk-test-owner-stamp-brass', isActive: true,
    } as never);
    await repos.connections.updateApiKey(key.id, { userId: RETIRED_USER_ID, label: 'Brass key II' } as never);
    expect(ownerOf('api_keys', key.id)).toBe(SINGLE_USER_ID);
  });

  it('a read never carries the column', async () => {
    const tag = await getRepositories().tags.create({ name: 'Cigarette Case', nameLower: 'cigarette case' } as never);
    const read = await getRepositories().tags.findById(tag.id);
    expect(read).not.toBeNull();
    expect(read).not.toHaveProperty('userId');
  });
});

describe('templates are not registered: a user template keeps a NULL owner', () => {
  it('a new roleplay template and prompt template are written with no owner', async () => {
    const repos = getRepositories();
    const roleplay = await repos.roleplayTemplates.create({
      userId: RETIRED_USER_ID, name: 'Speakeasy Patter', description: null, systemPrompt: 'Talk fast.',
      isBuiltIn: false, tags: [], delimiters: [], renderingPatterns: [], dialogueDetection: null, narrationDelimiters: '*',
    } as never);
    const prompt = await repos.promptTemplates.create({
      userId: RETIRED_USER_ID, name: 'Ticker Tape', content: 'Write in headlines.', description: null,
      isBuiltIn: false, category: null, modelHint: null, tags: [],
    } as never);
    expect(ownerOf('roleplay_templates', roleplay.id)).toBeNull();
    expect(ownerOf('prompt_templates', prompt.id)).toBeNull();
    expect((await repos.roleplayTemplates.findUserCreated()).map((t) => t.id)).toContain(roleplay.id);
    expect((await repos.promptTemplates.findUserCreated()).map((t) => t.id)).toContain(prompt.id);
  });
});
