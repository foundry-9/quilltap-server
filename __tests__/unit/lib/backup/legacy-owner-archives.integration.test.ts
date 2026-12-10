/**
 * @jest-environment node
 *
 * Files written before 4.17 carry `userId` on their rows (refactor-4-17-data-model-leftovers
 * §5.7, U3). They still restore and import, on a real instance: restore and
 * import take the archived owner off (`withoutLegacyOwner`), the insert fills
 * the legacy column with the single user's id, and a user template keeps a
 * NULL owner. The owner in these files is a retired id, so a row that kept it
 * would show in the raw read.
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

jest.mock('@/lib/backup/restore/archive', () => ({
  parseBackupZip: jest.fn(),
  getFileFromExtractedBackup: jest.fn(),
  cleanupDir: jest.fn(),
}));

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { requireMainDb } from '@/lib/database/repositories/main-db';
import { getRawLLMLogsDatabase } from '@/lib/database/backends/sqlite/llm-logs-client';
import { parseBackupZip } from '@/lib/backup/restore/archive';
import { restore } from '@/lib/backup/restore/restore';
import { importTags, importChats, importRoleplayTemplates } from '@/lib/import/quilltap-import/import-entities';
import { importPromptTemplates } from '@/lib/import/quilltap-import/import-configuration';
import { createIdMappingState } from '@/lib/import/quilltap-import/types';

const RETIRED_USER_ID = '2e3f4a5b-0000-4000-8000-00000000c0de';
const AT = { createdAt: '2025-03-01T00:00:00.000Z', updatedAt: '2025-03-01T00:00:00.000Z' };
const id = (n: number) => `0b5e1e7e-0000-4000-8000-${String(n).padStart(12, '0')}`;

const EMPTY_COLLECTIONS = [
  'characters', 'tags', 'connectionProfiles', 'imageProfiles', 'embeddingProfiles',
  'files', 'promptTemplates', 'roleplayTemplates', 'providerModels', 'projects',
  'groups', 'llmLogs', 'pluginConfigs', 'folders', 'wardrobeItems',
  'characterPluginData', 'conversationAnnotations', 'chatDocuments',
  'instanceSettings', 'embeddingStatus', 'conversationChunks', 'tfidfVocabularies',
  'textReplacementRules', 'docMountPoints', 'docMountFiles',
  'docMountDocuments', 'docMountChunks', 'docMountFileLinks', 'docMountFolders',
  'docMountBlobs', 'projectDocMountLinks', 'groupDocMountLinks',
  'groupCharacterMembers', 'vectorEntries', 'chats', 'memories', 'chatSettings',
] as const;

let instance: RealInstance;

beforeAll(async () => {
  instance = await startRealInstance('qt-legacy-owner-archives');
}, 60_000);

afterAll(async () => {
  await instance?.stop();
});

function ownerOf(table: string, rowId: string): string | null | undefined {
  const db = table === 'llm_logs' ? getRawLLMLogsDatabase() : requireMainDb('legacy-owner archives test');
  if (!db) throw new Error('database not open');
  const row = db.prepare(`SELECT "userId" FROM "${table}" WHERE "id" = ?`).get(rowId) as { userId: string | null } | undefined;
  return row?.userId;
}

describe('a backup whose rows carry a retired owner', () => {
  it('restores every row, owned by the single user (templates with no owner)', async () => {
    const owned = { userId: RETIRED_USER_ID, ...AT };
    const data: Record<string, unknown> = { manifest: { backupFormat: 4 } };
    for (const key of EMPTY_COLLECTIONS) data[key] = [];
    Object.assign(data, {
      tags: [{ id: id(1), name: 'Bathtub Gin', nameLower: 'bathtub gin', quickHide: false, ...owned }],
      connectionProfiles: [{
        id: id(2), name: 'Telegraph', provider: 'OPENAI', apiKeyId: null, baseUrl: null, modelName: 'gpt-4o-mini',
        parameters: {}, isDefault: true, isCheap: false, allowWebSearch: false, tags: [], ...owned,
      }],
      imageProfiles: [{
        id: id(3), name: 'Daguerreotype', provider: 'OPENAI', apiKeyId: null, baseUrl: null, modelName: 'gpt-image-1',
        parameters: {}, isDefault: true, tags: [], ...owned,
      }],
      embeddingProfiles: [{
        id: id(4), name: 'Filing Cabinet', provider: 'OPENAI', apiKeyId: null, baseUrl: null,
        modelName: 'text-embedding-3-small', dimensions: 1536, isDefault: true, tags: [], ...owned,
      }],
      characters: [{ id: id(5), name: 'Ottoline Fairweather', tags: [], isFavorite: false, partnerLinks: [], avatarOverrides: [], ...owned }],
      chats: [{ id: id(6), title: 'A Night at the Cotton Club', participants: [], tags: [], messages: [], ...owned }],
      promptTemplates: [{ id: id(7), name: 'Wire Copy', content: 'Write it as a telegram.', description: null, isBuiltIn: false, category: null, modelHint: null, tags: [], ...owned }],
      roleplayTemplates: [{
        id: id(8), name: 'Jazz Age Patter', description: null, systemPrompt: 'Speak in slang.', isBuiltIn: false, tags: [],
        delimiters: [], renderingPatterns: [], dialogueDetection: null, narrationDelimiters: '*', ...owned,
      }],
      // Rows of the legacy folders table, which backups before 4.17 carried:
      // the table is gone and restore ignores them.
      folders: [{ id: id(9), path: '/clippings/', name: 'clippings', parentFolderId: null, projectId: null, ...owned }],
      llmLogs: [{
        id: id(10), type: 'TITLE_GENERATION', provider: 'OPENAI', modelName: 'gpt-4o-mini',
        request: { messageCount: 0, messages: [], toolCount: 0 }, response: { content: '', contentLength: 0 }, ...owned,
      }],
      pluginConfigs: [{ id: id(11), pluginName: 'qtap-plugin-ticker', config: { speed: 'fast' }, enabled: true, ...owned }],
      tfidfVocabularies: [{
        id: id(12), profileId: id(4), vocabulary: '[]', idf: '[]', avgDocLength: 1, vocabularySize: 1,
        includeBigrams: true, fittedAt: AT.createdAt, ...owned,
      }],
      embeddingStatus: [{ id: id(13), entityType: 'MEMORY', entityId: id(14), profileId: id(4), status: 'PENDING', ...owned }],
    });
    (parseBackupZip as jest.Mock).mockResolvedValue({ data, extractDir: instance.baseDir, rootFolder: '' });

    const summary = await restore('/nonexistent/backup.zip', { mode: 'replace' });

    for (const [table, rowId] of [
      ['tags', id(1)], ['connection_profiles', id(2)], ['image_profiles', id(3)], ['embedding_profiles', id(4)],
      ['characters', id(5)], ['chats', id(6)], ['llm_logs', id(10)],
      ['tfidf_vocabularies', id(12)], ['embedding_status', id(13)],
    ] as const) {
      expect([table, ownerOf(table, rowId)]).toEqual([table, SINGLE_USER_ID]);
    }
    const config = await getRepositories().pluginConfigs.findByPlugin('qtap-plugin-ticker');
    expect(config?.config).toEqual({ speed: 'fast' });
    expect(ownerOf('plugin_configs', config!.id)).toBe(SINGLE_USER_ID);
    expect(ownerOf('prompt_templates', id(7))).toBeNull();
    expect(ownerOf('roleplay_templates', id(8))).toBeNull();
    expect((await getRepositories().promptTemplates.findUserCreated()).map((t) => t.id)).toContain(id(7));
    expect(await getRepositories().tags.findById(id(1))).not.toHaveProperty('userId');
    const main = requireMainDb('legacy-owner archives test');
    expect(main.prepare(`SELECT name FROM sqlite_master WHERE name = 'folders'`).get()).toBeUndefined();
    expect(summary.warnings.filter((w) => /folder/i.test(w))).toEqual([]);
  }, 60_000);
});

describe('a .qtap bundle whose rows carry a retired owner', () => {
  it('imports tags, chats and templates, owned by the single user (templates with no owner)', async () => {
    const repos = getRepositories();
    const options = { conflictStrategy: 'duplicate', preserveIds: true } as never;
    const idMaps = createIdMappingState();
    const warnings: string[] = [];
    const owned = { userId: RETIRED_USER_ID, ...AT };

    await importTags([{ id: id(21), name: 'Speakeasy', nameLower: 'speakeasy', quickHide: false, ...owned }] as never, options, idMaps, repos, warnings);
    await importRoleplayTemplates([{
      id: id(22), name: 'Flapper Slang', description: null, systemPrompt: 'Be the bee\'s knees.', isBuiltIn: false, tags: [],
      delimiters: [], renderingPatterns: [], dialogueDetection: null, narrationDelimiters: '*', ...owned,
    }] as never, options, idMaps, repos, warnings);
    await importPromptTemplates([{
      id: id(23), name: 'Gossip Column', content: 'Write it as a society column.', description: null,
      isBuiltIn: false, category: null, modelHint: null, tags: [], ...owned,
    }] as never, options, warnings);
    await importChats([{ id: id(24), title: 'Dancing the Charleston', participants: [], tags: [], messages: [], ...owned }] as never, options, idMaps, repos, warnings);

    expect(warnings).toEqual([]);
    expect(ownerOf('tags', id(21))).toBe(SINGLE_USER_ID);
    expect(ownerOf('roleplay_templates', id(22))).toBeNull();
    const prompt = await repos.promptTemplates.findUserCreatedByName('Gossip Column');
    expect(prompt).not.toBeNull();
    expect(ownerOf('prompt_templates', prompt!.id)).toBeNull();
    expect(ownerOf('chats', id(24))).toBe(SINGLE_USER_ID);
  }, 60_000);
});
