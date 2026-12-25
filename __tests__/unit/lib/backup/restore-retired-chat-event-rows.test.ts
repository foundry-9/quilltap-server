/**
 * A backup carrying a retired `context-summary` row (4.17 data-model
 * leftovers, Phase 4).
 *
 * Versions before 4.17 wrote a `context-summary` row beside every summary
 * fold. Today's backup never carries one, but an archive from a version that
 * did may. `ChatEventSchema` no longer admits the type, so step 7 of the
 * restore must skip the row (with a debug log) rather than try to insert it
 * and report a failed message.
 *
 * Drives the real `restore` over a primed archive; the chats repository stub
 * validates through the real `ChatEventSchema`, as `addMessage` does, so an
 * attempted insert of the row would surface as a warning.
 */

jest.mock('@/lib/logger', () => {
  const child = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  return { logger: { child: jest.fn().mockReturnValue(child) } };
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
  getNpmPluginsDir: jest.fn(() => '/tmp/qt-retired-rows-test-absent-plugins'),
  getFilesDir: jest.fn(() => '/tmp/qt-backup-test-absent-files'),
  getThemesDir: jest.fn(() => '/tmp/qt-retired-rows-test-absent-themes'),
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

import { restore } from '@/lib/backup/restore/restore';
import { parseBackupZip } from '@/lib/backup/restore/archive';
import { getRepositories } from '@/lib/repositories/factory';
import { plainRepositoryMocks } from '../../../helpers/plain-repository-mocks';
import { logger } from '@/lib/logger';
import { ChatEventSchema } from '@/lib/schemas/types';

const childLogger = (logger.child as jest.Mock)() as Record<'debug' | 'info' | 'warn' | 'error', jest.Mock>;

const CHAT_ID = '61111111-1111-4111-8111-111111111111';
const USER_MSG = '62222222-2222-4222-8222-222222222221';
const SUMMARY_ROW = '62222222-2222-4222-8222-222222222222';
const REPLY = '62222222-2222-4222-8222-222222222223';
const SPENT = '62222222-2222-4222-8222-222222222224';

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
  'groupCharacterMembers', 'vectorEntries', 'chatInforms',
] as const;

function backupData() {
  const data: Record<string, unknown> = {
    manifest: { backupFormat: 4 },
    memories: [],
    chatSettings: [],
    chats: [{
      id: CHAT_ID,
      userId: 'someone',
      title: 'The Midnight Tram',
      tags: [],
      participants: [],
      createdAt: '2026-05-10T20:00:00.000Z',
      updatedAt: '2026-05-10T20:30:00.000Z',
      messages: [
        { type: 'message', id: USER_MSG, role: 'USER', content: 'Which stop is the observatory?', attachments: [], createdAt: '2026-05-10T20:00:00.000Z' },
        { type: 'context-summary', id: SUMMARY_ROW, context: 'Oskar asked the conductor about the observatory stop.', createdAt: '2026-05-10T20:00:01.000Z' },
        { type: 'message', id: REPLY, role: 'ASSISTANT', content: 'The last one, past the lamplighters.', attachments: [], createdAt: '2026-05-10T20:00:02.000Z' },
      ],
    }],
  };
  for (const key of EMPTY_COLLECTIONS) data[key] = [];
  return data;
}

describe('restore — a backup carrying a retired context-summary row', () => {
  let inserted: Array<Record<string, unknown>>;

  beforeEach(() => {
    jest.clearAllMocks();
    inserted = [];

    const chats = methodStub({
      findById: jest.fn(async () => null),
      create: jest.fn(async (data: Record<string, unknown>, opts?: { id?: string }) => ({ ...data, id: opts?.id ?? CHAT_ID })),
      addMessage: jest.fn(async (_chatId: string, msg: Record<string, unknown>) => {
        const validated = ChatEventSchema.parse(msg);
        inserted.push(validated as Record<string, unknown>);
        return validated;
      }),
      getLastPlayedMessageAt: jest.fn(async () => null),
      update: jest.fn(async () => null),
    });
    (getRepositories as jest.Mock).mockReturnValue(plainRepositoryMocks(repoStub({ chats }), repoStub({ chats })));
    (parseBackupZip as jest.Mock).mockResolvedValue({
      data: backupData(),
      extractDir: '/tmp/qt-retired-rows-test-extract',
      rootFolder: '',
    });
  });

  it('restores the chat without the row and without a warning', async () => {
    const result = await restore('/tmp/qt-retired-rows-test.zip', {
      mode: 'replace',
    } as never);

    expect(result.warnings.filter((w: string) => /message/i.test(w))).toEqual([]);
    expect(result.messages).toBe(2);
    expect(inserted.map((m) => m.id)).toEqual([USER_MSG, REPLY]);
    expect(inserted.every((m) => m.type === 'message')).toBe(true);
    expect(childLogger.debug).toHaveBeenCalledWith(
      'Skipping retired chat event rows in the backup',
      { chatId: CHAT_ID, skipped: 1 },
    );
  });

  it('replays a system event beside the messages, and does not count it as one (#989)', async () => {
    const data = backupData();
    const [chat] = data.chats as Array<{ messages: unknown[] }>;
    const event = {
      type: 'system', id: SPENT, systemEventType: 'SCENE_STATE_TRACKING', description: 'Scene state updated',
      promptTokens: 900, completionTokens: 40, totalTokens: 940, provider: 'TEST', modelName: 'm', estimatedCostUSD: 0.002,
      createdAt: '2026-05-10T20:00:03.000Z',
    };
    chat.messages.push(event);
    (parseBackupZip as jest.Mock).mockResolvedValue({ data, extractDir: '/tmp/qt-retired-rows-test-extract', rootFolder: '' });

    const result = await restore('/tmp/qt-retired-rows-test.zip', { mode: 'replace' } as never);

    expect(inserted.map((m) => m.id)).toEqual([USER_MSG, REPLY, SPENT]);
    expect(inserted[2]).toEqual(event);
    expect(result.messages).toBe(2);
    expect(result.warnings.filter((w: string) => /message/i.test(w))).toEqual([]);
  });

  it('gives a system event a new id in a restore as new data', async () => {
    const data = backupData();
    (data.chats as Array<{ messages: unknown[] }>)[0].messages.push({
      type: 'system', id: SPENT, systemEventType: 'TITLE_GENERATION', description: 'Title generated', createdAt: '2026-05-10T20:00:03.000Z',
    });
    (parseBackupZip as jest.Mock).mockResolvedValue({ data, extractDir: '/tmp/qt-retired-rows-test-extract', rootFolder: '' });

    await restore('/tmp/qt-retired-rows-test.zip', { mode: 'new-account' } as never);

    const [event] = inserted.filter((m) => m.type === 'system');
    expect(event.description).toBe('Title generated');
    expect(event.id).not.toBe(SPENT);
  });
});
