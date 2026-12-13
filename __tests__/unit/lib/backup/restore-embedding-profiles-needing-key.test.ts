/**
 * @jest-environment node
 *
 * The restore summary names the embedding profiles that need an API key
 * (#648).
 *
 * A backup leaves API keys out, so a restore into another instance brings its
 * embedding profiles back without them: a profile names a key row that is not
 * there, or none at all. Their embedding jobs wait, held, until a key is
 * saved, and the summary says which profiles are waiting. A profile whose
 * provider needs no key, and one whose key is stored, are not named.
 *
 * Drives the real `restore` over a primed archive with every collection empty;
 * the instance's embedding profiles after the restore are the stub's.
 */

jest.mock('@/lib/logger', () => {
  const child = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  return { logger: { ...child, child: jest.fn().mockReturnValue(child) } };
});

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}));

jest.mock('@/lib/memory/index-store', () => ({
  memoryIndex: { reloadAll: jest.fn() },
}));

jest.mock('@/lib/file-storage/manager', () => ({
  fileStorageManager: { downloadFile: jest.fn(), listUserFiles: jest.fn(), uploadFile: jest.fn() },
}));

jest.mock('@/lib/file-storage/user-uploads-bridge', () => ({
  writeUserUploadToMountStore: jest.fn(),
}));

jest.mock('@/lib/paths', () => ({
  getNpmPluginsDir: jest.fn(() => '/tmp/qt-restore-keys-test-absent-plugins'),
  getFilesDir: jest.fn(() => '/tmp/qt-backup-test-absent-files'),
  getThemesDir: jest.fn(() => '/tmp/qt-restore-keys-test-absent-themes'),
}));

jest.mock('@/lib/database/backends/sqlite/llm-logs-client', () => ({
  getRawLLMLogsDatabase: jest.fn(() => null),
  isLLMLogsDegraded: jest.fn(() => true),
}));

jest.mock('@/lib/backup/restore/archive', () => ({
  parseBackupZip: jest.fn(),
  getFileFromExtractedBackup: jest.fn(),
  cleanupDir: jest.fn(),
}));

jest.mock('@/lib/backup/restore/delete-service', () => ({
  deleteUserData: jest.fn(),
}));

jest.mock('@/lib/database/manager', () => ({
  rawQuery: jest.fn(),
}));

jest.mock('@/lib/profiles/names', () => ({
  normalizeProfileName: jest.fn((n: string) => n),
  makeUniqueProfileName: jest.fn((n: string) => n),
}));

jest.mock('@/lib/plugins/provider-catalogue', () => ({
  ...jest.requireActual('@/lib/plugins/provider-catalogue'),
  // The made-up providers' key requirements, as the catalogue would answer them.
  providerConfigRequirements: jest.fn((name: string) =>
    name === 'PAID_EMBED' ? { requiresApiKey: true, requiresBaseUrl: false }
      : name === 'LOCAL_EMBED' ? { requiresApiKey: false, requiresBaseUrl: false }
        : null),
}));

import { restore } from '@/lib/backup/restore/restore';
import { parseBackupZip } from '@/lib/backup/restore/archive';
import { getRepositories } from '@/lib/repositories/factory';

function methodStub(overrides: Record<string, unknown> = {}) {
  const cache = new Map<string, unknown>();
  return new Proxy(overrides, {
    get(target, prop: string) {
      if (prop in target) return (target as Record<string, unknown>)[prop];
      if (!cache.has(prop)) cache.set(prop, jest.fn().mockResolvedValue([]));
      return cache.get(prop);
    },
  });
}

function repoStub(overrides: Record<string, unknown> = {}) {
  const cache = new Map<string, unknown>();
  return new Proxy(overrides, {
    get(target, prop: string) {
      if (prop in target) return (target as Record<string, unknown>)[prop];
      if (!cache.has(prop)) cache.set(prop, methodStub());
      return cache.get(prop);
    },
  });
}

const EMPTY_COLLECTIONS = [
  'characters', 'tags', 'connectionProfiles', 'imageProfiles', 'embeddingProfiles',
  'files', 'promptTemplates', 'roleplayTemplates', 'providerModels', 'projects',
  'groups', 'llmLogs', 'pluginConfigs', 'folders', 'wardrobeItems',
  'characterPluginData', 'conversationAnnotations', 'chatDocuments',
  'instanceSettings', 'embeddingStatus', 'conversationChunks', 'tfidfVocabularies',
  'textReplacementRules', 'docMountPoints', 'docMountFiles',
  'docMountDocuments', 'docMountChunks', 'docMountFileLinks', 'docMountFolders',
  'docMountBlobs', 'projectDocMountLinks', 'groupDocMountLinks',
  'groupCharacterMembers', 'vectorEntries', 'chatInforms', 'chats', 'memories', 'chatSettings',
] as const;

function backupData() {
  const data: Record<string, unknown> = { manifest: { backupFormat: 4 } };
  for (const key of EMPTY_COLLECTIONS) data[key] = [];
  return data;
}

const STORED_KEY = '71111111-1111-4111-8111-111111111111';

const PROFILES = [
  // Names a key row the backup did not carry.
  { id: '70000000-0000-4000-8000-000000000001', name: 'Lighthouse Index', provider: 'PAID_EMBED', apiKeyId: '79999999-9999-4999-8999-999999999999' },
  // Names no key.
  { id: '70000000-0000-4000-8000-000000000002', name: 'Harbour Ledger', provider: 'PAID_EMBED', apiKeyId: null },
  // Its key is stored here.
  { id: '70000000-0000-4000-8000-000000000003', name: 'Keyed Catalogue', provider: 'PAID_EMBED', apiKeyId: STORED_KEY },
  // Its provider needs no key.
  { id: '70000000-0000-4000-8000-000000000004', name: 'Local Lexicon', provider: 'LOCAL_EMBED', apiKeyId: null },
];

describe('restore — embedding profiles left without a key', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    const embeddingProfiles = methodStub({
      findAll: jest.fn(async () => PROFILES),
      findDefault: jest.fn(async () => null),
    });
    const connections = methodStub({
      findApiKeyById: jest.fn(async (id: string) => (id === STORED_KEY ? { id, key_value: 'sk-invented' } : null)),
    });
    (getRepositories as jest.Mock).mockReturnValue(repoStub({ embeddingProfiles, connections }));
    (parseBackupZip as jest.Mock).mockResolvedValue({
      data: backupData(),
      extractDir: '/tmp/qt-restore-keys-test-extract',
      rootFolder: '',
    });
  });

  it('names each profile that needs a key and has none, and no other', async () => {
    const result = await restore('/tmp/qt-restore-keys-test.zip', { mode: 'replace' } as never);

    expect(result.embeddingProfilesNeedingKey).toEqual(['Lighthouse Index', 'Harbour Ledger']);
  });
});
