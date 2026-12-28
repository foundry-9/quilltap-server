/**
 * Unit tests for the delete service's `keepArchivedCharacterBundles` option
 * (character-archive spec §4.7).
 *
 * The default spares archived-character bundles (`files/<id>/` with their
 * `bundle.json` sidecars; refactor 4.17 Phase 11, no `files` rows) from the
 * wipe; the destructive choice is the explicit one. Tombstone character rows
 * do NOT survive, so the survivor is a loose bundle: importable, not
 * rehydratable. Stored files are counted as the document-store links with
 * meta that the truncation of the mount-index tables removes; there are no
 * backup rows to count.
 */

import { describe, it, expect, beforeEach } from '@jest/globals';

jest.mock('@/lib/logger', () => ({
  logger: {
    child: () => ({ info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() }),
  },
}));

const mockListArchiveBundles = jest.fn();
const mockDeleteArchiveBundle = jest.fn();
jest.mock('@/lib/characters/archive-bundles', () => ({
  listArchiveBundles: (...args: unknown[]) => mockListArchiveBundles(...args),
  deleteArchiveBundle: (...args: unknown[]) => mockDeleteArchiveBundle(...args),
}));

const mockRawQuery = jest.fn();
const mockLogEntriesDeleteAll = jest.fn();
const mockBackgroundJobsDeleteAll = jest.fn();
jest.mock('@/lib/database/manager', () => ({
  rawQuery: (...args: unknown[]) => mockRawQuery(...args),
}));

/** The mount index: counts the stored files and records each truncation. */
const mockStoredFileCount = { n: 0 };
const mockMountSql: string[] = [];
jest.mock('@/lib/database/backends/sqlite/mount-index-client', () => ({
  getRawMountIndexDatabase: () => ({
    prepare: (sql: string) => ({
      get: () => ({ n: mockStoredFileCount.n }),
      run: () => {
        mockMountSql.push(sql);
        return { changes: 0 };
      },
    }),
  }),
  isMountIndexDegraded: () => false,
}));

/**
 * The main database: a real in-memory SQLite, so the retired `files` table's
 * clearing (refactor 4.17 Phase 11, F7c) runs its own SQL.
 */
const mockMainDb: { db: unknown } = { db: null };
jest.mock('@/lib/database/backends/sqlite/client', () => ({
  getRawDatabase: () => mockMainDb.db,
}));
jest.mock('better-sqlite3', () => require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')));
jest.mock('../../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const mockCharactersFindAllRaw = jest.fn();
const mockCharactersDelete = jest.fn();
const mockProjectsFindAllRaw = jest.fn();
const mockProjectsDelete = jest.fn();
const mockLlmLogsDeleteAll = jest.fn();
const mockCharactersFindAll = jest.fn();
const mockMemoriesFindByCharacterId = jest.fn();
const mockMemoriesDelete = jest.fn();

// The instance-wide preferences are keys now; a replace clears them (refactor 4.17 spec 6, §5.4).
const mockDeleteInstancePreferences = jest.fn().mockResolvedValue(25);
jest.mock('@/lib/instance-settings/restore-rows', () => ({
  deleteInstancePreferences: (...args: unknown[]) => mockDeleteInstancePreferences(...args),
}));

const mockRetireMemories = jest.fn();
jest.mock('@/lib/memory/retire', () => ({
  retireMemories: (...args: unknown[]) => mockRetireMemories(...args),
}));

const mockScopedRepos = () => ({
    characters: {
      findAll: (...args: unknown[]) => mockCharactersFindAll(...args),
      delete: (...args: unknown[]) => mockCharactersDelete(...args),
    },
    chats: { findAll: jest.fn().mockResolvedValue([]), delete: jest.fn() },
    tags: { findAll: jest.fn().mockResolvedValue([]), delete: jest.fn() },
    connections: {
      findAll: jest.fn().mockResolvedValue([]),
      getAllApiKeys: jest.fn().mockResolvedValue([]),
      delete: jest.fn(),
      deleteApiKey: jest.fn(),
    },
    imageProfiles: { findAll: jest.fn().mockResolvedValue([]), delete: jest.fn() },
    embeddingProfiles: { findAll: jest.fn().mockResolvedValue([]), delete: jest.fn() },
    projects: { findAll: jest.fn().mockResolvedValue([]), delete: (...args: unknown[]) => mockProjectsDelete(...args) },
    groups: { findAll: jest.fn().mockResolvedValue([]), delete: jest.fn() },
    memories: {
      findByCharacterId: (...args: unknown[]) => mockMemoriesFindByCharacterId(...args),
      delete: (...args: unknown[]) => mockMemoriesDelete(...args),
    },
});

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: () => require('../../../helpers/plain-repository-mocks').plainRepositoryMocks({
    promptTemplates: { findUserCreated: jest.fn().mockResolvedValue([]), delete: jest.fn() },
    roleplayTemplates: { findUserCreated: jest.fn().mockResolvedValue([]), delete: jest.fn() },
    folders: { findAll: jest.fn().mockResolvedValue([]), delete: jest.fn() },
    wardrobe: { findAll: jest.fn().mockResolvedValue([]), delete: jest.fn() },
    backgroundJobs: { deleteAll: (...args: unknown[]) => mockBackgroundJobsDeleteAll(...args) },
    logEntries: { deleteAll: (...args: unknown[]) => mockLogEntriesDeleteAll(...args) },
    characters: { findAllRaw: (...args: unknown[]) => mockCharactersFindAllRaw(...args) },
    projects: { findAllRaw: (...args: unknown[]) => mockProjectsFindAllRaw(...args) },
    groups: { findAllRaw: jest.fn().mockResolvedValue([]) },
    llmLogs: {
      findRecent: jest.fn().mockResolvedValue([]),
      deleteAll: (...args: unknown[]) => mockLlmLogsDeleteAll(...args),
    },
  }, mockScopedRepos()),
}));

import path from 'path';
import {
  deleteUserData,
  deleteAllUserData,
  previewDeleteAllUserData,
} from '@/lib/backup/restore/delete-service';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const USER = 'user-1';

const archiveBundle = {
  id: '11111111-1111-4111-8111-111111111111',
  sha256: 'a'.repeat(64),
  size: 2048,
  originalFilename: 'Bertie.qtap',
  mimeType: 'application/octet-stream',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

describe('delete-service keepArchivedCharacterBundles', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockListArchiveBundles.mockResolvedValue([archiveBundle]);
    mockDeleteArchiveBundle.mockResolvedValue(true);
    mockStoredFileCount.n = 2;
    mockMountSql.length = 0;
    mockRawQuery.mockResolvedValue(undefined);
    mockCharactersFindAll.mockResolvedValue([]);
    mockMemoriesFindByCharacterId.mockResolvedValue([]);
    mockRetireMemories.mockResolvedValue({ retired: 0 });
    mockLogEntriesDeleteAll.mockResolvedValue(0);
    mockBackgroundJobsDeleteAll.mockResolvedValue(0);
    mockCharactersFindAllRaw.mockResolvedValue([]);
    mockProjectsFindAllRaw.mockResolvedValue([]);
    mockLlmLogsDeleteAll.mockResolvedValue(0);
    mockMainDb.db = null;
  });

  it('empties the job queue before anything else, and deletes nothing when it cannot (S4.P2)', async () => {
    mockCharactersFindAllRaw.mockResolvedValue([{ id: 'char-1' }]);
    await deleteUserData();
    const queueCleared = mockBackgroundJobsDeleteAll.mock.invocationCallOrder[0];
    for (const later of [mockRetireMemories, mockLlmLogsDeleteAll, mockCharactersDelete, mockRawQuery]) {
      expect(queueCleared).toBeLessThan(later.mock.invocationCallOrder[0]);
    }

    jest.clearAllMocks();
    mockBackgroundJobsDeleteAll.mockRejectedValue(new Error('database is locked'));
    await expect(deleteUserData()).rejects.toThrow('database is locked');
    for (const later of [mockRetireMemories, mockLlmLogsDeleteAll, mockCharactersDelete, mockRawQuery]) {
      expect(later).not.toHaveBeenCalled();
    }
  });

  it('deletes a character, project and its memories even when their store cannot be read', async () => {
    // The hydrated reads drop a row whose store is unreadable; the raw rows do not.
    mockCharactersFindAll.mockResolvedValue([]);
    mockCharactersFindAllRaw.mockResolvedValue([
      { id: 'char-broken' },
    ]);
    mockProjectsFindAllRaw.mockResolvedValue([{ id: 'proj-broken' }]);
    mockMemoriesFindByCharacterId.mockResolvedValue([{ id: 'mem-of-broken' }]);

    await deleteUserData();

    expect(mockCharactersDelete).toHaveBeenCalledWith('char-broken');
    expect(mockProjectsDelete).toHaveBeenCalledWith('proj-broken');
    expect(mockRetireMemories).toHaveBeenCalledWith(['mem-of-broken'], { reason: 'restore-replace' });
  });

  it('deletes every LLM log, not only the newest 10,000', async () => {
    mockLlmLogsDeleteAll.mockResolvedValue(12_345);

    await deleteUserData();

    expect(mockLlmLogsDeleteAll).toHaveBeenCalledWith();
  });

  it('clears the Log, which the per-user deletes never reach', async () => {
    await deleteUserData();

    expect(mockLogEntriesDeleteAll).toHaveBeenCalledTimes(1);
  });

  it('clears the instance-wide preferences, which a replace restore writes afresh', async () => {
    await deleteUserData();

    expect(mockDeleteInstancePreferences).toHaveBeenCalledTimes(1);
  });

  it('routes memory deletion through the retireMemories chokepoint', async () => {
    mockCharactersFindAll.mockResolvedValue([{ id: 'char-1' }, { id: 'char-2' }]);
    mockMemoriesFindByCharacterId
      .mockResolvedValueOnce([{ id: 'mem-1' }, { id: 'mem-2' }])
      .mockResolvedValueOnce([{ id: 'mem-3' }]);

    await deleteUserData();

    expect(mockRetireMemories).toHaveBeenCalledTimes(1);
    expect(mockRetireMemories).toHaveBeenCalledWith(['mem-1', 'mem-2', 'mem-3'], { reason: 'restore-replace' });
    // The repository's per-row delete must never be hit directly.
    expect(mockMemoriesDelete).not.toHaveBeenCalled();
    // Vectors live on the memory rows now: there are no vector tables to truncate.
    const sql = mockRawQuery.mock.calls.map((c) => String(c[0])).join('\n');
    expect(sql).not.toMatch(/vector_entries|vector_indices/);
  });

  it('spares archive bundles (bytes and sidecar) by default, and truncates the stored files', async () => {
    await deleteUserData();

    expect(mockDeleteArchiveBundle).not.toHaveBeenCalled();
    expect(mockMountSql).toEqual(expect.arrayContaining([
      'DELETE FROM "doc_mount_file_links"',
      'DELETE FROM "doc_mount_link_meta"',
    ]));
  });

  it('wipes archive bundles when keepArchivedCharacterBundles is false', async () => {
    await deleteUserData({ keepArchivedCharacterBundles: false });

    expect(mockDeleteArchiveBundle.mock.calls.map((c) => c[0])).toEqual([archiveBundle.id]);
  });

  it('deleteAllUserData reports kept bundles apart from the stored files', async () => {
    const summary = await deleteAllUserData();

    expect(summary.archiveBundles).toBe(1);
    expect(summary.archiveBundlesKept).toBe(true);
    expect(summary.files).toBe(2); // links with meta
    expect(summary).not.toHaveProperty('backups');
    expect(mockDeleteArchiveBundle).not.toHaveBeenCalled();
  });

  it('deleteAllUserData with keep=false wipes the bundles too', async () => {
    const summary = await deleteAllUserData({ keepArchivedCharacterBundles: false });

    expect(summary.archiveBundles).toBe(1);
    expect(summary.archiveBundlesKept).toBe(false);
    expect(summary.files).toBe(2);
    expect(mockDeleteArchiveBundle).toHaveBeenCalledTimes(1);
  });

  it('previewDeleteAllUserData counts bundles and stored files without deleting anything', async () => {
    const summary = await previewDeleteAllUserData();

    expect(summary.archiveBundles).toBe(1);
    expect(summary.files).toBe(2);
    expect(mockDeleteArchiveBundle).not.toHaveBeenCalled();
    expect(mockMountSql).toEqual([]);
  });
  describe('the retired files table, while drop-files-table-v1 waits', () => {
    afterEach(() => {
      (mockMainDb.db as { close?: () => void } | null)?.close?.();
    });

    it('clears its rows in the wipe, keeping ARCHIVE rows for the bundles it spares', async () => {
      const db = new Database(':memory:');
      db.exec('CREATE TABLE "files" ("id" TEXT PRIMARY KEY, "category" TEXT, "storageKey" TEXT)');
      const insert = db.prepare('INSERT INTO "files" ("id", "category", "storageKey") VALUES (?, ?, ?)');
      insert.run('row-image', 'IMAGE', 'mount-blob:mp:blob');
      insert.run('row-loose', 'DOCUMENT', 'proj/notes.md');
      insert.run('row-archive', 'ARCHIVE', `${archiveBundle.id}/character-archive.qtap`);
      mockMainDb.db = db;

      await deleteUserData();

      const left = db.prepare('SELECT "id" FROM "files" ORDER BY "id"').all() as Array<{ id: string }>;
      expect(left.map((r) => r.id)).toEqual(['row-archive']);
    });

    it('is fine when the table is already gone', async () => {
      mockMainDb.db = new Database(':memory:');

      await expect(deleteUserData()).resolves.toBeUndefined();
    });
  });
});
