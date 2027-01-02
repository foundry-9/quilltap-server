/**
 * `relinkFromBackup` against real SQLite: a main database, a mount index and
 * an older backup, each in memory.
 *
 * The fixture: a chat whose story background names a `files` row the live
 * instance lost but the backup still has, with its bytes held by two links
 * (one under `photos/`); a chat whose lost row's content no link holds; a
 * chat naming a retired id an alias already maps; a chat already holding a
 * link id; and a backup row nothing names. The live main database has no
 * `files` table (refactor 4.17 Phase 11): only the backup's is read. A dry run writes nothing; a live run points the first chat
 * at the non-`photos/` link and records the alias; a second run finds
 * nothing.
 *
 * Guards: lib/backup/relink-from-backup.ts
 */

import path from 'path';

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  logger.child = jest.fn(() => logger);
  return { logger };
});

jest.mock('@/lib/logging/create-logger', () => {
  const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  return { createServiceLogger: jest.fn(() => logger) };
});

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }));

jest.mock('@/lib/database/repositories/main-db', () => ({
  requireMainDb: jest.fn(() => (global as Record<string, unknown>).__relinkMainDb),
}));

jest.mock('@/lib/database/backends/sqlite/mount-index-client', () => ({
  getRawMountIndexDatabase: jest.fn(() => (global as Record<string, unknown>).__relinkMountDb),
  isMountIndexDegraded: jest.fn(() => false),
}));

jest.mock('@/lib/database/backends/sqlite/physical-backup', () => ({
  openMainDatabaseBackupReadonly: jest.fn(() => ((global as Record<string, unknown>).__relinkOpenBackup as () => unknown)()),
}));

jest.mock('@/lib/startup/settle-legacy-file-references', () => ({
  rewriteStoreHeldReferences: jest.fn(async () => ({
    projectsUpdated: 0,
    itemsUpdated: 0,
    archivedVaultsSkipped: 0,
    folderStoresSkipped: 0,
    errors: 0,
  })),
}));

jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }));

// The jest moduleNameMapper replaces the bare name with a no-op mock; use the
// real binding by absolute path (TESTING_GUIDE.md).
jest.mock('better-sqlite3', () => require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')));

import { publishRealtime } from '@/lib/realtime/bus';
import { relinkFromBackup } from '@/lib/backup/relink-from-backup';
import { rewriteStoreHeldReferences } from '@/lib/startup/settle-legacy-file-references';
import { ensureDocMountLinkAliasesTable, DOC_MOUNT_LINK_ALIASES_INSERT_SQL } from '@/lib/database/backends/sqlite/doc-mount-link-aliases-ddl';
import type { RepositoryContainer } from '@/lib/repositories/factory';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const BACKUP = 'quilltap-2026-01-15T120000.db';
const g = global as Record<string, unknown>;

let mainDb: any;
let mountDb: any;
let repos: RepositoryContainer;

function storyBackground(chatId: string): string | null {
  return (mainDb.prepare('SELECT storyBackgroundImageId AS v FROM chats WHERE id = ?').get(chatId) as { v: string | null }).v;
}

beforeEach(() => {
  mainDb = new Database(':memory:');
  mainDb.exec(`
    CREATE TABLE chats (id TEXT PRIMARY KEY, storyBackgroundImageId TEXT);
    INSERT INTO chats VALUES
      ('chat-lost', 'file-lost'),
      ('chat-nocopy', 'file-nocopy'),
      ('chat-aliased', 'file-aliased'),
      ('chat-linked', 'link-current'),
      ('chat-none', NULL);
  `);

  mountDb = new Database(':memory:');
  mountDb.exec(`
    CREATE TABLE doc_mount_file_links (
      id TEXT PRIMARY KEY, fileId TEXT, mountPointId TEXT, relativePath TEXT,
      fileName TEXT, originalFileName TEXT, createdAt TEXT
    );
    CREATE TABLE doc_mount_blobs (id TEXT PRIMARY KEY, fileId TEXT, sha256 TEXT);
    INSERT INTO doc_mount_blobs VALUES ('blob-1', 'content-1', 'sha-lost'), ('blob-2', 'content-2', 'sha-current');
    INSERT INTO doc_mount_file_links VALUES
      ('link-photo', 'content-1', 'mp-vault', 'photos/bg.webp', 'bg.webp', 'bg.webp', '2026-01-01T00:00:00.000Z'),
      ('link-store', 'content-1', 'mp-project', 'story-backgrounds/bg.webp', 'bg.webp', 'bg.webp', '2026-02-01T00:00:00.000Z'),
      ('link-current', 'content-2', 'mp-project', 'story-backgrounds/now.webp', 'now.webp', 'now.webp', '2026-03-01T00:00:00.000Z');
  `);
  ensureDocMountLinkAliasesTable(mountDb);
  mountDb.prepare(DOC_MOUNT_LINK_ALIASES_INSERT_SQL).run('file-aliased', 'link-current', 'recorded', 'now');

  g.__relinkMainDb = mainDb;
  g.__relinkMountDb = mountDb;
  g.__relinkOpenBackup = () => {
    const backupDb = new Database(':memory:');
    backupDb.exec(`
      CREATE TABLE files (id TEXT PRIMARY KEY, sha256 TEXT);
      INSERT INTO files VALUES
        ('file-lost', 'sha-lost'),
        ('file-nocopy', 'sha-nowhere'),
        ('file-aliased', 'sha-current'),
        ('file-unnamed', 'sha-lost'),
        ('file-nohash', NULL);
    `);
    return backupDb;
  };

  const insert = mountDb.prepare(DOC_MOUNT_LINK_ALIASES_INSERT_SQL);
  repos = {
    docMountLinkAliases: {
      addAliases: jest.fn(async (aliases: Array<{ legacyFileId: string; linkId: string; matchedBy: string }>) =>
        aliases.reduce((n, a) => n + insert.run(a.legacyFileId, a.linkId, a.matchedBy, 'now').changes, 0)),
    },
  } as unknown as RepositoryContainer;
  jest.mocked(rewriteStoreHeldReferences).mockClear();
  jest.mocked(publishRealtime).mockClear();
});

afterEach(() => {
  mainDb.close();
  mountDb.close();
});

describe('relinkFromBackup', () => {
  it('plans without writing on a dry run', async () => {
    const result = await relinkFromBackup({ backup: BACKUP, dryRun: true }, repos);

    expect(result).toMatchObject({
      backup: BACKUP,
      dryRun: true,
      backupRows: 4,
      goneRows: 3,
      referenced: 2,
      matched: 1,
      unmatched: 1,
      aliasesWritten: 0,
      referencesRewritten: 0,
      storeHeld: null,
    });
    expect(result.matches).toEqual([{ fileId: 'file-lost', linkId: 'link-store', relativePath: 'story-backgrounds/bg.webp' }]);
    expect(result.unmatchedIds).toEqual(['file-nocopy']);
    expect(storyBackground('chat-lost')).toBe('file-lost');
    expect(repos.docMountLinkAliases.addAliases).not.toHaveBeenCalled();
    expect(rewriteStoreHeldReferences).not.toHaveBeenCalled();
  });

  it('points the reference at the oldest link outside photos/ and records the alias', async () => {
    const result = await relinkFromBackup({ backup: BACKUP, dryRun: false }, repos);

    expect(result.aliasesWritten).toBe(1);
    expect(result.referencesRewritten).toBe(1);
    expect(storyBackground('chat-lost')).toBe('link-store');
    expect(storyBackground('chat-nocopy')).toBe('file-nocopy');
    expect(storyBackground('chat-aliased')).toBe('file-aliased');
    expect(storyBackground('chat-linked')).toBe('link-current');
    expect(mountDb.prepare(`SELECT legacyFileId, linkId, matchedBy FROM doc_mount_link_aliases WHERE matchedBy = 'backup'`).all()).toEqual([
      { legacyFileId: 'file-lost', linkId: 'link-store', matchedBy: 'backup' },
    ]);
    expect(rewriteStoreHeldReferences).toHaveBeenCalledTimes(1);
  });

  it('uses a photos/ link when the content lives nowhere else', async () => {
    mountDb.prepare(`DELETE FROM doc_mount_file_links WHERE id = 'link-store'`).run();
    const result = await relinkFromBackup({ backup: BACKUP, dryRun: false }, repos);

    expect(result.matches).toEqual([{ fileId: 'file-lost', linkId: 'link-photo', relativePath: 'photos/bg.webp' }]);
    expect(storyBackground('chat-lost')).toBe('link-photo');
  });

  it('finds nothing to do on a second run', async () => {
    await relinkFromBackup({ backup: BACKUP, dryRun: false }, repos);
    const again = await relinkFromBackup({ backup: BACKUP, dryRun: false }, repos);

    expect(again).toMatchObject({ referenced: 1, matched: 0, unmatched: 1, aliasesWritten: 0, referencesRewritten: 0 });
  });

  // It rewrites references in plain SQL, which no repository announces (S6.P7).
  it('tells the open windows to read everything again, last, and only when it wrote', async () => {
    await relinkFromBackup({ backup: BACKUP, dryRun: true }, repos);
    expect(publishRealtime).not.toHaveBeenCalled();

    jest.mocked(publishRealtime).mockImplementation(() => {
      expect(storyBackground('chat-lost')).toBe('link-store');
      expect(rewriteStoreHeldReferences).toHaveBeenCalled();
    });
    await relinkFromBackup({ backup: BACKUP, dryRun: false }, repos);
    expect(jest.mocked(publishRealtime).mock.calls).toEqual([['all']]);
  });

  it('tells them also when it stopped halfway', async () => {
    jest.mocked(publishRealtime).mockReset();
    mainDb.exec("CREATE TRIGGER no_rewrite BEFORE UPDATE ON chats BEGIN SELECT RAISE(ABORT, 'the disk is full'); END");
    await relinkFromBackup({ backup: BACKUP, dryRun: false }, repos).catch(() => undefined);
    expect(jest.mocked(publishRealtime).mock.calls).toEqual([['all']]);
  });
});
