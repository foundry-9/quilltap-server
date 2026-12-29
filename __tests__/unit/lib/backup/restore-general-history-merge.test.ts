/**
 * A new-account restore into an instance that already keeps a General history
 * (M13, 4.19.0 bug hunt). An owner keeps one history (the unique owner
 * index), so the backup's General history used to fail to insert while its
 * filings and sweep cursors were written under its remapped id, orphaned. It
 * now merges onto the instance's General history, and its filings and cursors
 * follow.
 */

jest.mock('@/lib/logger', () => ({
  logger: {
    child: jest.fn().mockReturnValue({
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }),
  },
}));

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}));

// The restore drops the memory-index cache once the rows are in.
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
  getNpmPluginsDir: jest.fn(() => '/tmp/qt-informs-test-absent-plugins'),
  getFilesDir: jest.fn(() => '/tmp/qt-backup-test-absent-files'),
  getThemesDir: jest.fn(() => '/tmp/qt-informs-test-absent-themes'),
}));

jest.mock('@/lib/database/backends/sqlite/client', () => ({
  getRawDatabase: jest.fn(() => null),
}));
jest.mock('@/lib/database/backends/sqlite/protection', () => ({
  runBackupCheckpoint: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/llm-logs-client', () => ({
  getRawLLMLogsDatabase: jest.fn(() => null),
  isLLMLogsDegraded: jest.fn(() => true),
}));
jest.mock('@/lib/database/backends/sqlite/llm-logs-protection', () => ({
  runLLMLogsBackupCheckpoint: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/mount-index-client', () => ({
  getRawMountIndexDatabase: jest.fn(() => null),
  isMountIndexDegraded: jest.fn(() => true),
}));
jest.mock('@/lib/database/backends/sqlite/mount-index-protection', () => ({
  runMountIndexBackupCheckpoint: jest.fn(),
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


import { restore } from '@/lib/backup/restore/restore';
import { parseBackupZip } from '@/lib/backup/restore/archive';
import { getRepositories } from '@/lib/repositories/factory';
import { plainRepositoryMocks } from '../../../helpers/plain-repository-mocks';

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
  'groupCharacterMembers', 'vectorEntries',
] as const;

const EXISTING_GENERAL = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BACKUP_GENERAL = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const BACKUP_FILING = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const CHAT = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const MESSAGE = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const T = '2026-12-01T10:00:00.000Z';

describe('restore — histories (new-account mode)', () => {
  let historiesCreate: jest.Mock;
  let filingsCreate: jest.Mock;
  let setCursor: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    historiesCreate = jest.fn(async () => { throw new Error('UNIQUE constraint failed: histories.ownerKind'); });
    filingsCreate = jest.fn(async (data: Record<string, unknown>, opts?: { id?: string }) => ({ ...data, id: opts?.id ?? 'new' }));
    setCursor = jest.fn(async () => undefined);
    const globalRepos = repoStub({
      histories: methodStub({
        create: historiesCreate,
        findByOwner: jest.fn(async (kind: string) => (kind === 'general' ? { id: EXISTING_GENERAL, ownerKind: 'general', ownerId: null } : null)),
      }),
      historyFilings: methodStub({ create: filingsCreate }),
      historySweepCursors: methodStub({ setCursor }),
      // The cursor's chat is here, whatever the stand-in made of its transcript.
      chats: methodStub({ findExistingIds: jest.fn(async (ids: string[]) => new Set(ids)) }),
    });
    (getRepositories as jest.Mock).mockReturnValue(plainRepositoryMocks(globalRepos, repoStub({})));
  });

  it('merges the backup\'s General history onto the instance\'s, with its filings and cursors', async () => {
    const data: Record<string, unknown> = { manifest: { backupFormat: 4 }, chats: [], memories: [], chatSettings: [] };
    for (const key of EMPTY_COLLECTIONS) data[key] = [];
    // The cursor's chat must be in the backup, or the remap drops the cursor.
    data.chats = [{ id: CHAT, title: 'The lighthouse', participants: [], messages: [], createdAt: T, updatedAt: T }];
    data.histories = [{
      id: BACKUP_GENERAL, ownerKind: 'general', ownerId: null, sweepEnabled: false,
      createdAt: T, updatedAt: T,
    }];
    data.historyFilings = [{
      id: BACKUP_FILING, historyId: BACKUP_GENERAL, kind: 'entry', origin: 'close', sceneCloseId: null,
      mountPointId: null, path: 'Knowledge/History/2026-12-01.md', runId: null, leads: ['The brass key'],
      sources: [], itemCount: 1, facts: [], proposedText: null, baseMtime: null, status: 'unreviewed',
      filedAt: T, settledAt: null, createdAt: T, updatedAt: T,
    }];
    data.historySweepCursors = [{
      id: `${BACKUP_GENERAL}:${CHAT}`, historyId: BACKUP_GENERAL, chatId: CHAT,
      lastMessageId: MESSAGE, lastMessageAt: T, createdAt: T, updatedAt: T,
    }];
    (parseBackupZip as jest.Mock).mockResolvedValue({ data, extractDir: '/tmp/qt-history-test-extract', rootFolder: '' });

    await restore('/tmp/qt-history-test.zip', { mode: 'new-account' } as never);

    expect(historiesCreate).not.toHaveBeenCalled();
    expect(filingsCreate).toHaveBeenCalledTimes(1);
    expect(filingsCreate.mock.calls[0][0]).toMatchObject({ historyId: EXISTING_GENERAL });
    expect(setCursor).toHaveBeenCalledTimes(1);
    expect((setCursor.mock.calls[0] as unknown[])[0]).toBe(EXISTING_GENERAL);
  });
});
