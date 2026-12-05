/**
 * @jest-environment node
 *
 * The disguise ledger (`chat_disguise_timeline`) and held mail (`held_mail`)
 * go into the archive and come back out again.
 *
 * Neither table has a `userId` column, so the backup collects each whole and
 * writes its own file (`data/disguise-timeline.json`, `data/held-mail.json`);
 * the restore reads them and hands the rows to `upsertRows`. In a new-account
 * restore a ledger row is renamed with its chat, its seat, its wearer and its
 * Host post; `knownTo` follows the seats it names ("everyone" kept as it is,
 * a seat the backup does not carry dropped); a held letter's sender follows a
 * character the backup carries and is kept otherwise.
 *
 * Modelled on avatar-timeline-backup.test.ts.
 */

import fs from 'fs';
import path from 'path';

jest.mock('@/lib/logger', () => ({
  logger: {
    child: jest.fn().mockReturnValue({
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      child: jest.fn(),
    }),
  },
}));

jest.mock('@/lib/repositories/user-scoped', () => ({
  getUserRepositories: jest.fn(),
}));

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
  getUserRepositories: jest.fn(),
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
  getNpmPluginsDir: jest.fn(() => '/tmp/qt-disguise-ledger-test-absent-plugins'),
  getThemesDir: jest.fn(() => '/tmp/qt-disguise-ledger-test-absent-themes'),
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

jest.mock('@/lib/llm/connection-profile-names', () => ({
  normalizeProfileName: jest.fn((n: string) => n),
  makeUniqueProfileName: jest.fn((n: string) => n),
}));

// Stand in for the shell `zip`, capturing the staged data directory before
// cleanup and leaving a file behind so the caller's `fs.stat` succeeds.
const stagedFilesByRun: string[][] = [];
const stagedRowsByRun: Array<{ ledger: unknown[]; heldMail: unknown[] }> = [];
jest.mock('child_process', () => ({
  execFile: (
    _cmd: string,
    args: string[],
    opts: { cwd: string },
    cb: (err: Error | null, out: { stdout: string; stderr: string }) => void
  ) => {
    const [, zipPath, folderName] = args;
    const dataDir = path.join(opts.cwd, folderName, 'data');
    stagedFilesByRun.push(fs.existsSync(dataDir) ? fs.readdirSync(dataDir).sort() : []);
    const read = (name: string) => {
      const p = path.join(dataDir, name);
      return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : [];
    };
    stagedRowsByRun.push({ ledger: read('disguise-timeline.json'), heldMail: read('held-mail.json') });
    fs.writeFileSync(zipPath, 'not really a zip');
    cb(null, { stdout: '', stderr: '' });
  },
}));

import { createBackup } from '@/lib/backup/backup-service';
import { restore } from '@/lib/backup/restore/restore';
import { remapBackupData } from '@/lib/backup/restore/uuid-remap';
import { UuidRemapper } from '@/lib/backup/uuid-remapper';
import { parseBackupZip } from '@/lib/backup/restore/archive';
import { getUserRepositories } from '@/lib/repositories/user-scoped';
import { getRepositories } from '@/lib/repositories/factory';
import type { BackupData } from '@/lib/backup/types';

import { createBackup } from '@/lib/backup/backup-service';
import { restore } from '@/lib/backup/restore/restore';
import { remapBackupData } from '@/lib/backup/restore/uuid-remap';
import { UuidRemapper } from '@/lib/backup/uuid-remapper';
import { parseBackupZip } from '@/lib/backup/restore/archive';
import { getUserRepositories } from '@/lib/repositories/user-scoped';
import { getRepositories } from '@/lib/repositories/factory';
import type { BackupData } from '@/lib/backup/types';
import type { ChatDisguiseTimelineRow } from '@/lib/schemas/chat-disguise-timeline.types';
import type { HeldMailRow } from '@/lib/schemas/held-mail.types';

const CHAT_ID = '11111111-1111-4111-8111-111111111111';
const CHARACTER_ID = '22222222-2222-4222-8222-222222222222';
const CONFIDANT_ID = '23232323-2323-4323-8323-232323232323';
const DISGUISE_ID = '66666666-6666-4666-8666-666666666666';
const SEAT_WEARER = 'seat-wearer-old';
const SEAT_CONFIDANT = 'seat-confidant-old';
const SEAT_NOT_IN_BACKUP = 'seat-nobody';
const HOST_MESSAGE = 'msg-host-old';

const ON_ROW: ChatDisguiseTimelineRow = {
  id: '55555555-5555-4555-8555-555555555555',
  chatId: CHAT_ID,
  participantId: SEAT_WEARER,
  characterId: CHARACTER_ID,
  entryIndex: 0,
  effectiveAt: '2026-11-30T10:00:00.000Z',
  kind: 'on',
  disguiseId: DISGUISE_ID,
  disguiseName: 'Count Orlov',
  snapshot: {
    disguiseId: DISGUISE_ID,
    name: 'Count Orlov',
    aliases: [],
    pronouns: null,
    age: null,
    identity: null,
    description: null,
    physicalDescription: null,
    physicalPrompts: {},
    humanoid: true,
    wearerNotes: null,
    outfit: [],
    portraitImageId: null,
    source: null,
    takenAt: '2026-11-30T10:00:00.000Z',
  },
  announcement: 'swap',
  knownTo: [SEAT_CONFIDANT, SEAT_NOT_IN_BACKUP],
  outfitEntryBefore: null,
  sourceMountPointId: 'store-not-in-backup',
  sourcePath: 'Disguises/Count Orlov.md',
  hostMessageId: HOST_MESSAGE,
  source: 'operator',
  createdAt: '2026-11-30T10:00:00.000Z',
};

const REVEAL_ROW: ChatDisguiseTimelineRow = {
  ...ON_ROW,
  id: '56565656-5656-4656-8656-565656565656',
  entryIndex: 1,
  kind: 'audience',
  announcement: 'reveal',
  knownTo: 'everyone',
  hostMessageId: 'msg-not-in-backup',
};

/** A row for a seat the backup's chat does not have. */
const STRANGER_ROW: ChatDisguiseTimelineRow = {
  ...ON_ROW,
  id: '57575757-5757-4757-8757-575757575757',
  participantId: SEAT_NOT_IN_BACKUP,
};

const LETTER_FROM_CHARACTER: HeldMailRow = {
  id: '77777777-7777-4777-8777-777777777770',
  disguiseId: DISGUISE_ID,
  disguiseName: 'Count Orlov',
  fromName: 'Vivienne',
  fromPostalId: CONFIDANT_ID,
  sentAt: '2026-11-30T09:00:00.000Z',
  body: 'My dear Count, the ball is on Thursday.',
  inReplyTo: null,
  createdAt: '2026-11-30T09:00:00.000Z',
};

const LETTER_FROM_DISGUISE: HeldMailRow = {
  ...LETTER_FROM_CHARACTER,
  id: '77777777-7777-4777-8777-777777777771',
  fromName: 'The Duchess',
  fromPostalId: '67676767-6767-4767-8767-676767676767',
};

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

describe('createBackup — disguise ledger and held mail', () => {
  const testUserId = 'user-disguise-ledger-backup';

  beforeEach(() => {
    jest.clearAllMocks();
    stagedFilesByRun.length = 0;
    stagedRowsByRun.length = 0;

    const userRepos = repoStub({
      characters: methodStub({ findAll: jest.fn().mockResolvedValue([]) }),
      chats: methodStub({
        findAll: jest.fn().mockResolvedValue([{ id: CHAT_ID, title: 'The Masked Ball' }]),
        getMessages: jest.fn().mockResolvedValue([]),
      }),
      llmLogs: methodStub({ findAll: jest.fn().mockResolvedValue([]) }),
    });
    const globalRepos = repoStub({
      chatSettings: methodStub({ findByUserId: jest.fn().mockResolvedValue(null) }),
      disguiseTimeline: methodStub({ findAll: jest.fn().mockResolvedValue([ON_ROW, REVEAL_ROW]) }),
      heldMail: methodStub({ findAll: jest.fn().mockResolvedValue([LETTER_FROM_CHARACTER]) }),
      textReplacementRules: methodStub({ list: jest.fn().mockResolvedValue([]) }),
    });

    (getUserRepositories as jest.Mock).mockReturnValue(userRepos);
    (getRepositories as jest.Mock).mockReturnValue(globalRepos);
  });

  it('writes every row to its own file and reports the counts', async () => {
    const { zipPath, manifest } = await createBackup(testUserId);
    const staged = stagedFilesByRun[stagedFilesByRun.length - 1];
    const rows = stagedRowsByRun[stagedRowsByRun.length - 1];
    await fs.promises.rm(path.dirname(zipPath), { recursive: true, force: true });

    expect(staged).toEqual(expect.arrayContaining(['disguise-timeline.json', 'held-mail.json']));
    expect(rows.ledger).toEqual([ON_ROW, REVEAL_ROW]);
    expect(rows.heldMail).toEqual([LETTER_FROM_CHARACTER]);
    expect(manifest.counts.disguiseTimeline).toBe(2);
    expect(manifest.counts.heldMail).toBe(1);
    expect(manifest.warnings ?? []).toEqual([]);
  });

  it('names the rows it could not carry in the manifest\'s warnings (#445)', async () => {
    const globalRepos = (getRepositories as jest.Mock)();
    globalRepos.disguiseTimeline.findAll.mockImplementation(async (opts?: { onSkipped?: (n: number) => void }) => {
      opts?.onSkipped?.(2);
      return [ON_ROW];
    });
    globalRepos.heldMail.findAll.mockImplementation(async (opts?: { onSkipped?: (n: number) => void }) => {
      opts?.onSkipped?.(1);
      return [];
    });

    const { zipPath, manifest } = await createBackup(testUserId);
    await fs.promises.rm(path.dirname(zipPath), { recursive: true, force: true });

    expect(manifest.warnings).toEqual(expect.arrayContaining([
      expect.stringMatching(/^2 disguise ledger rows did not validate/),
      expect.stringMatching(/^1 held letter did not validate/),
    ]));
  });
});

describe('restore — disguise ledger and held mail', () => {
  const testUserId = 'user-disguise-ledger-restore';
  let ledgerUpsert: jest.Mock;
  let heldMailUpsert: jest.Mock;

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

  function makeBackupData(overrides: Record<string, unknown>) {
    const base: Record<string, unknown> = {
      manifest: { backupFormat: 4 },
      chats: [],
      memories: [],
      chatSettings: [],
    };
    for (const key of EMPTY_COLLECTIONS) base[key] = [];
    return { ...base, ...overrides };
  }

  beforeEach(() => {
    jest.clearAllMocks();
    ledgerUpsert = jest.fn(async (rows: unknown[]) => rows.length);
    heldMailUpsert = jest.fn(async (rows: unknown[]) => rows.length);
    (getUserRepositories as jest.Mock).mockReturnValue(repoStub({}));
    (getRepositories as jest.Mock).mockReturnValue(
      repoStub({
        disguiseTimeline: methodStub({ upsertRows: ledgerUpsert }),
        heldMail: methodStub({ upsertRows: heldMailUpsert }),
      })
    );
  });

  async function runRestore(data: Record<string, unknown>) {
    (parseBackupZip as jest.Mock).mockResolvedValue({
      data: makeBackupData(data),
      extractDir: '/tmp/qt-disguise-ledger-test-extract',
      rootFolder: '',
    });
    return restore(testUserId, '/tmp/qt-disguise-ledger-test.zip', {
      mode: 'replace',
      preserveIds: true,
    } as never);
  }

  it('hands every row to upsertRows exactly as archived', async () => {
    const result = await runRestore({
      disguiseTimeline: [ON_ROW, REVEAL_ROW],
      heldMail: [LETTER_FROM_CHARACTER, LETTER_FROM_DISGUISE],
    });

    expect(ledgerUpsert).toHaveBeenCalledTimes(1);
    expect(ledgerUpsert.mock.calls[0][0]).toEqual([ON_ROW, REVEAL_ROW]);
    expect(heldMailUpsert.mock.calls[0][0]).toEqual([LETTER_FROM_CHARACTER, LETTER_FROM_DISGUISE]);
    expect(result.disguiseTimeline).toBe(2);
    expect(result.heldMail).toBe(2);
  });

  it('reports zero — and writes nothing — for an archive with neither file', async () => {
    const result = await runRestore({});

    expect(ledgerUpsert).not.toHaveBeenCalled();
    expect(heldMailUpsert).not.toHaveBeenCalled();
    expect(result.disguiseTimeline).toBe(0);
    expect(result.heldMail).toBe(0);
  });
});

describe('remapBackupData — disguise ledger and held mail in a new-account restore', () => {
  function backup(): BackupData {
    return {
      manifest: {} as BackupData['manifest'],
      characters: [
        { id: CHARACTER_ID, name: 'Vivienne' },
        { id: CONFIDANT_ID, name: 'Bertie' },
      ] as unknown as BackupData['characters'],
      chats: [
        {
          id: CHAT_ID,
          title: 'The Masked Ball',
          participants: [
            { id: SEAT_WEARER, type: 'CHARACTER', characterId: CHARACTER_ID },
            { id: SEAT_CONFIDANT, type: 'CHARACTER', characterId: CONFIDANT_ID },
          ],
          messages: [{ id: HOST_MESSAGE, type: 'message', role: 'ASSISTANT', content: 'The Host announces…' }],
        },
      ] as unknown as BackupData['chats'],
      tags: [],
      connectionProfiles: [],
      imageProfiles: [],
      embeddingProfiles: [],
      memories: [],
      files: [],
      promptTemplates: [],
      roleplayTemplates: [],
      providerModels: [],
      projects: [],
      llmLogs: [],
      disguiseTimeline: [ON_ROW, REVEAL_ROW, STRANGER_ROW],
      heldMail: [LETTER_FROM_CHARACTER, LETTER_FROM_DISGUISE],
    } as unknown as BackupData;
  }

  it('renames each row with its chat, seat, wearer and Host post', () => {
    const remapper = new UuidRemapper();
    const result = remapBackupData(backup(), 'target-user', remapper);
    const mapping = remapper.getMapping();
    const rows = result.disguiseTimeline ?? [];
    const [wearerSeat, confidantSeat] = result.chats[0].participants;

    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.id)).toEqual([mapping[ON_ROW.id], mapping[REVEAL_ROW.id]]);
    for (const row of rows) {
      expect(row.chatId).toBe(result.chats[0].id);
      expect(row.participantId).toBe(wearerSeat.id);
      expect(row.participantId).not.toBe(SEAT_WEARER);
      expect(row.characterId).toBe(mapping[CHARACTER_ID]);
    }
    expect(rows[0].hostMessageId).toBe(result.chats[0].messages[0].id);
    expect(rows[0].hostMessageId).not.toBe(HOST_MESSAGE);
    // A Host post and a store the backup does not carry are cleared.
    expect(rows[1].hostMessageId).toBeNull();
    expect(rows[0].sourceMountPointId).toBeNull();
    // knownTo: a carried seat follows it, a stranger is let go, "everyone" stays.
    expect(rows[0].knownTo).toEqual([confidantSeat.id]);
    expect(rows[1].knownTo).toBe('everyone');
    // The disguise id travels verbatim with its file.
    expect(rows[0].disguiseId).toBe(DISGUISE_ID);
    expect(rows[0].snapshot?.disguiseId).toBe(DISGUISE_ID);
  });

  it('drops a row whose seat the backup does not carry', () => {
    const result = remapBackupData(backup(), 'target-user', new UuidRemapper());
    expect(result.disguiseTimeline?.some((r) => r.id === STRANGER_ROW.id)).toBe(false);
  });

  it("re-ids held mail, follows a carried character sender and keeps a disguise's", () => {
    const remapper = new UuidRemapper();
    const result = remapBackupData(backup(), 'target-user', remapper);
    const mapping = remapper.getMapping();
    const letters = result.heldMail ?? [];

    expect(letters.map((l) => l.id)).toEqual([mapping[LETTER_FROM_CHARACTER.id], mapping[LETTER_FROM_DISGUISE.id]]);
    expect(letters[0].fromPostalId).toBe(mapping[CONFIDANT_ID]);
    expect(letters[1].fromPostalId).toBe(LETTER_FROM_DISGUISE.fromPostalId);
    expect(letters.every((l) => l.disguiseId === DISGUISE_ID)).toBe(true);
  });
});
