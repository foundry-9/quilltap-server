/**
 * Link meta and subjects (`doc_mount_link_meta`, `doc_mount_link_subjects`,
 * refactor 4.17 file identity Phase 7) travel with a backup and come back on
 * restore.
 *
 * They live in the mount-index database and are dumped like the other
 * mount-index tables, to `data/doc-mount-link-meta.json` and
 * `data/doc-mount-link-subjects.json` (optional on the way back in, so no
 * format change; the meta's `tags` travel as the JSON text SQLite holds and
 * are parsed as the archive is read). A replace-mode restore hands the valid
 * rows to `addRows` (`INSERT OR IGNORE`, for links that landed); a
 * new-account restore remaps each row's link with the links it travels
 * beside, and its tags and subject ids by the polymorphic `linkedTo` remap,
 * and drops a row whose link the backup does not carry.
 *
 * Modelled on link-aliases-backup.test.ts.
 */

import fs from 'fs';
import path from 'path';

jest.mock('@/lib/logger', () => ({
  logger: {
    child: jest.fn().mockReturnValue({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() }),
  },
}));
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }));
jest.mock('@/lib/memory/index-store', () => ({ memoryIndex: { reloadAll: jest.fn() } }));
jest.mock('@/lib/file-storage/manager', () => ({
  fileStorageManager: { downloadFile: jest.fn(), listUserFiles: jest.fn(), uploadFile: jest.fn() },
}));
jest.mock('@/lib/file-storage/user-uploads-bridge', () => ({ writeUserUploadToMountStore: jest.fn() }));
jest.mock('@/lib/paths', () => ({
  getNpmPluginsDir: jest.fn(() => '/tmp/qt-link-meta-test-absent-plugins'),
  getFilesDir: jest.fn(() => '/tmp/qt-backup-test-absent-files'),
  getThemesDir: jest.fn(() => '/tmp/qt-link-meta-test-absent-themes'),
}));
jest.mock('@/lib/database/backends/sqlite/client', () => ({ getRawDatabase: jest.fn(() => null) }));
jest.mock('@/lib/database/backends/sqlite/protection', () => ({ runBackupCheckpoint: jest.fn() }));
jest.mock('@/lib/database/backends/sqlite/llm-logs-client', () => ({
  getRawLLMLogsDatabase: jest.fn(() => null),
  isLLMLogsDegraded: jest.fn(() => true),
}));
jest.mock('@/lib/database/backends/sqlite/llm-logs-protection', () => ({ runLLMLogsBackupCheckpoint: jest.fn() }));
jest.mock('@/lib/database/backends/sqlite/mount-index-client', () => ({
  getRawMountIndexDatabase: jest.fn(() => (global as Record<string, unknown>).__testMountDb ?? null),
  isMountIndexDegraded: jest.fn(() => !(global as Record<string, unknown>).__testMountDb),
}));
jest.mock('@/lib/database/backends/sqlite/mount-index-protection', () => ({ runMountIndexBackupCheckpoint: jest.fn() }));
jest.mock('@/lib/backup/restore/archive', () => ({
  parseBackupZip: jest.fn(),
  getFileFromExtractedBackup: jest.fn(),
  cleanupDir: jest.fn(),
}));
jest.mock('@/lib/backup/restore/delete-service', () => ({ deleteUserData: jest.fn() }));
jest.mock('@/lib/file-storage/library-file-writer', () => ({ writeLibraryFileBytes: jest.fn() }));
jest.mock('@/lib/backup/restore/stored-file-map', () => ({
  applyRestoredFileFold: jest.fn(async () => ({
    mapped: 0, replayed: 0, aliasesWritten: 0, rowsRewritten: 0, projectsUpdated: 0, itemsUpdated: 0, warnings: [],
  })),
}));
jest.mock('@/lib/database/manager', () => ({ rawQuery: jest.fn() }));
jest.mock('@/lib/profiles/names', () => ({
  normalizeProfileName: jest.fn((n: string) => n),
  makeUniqueProfileName: jest.fn((n: string) => n),
}));

const stagedRowsByRun: unknown[][] = [];
jest.mock('child_process', () => ({
  execFile: (
    _cmd: string,
    args: string[],
    opts: { cwd: string },
    cb: (err: Error | null, out: { stdout: string; stderr: string }) => void
  ) => {
    const [, zipPath, folderName] = args;
    const read = (name: string) => {
      const rowsPath = path.join(opts.cwd, folderName, 'data', name);
      return fs.existsSync(rowsPath) ? JSON.parse(fs.readFileSync(rowsPath, 'utf8')) : ['(no file)'];
    };
    stagedRowsByRun.push([read('doc-mount-link-meta.json'), read('doc-mount-link-subjects.json')]);
    fs.writeFileSync(zipPath, 'not really a zip');
    cb(null, { stdout: '', stderr: '' });
  },
}));

import { createBackup } from '@/lib/backup/backup-service';
import { restore } from '@/lib/backup/restore/restore';
import { remapBackupData } from '@/lib/backup/restore/uuid-remap';
import { UuidRemapper } from '@/lib/backup/uuid-remapper';
import { parseBackupZip } from '@/lib/backup/restore/archive';
import { getRepositories } from '@/lib/repositories/factory';
import { ensureDocMountLinkMetaTables } from '@/lib/database/backends/sqlite/doc-mount-link-meta-ddl';
import { coerceDocMountLinkMetaRow } from '@/lib/backup/restore/mount-index-coercion';
import { plainRepositoryMocks } from '../../../helpers/plain-repository-mocks';
import type { BackupData } from '@/lib/backup/types';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const LINK_ID = '44444444-4444-4444-8444-444444444444';
const ORPHAN_LINK_ID = '66666666-6666-4666-8666-666666666666';
const CHAT_ID = '11111111-1111-4111-8111-111111111111';
const CHARACTER_ID = '22222222-2222-4222-8222-222222222222';
const STAMP = '2026-12-12T10:00:00.000Z';

/** A meta row as the restore hands it on (tags parsed). */
const META = {
  linkId: LINK_ID, category: 'IMAGE', source: 'GENERATED', width: 832, height: 1216,
  generationPrompt: 'a portrait', generationModel: 'painter', generationRevisedPrompt: null,
  generationKey: 'roll-key', generationModeration: 'moderated', tags: [CHARACTER_ID],
  createdAt: STAMP, updatedAt: STAMP,
};
const SUBJECT = { linkId: LINK_ID, subjectId: CHAT_ID, createdAt: STAMP };
/** Rows whose link the backup does not carry. */
const ORPHAN_META = { ...META, linkId: ORPHAN_LINK_ID };
const ORPHAN_SUBJECT = { ...SUBJECT, linkId: ORPHAN_LINK_ID };

function methodStub(overrides: Record<string, unknown> = {}) {
  const cache = new Map<string, unknown>();
  return new Proxy(overrides, {
    get(target, prop: string) {
      if (prop in target) return (target as Record<string, unknown>)[prop];
      if (!cache.has(prop)) cache.set(prop, jest.fn().mockResolvedValue(prop === 'readEvery' ? { rows: [], skipped: [] } : []));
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

describe('createBackup — link meta and subjects', () => {
  let mountDb: any;

  beforeEach(() => {
    jest.clearAllMocks();
    stagedRowsByRun.length = 0;
    mountDb = new Database(':memory:');
    ensureDocMountLinkMetaTables(mountDb);
    mountDb.prepare(`INSERT INTO doc_mount_link_meta (
      linkId, category, source, width, height, generationPrompt, generationModel,
      generationRevisedPrompt, generationKey, generationModeration, tags, createdAt, updatedAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      META.linkId, META.category, META.source, META.width, META.height, META.generationPrompt, META.generationModel,
      META.generationRevisedPrompt, META.generationKey, META.generationModeration, JSON.stringify(META.tags), STAMP, STAMP,
    );
    mountDb.prepare('INSERT INTO doc_mount_link_subjects VALUES (?, ?, ?)').run(SUBJECT.linkId, SUBJECT.subjectId, SUBJECT.createdAt);
    (global as Record<string, unknown>).__testMountDb = mountDb;

    const userRepos = repoStub({
      characters: methodStub({ findAll: jest.fn().mockResolvedValue([]) }),
      chats: methodStub({ findAll: jest.fn().mockResolvedValue([]), getMessages: jest.fn().mockResolvedValue([]) }),
      llmLogs: methodStub({ readEveryInBatches: async function* () {} }),
    });
    const globalRepos = repoStub({ textReplacementRules: methodStub({ list: jest.fn().mockResolvedValue([]) }) });
    (getRepositories as jest.Mock).mockReturnValue(plainRepositoryMocks(globalRepos, userRepos));
  });

  afterEach(() => {
    (global as Record<string, unknown>).__testMountDb = undefined;
    mountDb.close();
  });

  it('writes every meta and subject row to their files and counts them', async () => {
    const { zipPath, manifest } = await createBackup('user-link-meta-backup');
    await fs.promises.rm(path.dirname(zipPath), { recursive: true, force: true });

    const [metaRows, subjectRows] = stagedRowsByRun[stagedRowsByRun.length - 1] as [unknown[], unknown[]];
    // `tags` is the JSON text SQLite holds.
    expect(metaRows).toEqual([{ ...META, tags: JSON.stringify(META.tags), refiledFromFolder: null }]);
    expect(subjectRows).toEqual([SUBJECT]);
    expect(manifest.counts.docMountLinkMeta).toBe(1);
    expect(manifest.counts.docMountLinkSubjects).toBe(1);
  });
});

describe('reading an archive — link meta tags', () => {
  it('parses the JSON text a backup carries back into an array, and tolerates one already parsed', () => {
    expect(coerceDocMountLinkMetaRow({ ...META, tags: JSON.stringify(META.tags) } as never)).toEqual(META);
    expect(coerceDocMountLinkMetaRow(META as never)).toEqual(META);
    expect(coerceDocMountLinkMetaRow({ ...META, tags: '{broken' } as never)).toEqual({ ...META, tags: [] });
  });
});

describe('restore — link meta and subjects', () => {
  let addRows: jest.Mock;

  const EMPTY_COLLECTIONS = [
    'characters', 'tags', 'connectionProfiles', 'imageProfiles', 'embeddingProfiles',
    'files', 'promptTemplates', 'roleplayTemplates', 'providerModels', 'projects',
    'groups', 'llmLogs', 'pluginConfigs', 'wardrobeItems',
    'characterPluginData', 'conversationAnnotations', 'chatDocuments',
    'instanceSettings', 'embeddingStatus', 'conversationChunks', 'tfidfVocabularies',
    'textReplacementRules', 'docMountPoints', 'docMountFiles',
    'docMountDocuments', 'docMountChunks', 'docMountFileLinks', 'docMountFolders',
    'docMountBlobs', 'projectDocMountLinks', 'groupDocMountLinks',
    'groupCharacterMembers', 'vectorEntries',
  ] as const;

  function makeBackupData(overrides: Record<string, unknown>) {
    const base: Record<string, unknown> = { manifest: { backupFormat: 5 }, chats: [], memories: [], chatSettings: [] };
    for (const key of EMPTY_COLLECTIONS) base[key] = [];
    return { ...base, ...overrides };
  }

  beforeEach(() => {
    jest.clearAllMocks();
    addRows = jest.fn(async (meta: unknown[], subjects: unknown[]) => ({ meta: meta.length, subjects: subjects.length }));
    (getRepositories as jest.Mock).mockReturnValue(
      plainRepositoryMocks(repoStub({ docMountLinkMeta: methodStub({ addRows }) }), repoStub({})),
    );
  });

  async function runRestore(data: Record<string, unknown>) {
    (parseBackupZip as jest.Mock).mockResolvedValue({
      data: makeBackupData(data),
      extractDir: '/tmp/qt-link-meta-test-extract',
      rootFolder: '',
    });
    return restore('/tmp/qt-link-meta-test.zip', { mode: 'replace', preserveIds: true } as never);
  }

  it('hands the valid rows to addRows as archived, and skips malformed ones with a warning', async () => {
    const result = await runRestore({
      docMountLinkMeta: [META, { ...META, linkId: 'not-a-uuid' }],
      docMountLinkSubjects: [SUBJECT, { linkId: LINK_ID, subjectId: 'nope', createdAt: STAMP }],
    });

    expect(addRows).toHaveBeenCalledTimes(1);
    expect(addRows.mock.calls[0][0]).toEqual([META]);
    expect(addRows.mock.calls[0][1]).toEqual([SUBJECT]);
    expect(result.docMountLinkMeta).toBe(1);
    expect(result.docMountLinkSubjects).toBe(1);
    expect(result.warnings.some((w: string) => w.includes('link meta or subject'))).toBe(true);
  });

  it('writes nothing for an archive from before the tables existed', async () => {
    const result = await runRestore({});
    expect(addRows).not.toHaveBeenCalled();
    expect(result.docMountLinkMeta).toBe(0);
    expect(result.docMountLinkSubjects).toBe(0);
  });
});

describe('remapBackupData — link meta and subjects in a new-account restore', () => {
  function backup(): BackupData {
    return {
      manifest: {} as BackupData['manifest'],
      characters: [{ id: CHARACTER_ID, name: 'Mrs. Pemberton' }],
      chats: [{ id: CHAT_ID, participants: [], messages: [] }],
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
      docMountPoints: [{ id: 'store', name: 'Quilltap Uploads' }],
      docMountFiles: [{ id: 'content' }],
      docMountFileLinks: [{ id: LINK_ID, mountPointId: 'store', fileId: 'content', relativePath: 'chat/a.webp' }],
      docMountLinkMeta: [META, ORPHAN_META],
      docMountLinkSubjects: [SUBJECT, ORPHAN_SUBJECT],
    } as unknown as BackupData;
  }

  it('follows the link, the tags and the subjects through the remap', () => {
    const remapper = new UuidRemapper();
    const result = remapBackupData(backup(), remapper);
    const mapping = remapper.getMapping();

    expect(mapping[LINK_ID]).toBeDefined();
    expect(result.docMountLinkMeta).toEqual([{ ...META, linkId: mapping[LINK_ID], tags: [mapping[CHARACTER_ID]] }]);
    expect(result.docMountLinkSubjects).toEqual([{ ...SUBJECT, linkId: mapping[LINK_ID], subjectId: mapping[CHAT_ID] }]);
    expect(result.docMountFileLinks?.[0].id).toBe(mapping[LINK_ID]);
  });

  it('drops a row whose link the backup does not carry', () => {
    const result = remapBackupData(backup(), new UuidRemapper());
    expect(result.docMountLinkMeta).toHaveLength(1);
    expect(result.docMountLinkSubjects).toHaveLength(1);
  });
});
