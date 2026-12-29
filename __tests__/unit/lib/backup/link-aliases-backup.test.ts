/**
 * The link alias table (`doc_mount_link_aliases`, refactor 4.17 file identity
 * Phase 4) travels with a backup and comes back on restore.
 *
 * It lives in the mount-index database and is dumped like the other
 * mount-index tables, to `data/doc-mount-link-aliases.json` (optional on the
 * way back in, so no format change). A replace-mode restore hands the rows to
 * `addAliases` as they were (`INSERT OR IGNORE`); a new-account restore remaps
 * each alias's link with the links it travels beside, keeps the retired
 * `files.id` verbatim (the text that quotes it is not rewritten), and drops an
 * alias whose link the backup does not carry.
 *
 * Modelled on avatar-timeline-backup.test.ts: the write side drives the real
 * `createBackup` with the shell `zip` intercepted, the read side the real
 * `restore` over a primed archive, the remap side the real `remapBackupData`.
 */

import fs from 'fs';
import path from 'path';

jest.mock('@/lib/logger', () => ({
  logger: {
    // Top-level methods too: the restore's file fold plans through modules
    // that log on the root logger (legacy-row-aliases, link-meta-backfill).
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(),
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
  getNpmPluginsDir: jest.fn(() => '/tmp/qt-link-aliases-test-absent-plugins'),
  getFilesDir: jest.fn(() => '/tmp/qt-backup-test-absent-files'),
  getThemesDir: jest.fn(() => '/tmp/qt-link-aliases-test-absent-themes'),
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
    const rowsPath = path.join(opts.cwd, folderName, 'data', 'doc-mount-link-aliases.json');
    stagedRowsByRun.push(fs.existsSync(rowsPath) ? JSON.parse(fs.readFileSync(rowsPath, 'utf8')) : ['(no file)']);
    fs.writeFileSync(zipPath, 'not really a zip');
    cb(null, { stdout: '', stderr: '' });
  },
}));

import { createBackup } from '@/lib/backup/backup-service';
import { restore } from '@/lib/backup/restore/restore';
import { remapBackupData } from '@/lib/backup/restore/uuid-remap';
import { UuidRemapper } from '@/lib/backup/uuid-remapper';
import { parseBackupZip, getFileFromExtractedBackup } from '@/lib/backup/restore/archive';
import { writeLibraryFileBytes } from '@/lib/file-storage/library-file-writer';
import { applyRestoredFileFold } from '@/lib/backup/restore/stored-file-map';
import { getRepositories } from '@/lib/repositories/factory';
import { ensureDocMountLinkAliasesTable } from '@/lib/database/backends/sqlite/doc-mount-link-aliases-ddl';
import { plainRepositoryMocks } from '../../../helpers/plain-repository-mocks';
import type { BackupData } from '@/lib/backup/types';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const LINK_ID = '44444444-4444-4444-8444-444444444444';
const RETIRED_ID = '55555555-5555-4555-8555-555555555555';
const ORPHAN_LINK_ID = '66666666-6666-4666-8666-666666666666';
const ORPHAN_RETIRED_ID = '77777777-7777-4777-8777-777777777777';

const ALIAS = { legacyFileId: RETIRED_ID, linkId: LINK_ID, matchedBy: 'recorded', createdAt: '2026-12-09T10:00:00.000Z' };
/** An alias whose link the backup does not carry. */
const ORPHAN_ALIAS = { legacyFileId: ORPHAN_RETIRED_ID, linkId: ORPHAN_LINK_ID, matchedBy: 'inferred', createdAt: '2026-12-09T10:00:00.000Z' };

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

describe('createBackup — link aliases', () => {
  let mountDb: any;

  beforeEach(() => {
    jest.clearAllMocks();
    stagedRowsByRun.length = 0;
    mountDb = new Database(':memory:');
    ensureDocMountLinkAliasesTable(mountDb);
    mountDb.prepare('INSERT INTO doc_mount_link_aliases VALUES (?, ?, ?, ?)')
      .run(ALIAS.legacyFileId, ALIAS.linkId, ALIAS.matchedBy, ALIAS.createdAt);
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

  it('writes every alias to data/doc-mount-link-aliases.json and counts them', async () => {
    const { zipPath, manifest } = await createBackup('user-link-aliases-backup');
    await fs.promises.rm(path.dirname(zipPath), { recursive: true, force: true });

    expect(stagedRowsByRun[stagedRowsByRun.length - 1]).toEqual([ALIAS]);
    expect(manifest.counts.docMountLinkAliases).toBe(1);
  });
});

describe('restore — link aliases', () => {
  let addAliases: jest.Mock;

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
    addAliases = jest.fn(async (rows: unknown[]) => rows.length);
    (getRepositories as jest.Mock).mockReturnValue(
      plainRepositoryMocks(repoStub({ docMountLinkAliases: methodStub({ addAliases }) }), repoStub({})),
    );
  });

  async function runRestore(data: Record<string, unknown>, mode: 'replace' | 'new-account' = 'replace') {
    (parseBackupZip as jest.Mock).mockResolvedValue({
      data: makeBackupData(data),
      extractDir: '/tmp/qt-link-aliases-test-extract',
      rootFolder: '',
    });
    return restore('/tmp/qt-link-aliases-test.zip', { mode, preserveIds: mode === 'replace' } as never);
  }

  it('hands every alias to addAliases as archived, and skips a malformed one with a warning', async () => {
    const result = await runRestore({ docMountLinkAliases: [ALIAS, { legacyFileId: 'not-a-uuid', linkId: LINK_ID }] });

    expect(addAliases).toHaveBeenCalledTimes(1);
    expect(addAliases.mock.calls[0][0]).toEqual([ALIAS]);
    expect(result.docMountLinkAliases).toBe(1);
    expect(result.warnings.some((w: string) => w.includes('link alias'))).toBe(true);
  });

  it('writes nothing for an archive from before the table existed', async () => {
    const result = await runRestore({});
    expect(addAliases).not.toHaveBeenCalled();
    expect(result.docMountLinkAliases).toBe(0);
  });

  it('hands every files row the replay wrote to the reference re-address, with the link its write made (refactor 4.17 Phases 5 and 10)', async () => {
    (getFileFromExtractedBackup as jest.Mock).mockResolvedValue(Buffer.from('bytes'));
    (writeLibraryFileBytes as jest.Mock).mockResolvedValue({
      storageKey: 'mount-blob:mp-uploads:blob-new',
      storedMimeType: 'image/webp',
      sizeBytes: 5,
      sha256: 'sha-new',
      linkId: 'link-new',
    });
    await runRestore({
      files: [{
        id: RETIRED_ID,
        originalFilename: 'harbour-map.png',
        mimeType: 'image/png',
        size: 5,
        sha256: 'sha-old',
        storageKey: `${RETIRED_ID}/harbour-map.png`,
        linkedTo: [],
        tags: [],
        category: 'IMAGE',
        source: 'UPLOADED',
      }],
    });

    // A disk-keyed row's bytes are in no store the backup carries: the fold
    // leaves it to the replay, and the replay's link joins the map at 22p.
    const [fold, replayed] = (applyRestoredFileFold as jest.Mock).mock.calls[0];
    expect(fold.replay).toEqual(new Set([RETIRED_ID]));
    expect(fold.storedFiles.size).toBe(0);
    expect(replayed).toEqual([{ id: RETIRED_ID, archivedId: RETIRED_ID, linkId: 'link-new' }]);
  });

  it("folds with the backup's own valid aliases, never the instance's table", async () => {
    // A carried row the backup's alias names, and a malformed alias for the same link.
    await runRestore({
      files: [{
        id: RETIRED_ID,
        originalFilename: 'harbour-map.webp',
        mimeType: 'image/webp',
        size: 5,
        sha256: 'e'.repeat(64),
        storageKey: 'mount-blob:mp-uploads:blob-map',
        linkedTo: [],
        tags: [],
        category: 'IMAGE',
        source: 'UPLOADED',
        createdAt: '2026-12-09T10:00:00.000Z',
        updatedAt: '2026-12-09T10:00:00.000Z',
      }],
      docMountBlobs: [{ id: 'blob-map', fileId: 'content-map', sha256: 'e'.repeat(64), sizeBytes: 5, storedMimeType: 'image/webp', createdAt: '2026-12-09T10:00:00.000Z', updatedAt: '2026-12-09T10:00:00.000Z' }],
      docMountFileLinks: [{ id: LINK_ID, fileId: 'content-map', mountPointId: 'mp-uploads', relativePath: 'chat/harbour-map.webp', fileName: 'harbour-map.webp', originalFileName: 'harbour-map.png', createdAt: '2026-12-09T10:00:00.000Z', updatedAt: '2026-12-09T10:00:00.000Z' }],
      docMountLinkAliases: [ALIAS, { legacyFileId: 'not-a-uuid', linkId: LINK_ID }],
    });

    const [fold, replayed] = (applyRestoredFileFold as jest.Mock).mock.calls[0];
    expect(fold.result.viaCarriedAlias).toBe(1);
    expect(fold.storedFiles).toEqual(new Map([[RETIRED_ID, LINK_ID]]));
    // The archived id's alias comes back with the backup's table; nothing new to write.
    expect(fold.aliases).toEqual([]);
    expect(replayed).toEqual([]);
  });

  it('folds a new-account restore over the remapped rows and links, keeping the archived id for the text', async () => {
    // A pre-4.17 backup: the row records its link, and nothing carries an alias.
    await runRestore({
      files: [{
        id: RETIRED_ID,
        originalFilename: 'harbour-map.webp',
        mimeType: 'image/webp',
        size: 5,
        sha256: 'e'.repeat(64),
        storageKey: 'mount-blob:mp-uploads:blob-map',
        mountLinkId: LINK_ID,
        linkedTo: [],
        tags: [],
        category: 'IMAGE',
        source: 'UPLOADED',
        createdAt: '2026-12-09T10:00:00.000Z',
        updatedAt: '2026-12-09T10:00:00.000Z',
      }],
      docMountPoints: [{ id: 'mp-uploads', name: 'Quilltap Uploads', basePath: '', mountType: 'database', storeType: 'documents', includePatterns: '[]', excludePatterns: '[]', enabled: 1, createdAt: '2026-12-09T10:00:00.000Z', updatedAt: '2026-12-09T10:00:00.000Z' }],
      docMountBlobs: [{ id: 'blob-map', fileId: 'content-map', sha256: 'e'.repeat(64), sizeBytes: 5, storedMimeType: 'image/webp', createdAt: '2026-12-09T10:00:00.000Z', updatedAt: '2026-12-09T10:00:00.000Z' }],
      docMountFiles: [{ id: 'content-map', sha256: 'e'.repeat(64), fileSizeBytes: 5, fileType: 'blob', source: 'database', createdAt: '2026-12-09T10:00:00.000Z', updatedAt: '2026-12-09T10:00:00.000Z' }],
      docMountFileLinks: [{ id: LINK_ID, fileId: 'content-map', mountPointId: 'mp-uploads', relativePath: 'chat/harbour-map.webp', fileName: 'harbour-map.webp', originalFileName: 'harbour-map.png', createdAt: '2026-12-09T10:00:00.000Z', updatedAt: '2026-12-09T10:00:00.000Z' }],
    }, 'new-account');

    const [fold] = (applyRestoredFileFold as jest.Mock).mock.calls[0];
    expect(fold.result).toMatchObject({ rows: 1, mapped: 1, replay: 0 });
    const [[rowId, linkId]] = Array.from(fold.storedFiles.entries()) as Array<[string, string]>;
    // Both followed the remap.
    expect(rowId).not.toBe(RETIRED_ID);
    expect(linkId).not.toBe(LINK_ID);
    // The text quotes the archived id; the row-in-hand reads key by the new one.
    expect(fold.aliases).toEqual([
      { legacyFileId: RETIRED_ID, linkId, matchedBy: 'recorded' },
      { legacyFileId: rowId, linkId, matchedBy: 'recorded' },
    ]);
    // The row's meta lands on the remapped link (22d-ter).
    expect(fold.meta).toEqual([expect.objectContaining({ linkId, category: 'IMAGE', source: 'UPLOADED' })]);
  });
});

describe('remapBackupData — link aliases in a new-account restore', () => {
  function backup(): BackupData {
    return {
      manifest: {} as BackupData['manifest'],
      characters: [],
      chats: [],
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
      docMountLinkAliases: [ALIAS, ORPHAN_ALIAS],
    } as unknown as BackupData;
  }

  it('follows the link through the remap and keeps the retired id verbatim', () => {
    const remapper = new UuidRemapper();
    const result = remapBackupData(backup(), remapper);
    const mapping = remapper.getMapping();

    expect(result.docMountLinkAliases).toEqual([{ ...ALIAS, linkId: mapping[LINK_ID] }]);
    expect(result.docMountLinkAliases?.[0].linkId).not.toBe(LINK_ID);
    expect(result.docMountFileLinks?.[0].id).toBe(mapping[LINK_ID]);
  });

  it('drops an alias whose link the backup does not carry', () => {
    const result = remapBackupData(backup(), new UuidRemapper());
    expect(result.docMountLinkAliases?.some(a => a.legacyFileId === ORPHAN_RETIRED_ID)).toBe(false);
  });
});
