/**
 * The migration `retarget-file-references-to-links-v1` and then the boot step
 * `settleLegacyFileReferences`, on one real-SQLite fixture (refactor 4.17
 * file identity, Phase 4). The boot step reads and writes the aliases the
 * migration wrote through the real `DocMountLinkAliasesRepository` (UUIDs, the
 * live-link join, `INSERT OR IGNORE`), against the mount-index file the
 * migration opened, and rewrites the main database the migration rewrote.
 *
 *   - a `mount-blob:` row: aliased by the migration, its reference rewritten;
 *   - a disk-keyed row: left by the migration, filed by the boot step (the
 *     store write stands in for the bridge and makes a real link), aliased,
 *     its reference rewritten and its caption and recorded folder moved onto
 *     the link; the row itself is read through the real
 *     `migrations/lib/legacy-file-rows.ts` and never written (refactor 4.17
 *     Phase 11);
 *   - the boot step waits until the migration's ledger row exists.
 */

import path from 'path';
import fs from 'fs';
import os from 'os';
import { randomUUID } from 'crypto';

jest.mock('@/lib/mount-index/store-write-guard', () => jest.requireActual('@/__tests__/helpers/stores-switched-on').storesSwitchedOn());
jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  logger.child = jest.fn(() => logger);
  return { logger };
});
jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}));
jest.mock('../../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../../../migrations/lib/progress', () => ({ reportProgress: jest.fn() }));
jest.mock('../../../../migrations/lib/database-utils', () => {
  const actual = jest.requireActual('../../../../migrations/lib/database-utils');
  const main = () => (global as Record<string, unknown>).__testMainDb;
  return {
    isSQLiteBackend: jest.fn(() => true),
    getSQLiteDatabase: jest.fn(main),
    sqliteTableExists: jest.fn((table: string) => actual.tableExists(main(), table)),
    tableExists: actual.tableExists,
    columnExists: actual.columnExists,
    openMountIndexDbIfPresent: actual.openMountIndexDbIfPresent,
  };
});
jest.mock('../../../../lib/paths', () => ({
  getMountIndexDatabasePath: jest.fn(() => (global as Record<string, unknown>).__testMountIndexPath as string),
  getFilesDir: jest.fn(() => require('path').join(require('os').tmpdir(), 'retarget-then-settle-no-files')),
}));
jest.mock('better-sqlite3', () => require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')));

let flagDone = false;
jest.mock('@/lib/instance-settings', () => ({
  isFileReferenceRetargetDone: jest.fn(async () => flagDone),
  markFileReferenceRetargetDone: jest.fn(async () => { flagDone = true; }),
  isFileReferenceSweepArchiveDone: jest.fn(async () => false),
  markFileReferenceSweepArchiveDone: jest.fn(async () => undefined),
  getGeneralMountPointId: jest.fn(async () => null),
}));
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }));
jest.mock('@/lib/database/repositories/main-db', () => ({
  requireMainDb: jest.fn(() => (global as Record<string, unknown>).__testMainDb),
}));
jest.mock('@/lib/mount-index/reach', () => ({ classifyMountOrThrow: jest.fn() }));
jest.mock('@/lib/file-storage/manager', () => ({ fileStorageManager: { readRawOrThrow: jest.fn() } }));
// The retired rows are read on the server's main connection: the test's.
jest.mock('@/lib/database/backends/sqlite/client', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/client'),
  getRawDatabase: jest.fn(() => (global as Record<string, unknown>).__testMainDb ?? null),
}));
jest.mock('@/lib/file-storage/library-file-writer', () => ({ writeLibraryFileBytes: jest.fn() }));
jest.mock('@/lib/file-storage/user-uploads-bridge', () => ({
  writeUserUploadToMountStore: jest.fn(),
  getUserUploadsStore: jest.fn(async () => ({ mountPointId: (global as Record<string, unknown>).__uploads, mountPointName: 'Quilltap Uploads' })),
}));
jest.mock('@/lib/files/thumbnail-utils', () => ({ canGenerateThumbnail: jest.fn(), cleanupThumbnails: jest.fn() }));
jest.mock('@/lib/mount-index/normalize-blob-image', () => ({
  transcodeBlobForStore: jest.fn(async () => ({ sha256: 'f'.repeat(64) })),
}));

import { retargetFileReferencesToLinksMigration as migration } from '../../../../migrations/scripts/retarget-file-references-to-links-v1';
import { settleLegacyFileReferences } from '@/lib/startup/settle-legacy-file-references';
import { DocMountLinkAliasesRepository } from '@/lib/database/repositories/doc-mount-link-aliases.repository';
import { DocMountLinkMetaRepository } from '@/lib/database/repositories/doc-mount-link-meta.repository';
import { getRepositories } from '@/lib/repositories/factory';
import { fileStorageManager } from '@/lib/file-storage/manager';
import { writeLibraryFileBytes } from '@/lib/file-storage/library-file-writer';
import { registerTextCodecFunction } from '../../../../lib/database/backends/sqlite/text-codec-function';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const UPLOADS = randomUUID();
const STORED_ROW = randomUUID();
const DISK_ROW = randomUUID();
const STORED_LINK = randomUUID();
const CONTENT = randomUUID();
const BLOB = randomUUID();

let tmpDir: string;
let mainDb: any;
let mountDb: any;

function keyed(db: any) {
  const pepper = process.env.ENCRYPTION_MASTER_PEPPER;
  if (pepper) db.pragma(`key = "x'${Buffer.from(pepper, 'base64').toString('hex')}'"`);
  return db;
}

beforeEach(() => {
  jest.clearAllMocks();
  flagDone = false;
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'retarget-then-settle-'));
  const mountPath = path.join(tmpDir, 'quilltap-mount-index.db');

  mainDb = new Database(':memory:');
  registerTextCodecFunction(mainDb);
  mainDb.exec(`
    CREATE TABLE "files" (
      "id" TEXT PRIMARY KEY, "originalFilename" TEXT NOT NULL, "mimeType" TEXT, "category" TEXT NOT NULL DEFAULT 'IMAGE',
      "source" TEXT NOT NULL DEFAULT 'UPLOADED', "storageKey" TEXT, "mountLinkId" TEXT, "projectId" TEXT, "folderPath" TEXT,
      "fileStatus" TEXT DEFAULT 'ok', "description" TEXT, "size" INTEGER, "sha256" TEXT, "createdAt" TEXT NOT NULL
    );
    CREATE TABLE "characters" ("id" TEXT PRIMARY KEY, "defaultImageId" TEXT, "avatarOverrides" TEXT DEFAULT '[]', "archivedAvatarFileId" TEXT);
    CREATE TABLE "chats" ("id" TEXT PRIMARY KEY, "characterAvatars" TEXT, "storyBackgroundImageId" TEXT);
  `);
  const now = new Date().toISOString();
  mainDb.prepare(`INSERT INTO files (id, originalFilename, mimeType, storageKey, size, sha256, createdAt) VALUES (?, 'portrait.webp', 'image/webp', ?, 5, ?, ?)`)
    .run(STORED_ROW, `mount-blob:${UPLOADS}:${BLOB}`, 'a'.repeat(64), now);
  // A project-less backdrop, captioned, loose under files/.
  mainDb.prepare(`INSERT INTO files (id, originalFilename, mimeType, source, storageKey, folderPath, description, size, sha256, createdAt)
                  VALUES (?, 'scan.png', 'image/png', 'GENERATED', ?, '/story-backgrounds/', 'a lighthouse at dusk', 10, ?, ?)`)
    .run(DISK_ROW, `${DISK_ROW}/scan.png`, 'c'.repeat(64), now);
  mainDb.prepare('INSERT INTO characters (id, defaultImageId) VALUES (?, ?)').run(randomUUID(), STORED_ROW);
  mainDb.prepare('INSERT INTO chats (id, storyBackgroundImageId) VALUES (?, ?)').run('chat-1', DISK_ROW);

  mountDb = keyed(new Database(mountPath));
  mountDb.exec(`
    CREATE TABLE "doc_mount_files" ("id" TEXT PRIMARY KEY, "sha256" TEXT);
    CREATE TABLE "doc_mount_blobs" ("id" TEXT PRIMARY KEY, "fileId" TEXT NOT NULL, "sha256" TEXT, "sizeBytes" INTEGER, "storedMimeType" TEXT);
    CREATE TABLE "doc_mount_file_links" (
      "id" TEXT PRIMARY KEY, "fileId" TEXT NOT NULL, "mountPointId" TEXT NOT NULL, "relativePath" TEXT NOT NULL,
      "fileName" TEXT NOT NULL, "originalFileName" TEXT, "createdAt" TEXT NOT NULL, "description" TEXT
    );
  `);
  mountDb.prepare('INSERT INTO doc_mount_files VALUES (?, ?)').run(CONTENT, 'a'.repeat(64));
  mountDb.prepare('INSERT INTO doc_mount_blobs VALUES (?, ?, ?, ?, ?)').run(BLOB, CONTENT, 'a'.repeat(64), 5, 'image/webp');
  mountDb.prepare('INSERT INTO doc_mount_file_links VALUES (?, ?, ?, ?, ?, ?, ?, NULL)')
    .run(STORED_LINK, CONTENT, UPLOADS, 'images/portrait.webp', 'portrait.webp', 'portrait.webp', now);

  const globals = global as Record<string, unknown>;
  globals.__testMainDb = mainDb;
  globals.__testMountIndexPath = mountPath;
  globals.__uploads = UPLOADS;
  globals.__quilltapMountIndexDatabase = mountDb;
  globals.__quilltapMountIndexDegraded = false;

  // The boot step's repositories: the real alias repository over the
  // migration's mount index; the rest read the same two databases.
  jest.mocked(getRepositories).mockReturnValue({
    docMountLinkAliases: new DocMountLinkAliasesRepository(),
    docMountLinkMeta: new DocMountLinkMetaRepository(),
    docMountFileLinks: {
      findByIdWithContent: jest.fn(async (id: string) => mountDb.prepare('SELECT * FROM doc_mount_file_links WHERE id = ?').get(id) ?? null),
      update: jest.fn(async (id: string, patch: { description?: string }) => {
        mountDb.prepare('UPDATE doc_mount_file_links SET "description" = ? WHERE id = ?').run(patch.description ?? null, id);
        return mountDb.prepare('SELECT * FROM doc_mount_file_links WHERE id = ?').get(id) ?? null;
      }),
      findInStoreBySha256: jest.fn(async (mountPointId: string, hashes: string[]) =>
        mountDb.prepare(
          `SELECT l.* FROM doc_mount_file_links l JOIN doc_mount_files f ON f.id = l.fileId WHERE l.mountPointId = ? AND f.sha256 IN (${hashes.map(() => '?').join(',')})`,
        ).all(mountPointId, ...hashes)),
    },
    docMountBlobs: {
      findByFileId: jest.fn(async (fileId: string) => mountDb.prepare('SELECT * FROM doc_mount_blobs WHERE fileId = ?').get(fileId) ?? null),
    },
    projects: { readEveryRaw: jest.fn(async () => ({ rows: [], skipped: [] })), readEvery: jest.fn(async () => ({ rows: [], skipped: [] })) },
    docMountPoints: { readEvery: jest.fn(async () => ({ rows: [], skipped: [] })) },
  } as never);

  jest.mocked(fileStorageManager.readRawOrThrow).mockImplementation(async (key: string) =>
    (key === `${DISK_ROW}/scan.png` ? Buffer.from('scan bytes') : null));
  // The bridge's write, made real: a content row, its blob and a link in Uploads.
  jest.mocked(writeLibraryFileBytes).mockImplementation(async () => {
    const [content, blob, link] = [randomUUID(), randomUUID(), randomUUID()];
    mountDb.prepare('INSERT INTO doc_mount_files VALUES (?, ?)').run(content, 'b'.repeat(64));
    mountDb.prepare('INSERT INTO doc_mount_blobs VALUES (?, ?, ?, ?, ?)').run(blob, content, 'b'.repeat(64), 9, 'image/webp');
    mountDb.prepare('INSERT INTO doc_mount_file_links VALUES (?, ?, ?, ?, ?, ?, ?, NULL)')
      .run(link, content, UPLOADS, 'recovered/scan.webp', 'scan.webp', 'scan.png', new Date().toISOString());
    return { storageKey: `mount-blob:${UPLOADS}:${blob}`, storedMimeType: 'image/webp', sizeBytes: 9, sha256: 'b'.repeat(64), linkId: link };
  });
});

afterEach(() => {
  const globals = global as Record<string, unknown>;
  globals.__quilltapMountIndexDatabase = undefined;
  mainDb?.close();
  mountDb?.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function recordMigration() {
  mainDb.exec(`CREATE TABLE IF NOT EXISTS migrations_state (id TEXT PRIMARY KEY, completedAt TEXT NOT NULL, quilltapVersion TEXT NOT NULL, itemsAffected INTEGER, message TEXT)`);
  mainDb.prepare(`INSERT INTO migrations_state VALUES (?, ?, '4.17.0', 0, '')`).run(migration.id, new Date().toISOString());
}

describe('the migration, then the boot step', () => {
  it('the boot step waits for the migration\'s ledger row, then finishes what it left', async () => {
    expect((await migration.run()).success).toBe(true);
    expect(mainDb.prepare('SELECT defaultImageId FROM characters').get()).toEqual({ defaultImageId: STORED_LINK });
    // The disk-keyed row is the boot step's.
    expect(mainDb.prepare('SELECT storyBackgroundImageId FROM chats').get()).toEqual({ storyBackgroundImageId: DISK_ROW });

    const waiting = await settleLegacyFileReferences();
    expect(waiting).toMatchObject({ waitingForMigration: true, done: false });
    expect(writeLibraryFileBytes).not.toHaveBeenCalled();

    recordMigration();
    const result = await settleLegacyFileReferences();

    expect(result).toMatchObject({ filed: 1, errors: 0, done: true });
    const aliases = await new DocMountLinkAliasesRepository().findAllWithLiveLink();
    const byRow = Object.fromEntries(aliases.map(a => [a.legacyFileId, a]));
    expect(byRow[STORED_ROW]).toMatchObject({ linkId: STORED_LINK, matchedBy: 'inferred' });
    const filedLink = byRow[DISK_ROW].linkId;
    expect(byRow[DISK_ROW].matchedBy).toBe('recorded');
    expect(mainDb.prepare('SELECT storyBackgroundImageId FROM chats').get()).toEqual({ storyBackgroundImageId: filedLink });
    // The row is read, never written: the alias is the memo.
    expect(mainDb.prepare('SELECT storageKey, mountLinkId FROM files WHERE id = ?').get(DISK_ROW))
      .toEqual({ storageKey: `${DISK_ROW}/scan.png`, mountLinkId: null });
    // The facts only the row held are on the link: its caption, and the folder
    // a file re-filed under recovered/ was filed under.
    expect(mountDb.prepare('SELECT description FROM doc_mount_file_links WHERE id = ?').get(filedLink))
      .toEqual({ description: 'a lighthouse at dusk' });
    const meta = (await new DocMountLinkMetaRepository().findByLinkIds([filedLink])).get(filedLink);
    expect(meta).toMatchObject({ source: 'GENERATED', refiledFromFolder: '/story-backgrounds/' });
    // The migration's row stays as it was: a match is never written into mountLinkId.
    expect(mainDb.prepare('SELECT mountLinkId FROM files WHERE id = ?').get(STORED_ROW)).toEqual({ mountLinkId: null });
    expect(flagDone).toBe(true);
  });
});
