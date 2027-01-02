/**
 * The start-up filing's archive pass (#721) and the `files` table's drop, on
 * real SQLite and a real `files/` directory: `settleLegacyFileReferences`
 * reads the retired rows through the real `migrations/lib/legacy-file-rows.ts`
 * and records its markers in the main database's `instance_settings`, where
 * `drop-files-table-v1`'s accounting (`accountFileRows`) reads them.
 *
 *   - a row in an older writer's format (a lower-case category, an old source
 *     word, a space-separated timestamp, a tag that is not an id) whose bytes
 *     a 4.4 sweep archived is repaired by the #740 rule, filed, and no longer
 *     holds the drop;
 *   - a row that does not parse even repaired holds the drop only until the
 *     archive pass is recorded (`fileReferenceSweepArchive: "done"`);
 *   - a recovered file the user deletes stays deleted at the next start, and
 *     the drop no longer waits on it;
 *   - a finished step reopened for its archive pass files only the archived
 *     rows, never an ordinary file the user deleted;
 *   - a new instance (no `files` table) records both markers at once.
 *
 * Guards: lib/startup/settle-legacy-file-references.ts,
 * migrations/lib/legacy-file-rows.ts, migrations/lib/file-row-facts-sql.ts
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
jest.mock('../../../../lib/paths', () => ({
  ...jest.requireActual('../../../../lib/paths'),
  getFilesDir: jest.fn(() => (global as Record<string, unknown>).__testFilesDir as string),
}));
jest.mock('better-sqlite3', () => require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')));

// The two markers, kept where `accountFileRows` reads them: the main database.
jest.mock('@/lib/instance-settings', () => {
  const db = () => (global as Record<string, any>).__testMainDb;
  const isDone = (key: string) =>
    (db().prepare('SELECT value FROM instance_settings WHERE key = ?').get(key) as { value: string } | undefined)?.value === '"done"';
  const markDone = (key: string) =>
    db().prepare('INSERT OR REPLACE INTO instance_settings (key, value) VALUES (?, ?)').run(key, '"done"');
  return {
    isFileReferenceRetargetDone: jest.fn(async () => isDone('fileReferenceRetarget')),
    markFileReferenceRetargetDone: jest.fn(async () => { markDone('fileReferenceRetarget'); }),
    isFileReferenceSweepArchiveDone: jest.fn(async () => isDone('fileReferenceSweepArchive')),
    markFileReferenceSweepArchiveDone: jest.fn(async () => { markDone('fileReferenceSweepArchive'); }),
    getGeneralMountPointId: jest.fn(async () => null),
  };
});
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

import { noteDataChange } from '@/lib/instance-settings/data-changes';
import { settleLegacyFileReferences, RETARGET_MIGRATION_ID } from '@/lib/startup/settle-legacy-file-references';
import { DocMountLinkAliasesRepository } from '@/lib/database/repositories/doc-mount-link-aliases.repository';
import { DocMountLinkMetaRepository } from '@/lib/database/repositories/doc-mount-link-meta.repository';
import { getRepositories } from '@/lib/repositories/factory';
import { fileStorageManager } from '@/lib/file-storage/manager';
import { writeLibraryFileBytes } from '@/lib/file-storage/library-file-writer';
import { accountFileRows } from '../../../../migrations/lib/file-row-facts-sql';
import { readLegacyFileRows } from '../../../../migrations/lib/legacy-file-rows';
import { registerTextCodecFunction } from '../../../../lib/database/backends/sqlite/text-codec-function';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const UPLOADS = randomUUID();
/** A row whose `_general/` key is empty: a 4.4 sweep archived its bytes. */
const ARCHIVED_ROW = randomUUID();
const ARCHIVED_KEY = '_general/uploads/harbour-chart.png';
const ARCHIVE_COPY = '_general/_uploads_archive/uploads/harbour-chart.png';
/** An ordinary disk-keyed row whose bytes are at its key. */
const ORDINARY_ROW = randomUUID();
const ORDINARY_KEY = `${ORDINARY_ROW}/lamp.png`;

let tmpDir: string;
let filesDir: string;
let mainDb: any;
let mountDb: any;

function keyed(db: any) {
  const pepper = process.env.ENCRYPTION_MASTER_PEPPER;
  if (pepper) db.pragma(`key = "x'${Buffer.from(pepper, 'base64').toString('hex')}'"`);
  return db;
}

function seedRow(id: string, overrides: Record<string, unknown>) {
  const row: Record<string, unknown> = {
    id, originalFilename: 'file.png', mimeType: 'image/png', category: 'IMAGE', source: 'UPLOADED',
    storageKey: null, projectId: null, folderPath: '/', fileStatus: 'ok', size: 3, sha256: 'c'.repeat(64),
    tags: '[]', linkedTo: '[]', createdAt: '2025-03-01T09:00:00.000Z', updatedAt: '2025-03-01T09:00:00.000Z',
    ...overrides,
  };
  const cols = Object.keys(row);
  mainDb.prepare(`INSERT INTO files (${cols.map(c => `"${c}"`).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
    .run(...cols.map(c => row[c]));
}

function putFile(relative: string, bytes: string) {
  fs.mkdirSync(path.dirname(path.join(filesDir, relative)), { recursive: true });
  fs.writeFileSync(path.join(filesDir, relative), bytes);
}

function markDone(key: string) {
  mainDb.prepare('INSERT OR REPLACE INTO instance_settings (key, value) VALUES (?, ?)').run(key, '"done"');
}

function marker(key: string): string | null {
  return (mainDb.prepare('SELECT value FROM instance_settings WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? null;
}

/** What holds the drop now. */
function unaccounted() {
  return accountFileRows(mainDb, mountDb, filesDir);
}

/** The live link a row's alias names, or undefined. */
async function linkOf(rowId: string): Promise<string | undefined> {
  return (await new DocMountLinkAliasesRepository().findAllWithLiveLink()).find(a => a.legacyFileId === rowId)?.linkId;
}

/** The user deletes a stored file: its link and the link's aliases go (`removeLinksWithCounts`). */
function userDeletes(linkId: string) {
  mountDb.prepare('DELETE FROM doc_mount_link_aliases WHERE "linkId" = ?').run(linkId);
  mountDb.prepare('DELETE FROM doc_mount_file_links WHERE id = ?').run(linkId);
}

beforeEach(() => {
  jest.clearAllMocks();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'settle-sweep-archive-'));
  filesDir = path.join(tmpDir, 'files');
  fs.mkdirSync(filesDir, { recursive: true });
  const mountPath = path.join(tmpDir, 'quilltap-mount-index.db');

  mainDb = new Database(':memory:');
  registerTextCodecFunction(mainDb);
  mainDb.exec(`
    CREATE TABLE "files" (
      "id" TEXT PRIMARY KEY, "originalFilename" TEXT NOT NULL, "mimeType" TEXT, "category" TEXT NOT NULL,
      "source" TEXT NOT NULL, "storageKey" TEXT, "mountLinkId" TEXT, "projectId" TEXT, "folderPath" TEXT,
      "fileStatus" TEXT, "description" TEXT, "size" INTEGER, "sha256" TEXT,
      "tags" TEXT DEFAULT '[]', "linkedTo" TEXT DEFAULT '[]', "createdAt" TEXT NOT NULL, "updatedAt" TEXT
    );
    CREATE TABLE "instance_settings" ("key" TEXT PRIMARY KEY, "value" TEXT);
    CREATE TABLE "characters" ("id" TEXT PRIMARY KEY, "defaultImageId" TEXT);
    CREATE TABLE "chats" ("id" TEXT PRIMARY KEY, "storyBackgroundImageId" TEXT);
    CREATE TABLE migrations_state (id TEXT PRIMARY KEY, completedAt TEXT NOT NULL, quilltapVersion TEXT NOT NULL, itemsAffected INTEGER, message TEXT);
  `);
  mainDb.prepare(`INSERT INTO migrations_state VALUES (?, ?, '4.17.0', 0, '')`).run(RETARGET_MIGRATION_ID, new Date().toISOString());

  mountDb = keyed(new Database(mountPath));
  mountDb.exec(`
    CREATE TABLE "doc_mount_files" ("id" TEXT PRIMARY KEY, "sha256" TEXT);
    CREATE TABLE "doc_mount_blobs" ("id" TEXT PRIMARY KEY, "fileId" TEXT NOT NULL, "sha256" TEXT, "sizeBytes" INTEGER, "storedMimeType" TEXT);
    CREATE TABLE "doc_mount_file_links" (
      "id" TEXT PRIMARY KEY, "fileId" TEXT NOT NULL, "mountPointId" TEXT NOT NULL, "relativePath" TEXT NOT NULL,
      "fileName" TEXT NOT NULL, "originalFileName" TEXT, "createdAt" TEXT NOT NULL, "description" TEXT
    );
  `);

  const globals = global as Record<string, unknown>;
  globals.__testMainDb = mainDb;
  globals.__testFilesDir = filesDir;
  globals.__uploads = UPLOADS;
  globals.__quilltapMountIndexDatabase = mountDb;
  globals.__quilltapMountIndexDegraded = false;

  jest.mocked(getRepositories).mockReturnValue({
    docMountLinkAliases: new DocMountLinkAliasesRepository(),
    docMountLinkMeta: new DocMountLinkMetaRepository(),
    docMountFileLinks: {
      findByIdWithContent: jest.fn(async (id: string) => mountDb.prepare('SELECT * FROM doc_mount_file_links WHERE id = ?').get(id) ?? null),
      update: jest.fn(async (id: string, patch: { description?: string }) => {
        mountDb.prepare('UPDATE doc_mount_file_links SET "description" = ? WHERE id = ?').run(patch.description ?? null, id);
        return mountDb.prepare('SELECT * FROM doc_mount_file_links WHERE id = ?').get(id) ?? null;
      }),
      // No store already holds these bytes: every filing writes.
      findInStoreBySha256: jest.fn(async () => []),
    },
    docMountBlobs: {
      findByFileId: jest.fn(async (fileId: string) => mountDb.prepare('SELECT * FROM doc_mount_blobs WHERE fileId = ?').get(fileId) ?? null),
    },
    projects: { readEveryRaw: jest.fn(async () => ({ rows: [], skipped: [] })), readEvery: jest.fn(async () => ({ rows: [], skipped: [] })) },
    docMountPoints: { readEvery: jest.fn(async () => ({ rows: [], skipped: [] })) },
  } as never);

  // Bytes are read from the test's files/ directory; an empty key reads as absent.
  jest.mocked(fileStorageManager.readRawOrThrow).mockImplementation(async (key: string) => {
    const full = path.join(filesDir, key);
    return fs.existsSync(full) ? fs.readFileSync(full) : null;
  });
  // The bridge's write, made real: a content row, its blob and a link in Uploads.
  jest.mocked(writeLibraryFileBytes).mockImplementation(async (input: { filename: string }) => {
    const [content, blob, link] = [randomUUID(), randomUUID(), randomUUID()];
    mountDb.prepare('INSERT INTO doc_mount_files VALUES (?, ?)').run(content, 'b'.repeat(64));
    mountDb.prepare('INSERT INTO doc_mount_blobs VALUES (?, ?, ?, ?, ?)').run(blob, content, 'b'.repeat(64), 9, 'image/webp');
    mountDb.prepare('INSERT INTO doc_mount_file_links VALUES (?, ?, ?, ?, ?, ?, ?, NULL)')
      .run(link, content, UPLOADS, `recovered/${input.filename}`, input.filename, input.filename, new Date().toISOString());
    return { storageKey: `mount-blob:${UPLOADS}:${blob}`, storedMimeType: 'image/webp', sizeBytes: 9, sha256: 'b'.repeat(64), linkId: link };
  });

  // The archived row's bytes are in the sweep's safety net, not at its key.
  putFile(ARCHIVE_COPY, 'chart bytes');
});

afterEach(() => {
  const globals = global as Record<string, unknown>;
  globals.__quilltapMountIndexDatabase = undefined;
  mainDb?.close();
  mountDb?.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('the start-up filing\'s archive pass and the files table\'s drop (#721)', () => {
  it('files an older writer\'s row whose bytes a sweep archived, and the drop no longer waits', async () => {
    // A 4.19 instance: the filing finished before the archives were read.
    markDone('fileReferenceRetarget');
    seedRow(ARCHIVED_ROW, {
      storageKey: ARCHIVED_KEY, originalFilename: 'harbour-chart.png',
      category: 'image', source: 'upload', createdAt: '2025-03-01 09:00:00', updatedAt: '2025-03-01 09:00:00',
      tags: '["favourite"]',
    });
    expect(unaccounted()).toMatchObject({ unaccounted: 1, reasons: expect.objectContaining({ sweepArchivedNotYetFiled: 1 }) });

    const result = await settleLegacyFileReferences();

    expect(result).toMatchObject({ alreadyDone: false, recoveredFromArchive: 1, errors: 0, done: true });
    expect(writeLibraryFileBytes).toHaveBeenCalledWith(expect.objectContaining({ filename: 'harbour-chart.png', content: Buffer.from('chart bytes') }));
    const linkId = await linkOf(ARCHIVED_ROW);
    expect(linkId).toBeDefined();
    // The link's meta is the repaired values.
    const meta = (await new DocMountLinkMetaRepository().findByLinkIds([linkId!])).get(linkId!);
    expect(meta).toMatchObject({ category: 'IMAGE', source: 'UPLOADED', tags: [] });
    expect(unaccounted().unaccounted).toBe(0);
    expect(marker('fileReferenceSweepArchive')).toBe('"done"');
    expect(readLegacyFileRows(mainDb)).toMatchObject({ repaired: 1, malformed: 0 });
  });

  it('a row that does not parse even repaired holds the drop only until the archive pass is recorded', async () => {
    markDone('fileReferenceRetarget');
    // An id that is not one: no repair makes it a retired row.
    seedRow('not-an-id', { storageKey: ARCHIVED_KEY, originalFilename: 'harbour-chart.png' });
    expect(readLegacyFileRows(mainDb)).toMatchObject({ rows: [], malformed: 1 });
    expect(unaccounted().unaccounted).toBe(1);

    const result = await settleLegacyFileReferences();

    expect(result).toMatchObject({ alreadyDone: true });
    expect(writeLibraryFileBytes).not.toHaveBeenCalled();
    expect(unaccounted().unaccounted).toBe(0);
    expect(marker('fileReferenceSweepArchive')).toBe('"done"');
    // Its bytes stay in the archive.
    expect(fs.existsSync(path.join(filesDir, ARCHIVE_COPY))).toBe(true);
  });

  it('a recovered file the user deletes stays deleted at the next start, and the drop no longer waits', async () => {
    // An instance upgraded straight from before 4.17: the filing has never run.
    seedRow(ARCHIVED_ROW, { storageKey: ARCHIVED_KEY, originalFilename: 'harbour-chart.png' });
    seedRow(ORDINARY_ROW, { storageKey: ORDINARY_KEY, originalFilename: 'lamp.png' });
    putFile(ORDINARY_KEY, 'lamp bytes');

    const first = await settleLegacyFileReferences();
    expect(first).toMatchObject({ filed: 2, recoveredFromArchive: 1, errors: 0, done: true });

    // During that session the user deletes both recovered files.
    userDeletes((await linkOf(ARCHIVED_ROW))!);
    userDeletes((await linkOf(ORDINARY_ROW))!);
    jest.mocked(writeLibraryFileBytes).mockClear();

    // The next start: the drop runs first, then the filing.
    expect(unaccounted().unaccounted).toBe(0);
    const second = await settleLegacyFileReferences();

    expect(second).toMatchObject({ alreadyDone: true });
    expect(writeLibraryFileBytes).not.toHaveBeenCalled();
    expect(await linkOf(ARCHIVED_ROW)).toBeUndefined();
    expect(await linkOf(ORDINARY_ROW)).toBeUndefined();
    expect(marker('fileReferenceRetarget')).toBe('"done"');
    expect(marker('fileReferenceSweepArchive')).toBe('"done"');
  });

  it('a finished step reopened for its archive pass files only the archived rows, never an ordinary file the user deleted', async () => {
    // A 4.19 instance: the filing finished and filed the ordinary row, and the
    // user deleted that file since; its loose original is still at its key.
    markDone('fileReferenceRetarget');
    seedRow(ARCHIVED_ROW, { storageKey: ARCHIVED_KEY, originalFilename: 'harbour-chart.png' });
    seedRow(ORDINARY_ROW, { storageKey: ORDINARY_KEY, originalFilename: 'lamp.png' });
    putFile(ORDINARY_KEY, 'lamp bytes');

    const result = await settleLegacyFileReferences();

    expect(result).toMatchObject({ alreadyDone: false, filed: 1, recoveredFromArchive: 1, errors: 0, done: true });
    expect(writeLibraryFileBytes).toHaveBeenCalledTimes(1);
    expect(writeLibraryFileBytes).toHaveBeenCalledWith(expect.objectContaining({ filename: 'harbour-chart.png' }));
    expect(await linkOf(ORDINARY_ROW)).toBeUndefined();
    expect(unaccounted().unaccounted).toBe(0);
    expect(marker('fileReferenceSweepArchive')).toBe('"done"');

    jest.mocked(writeLibraryFileBytes).mockClear();
    expect(await settleLegacyFileReferences()).toMatchObject({ alreadyDone: true });
    expect(writeLibraryFileBytes).not.toHaveBeenCalled();
  });

  it('a new instance with no files table records both markers on its first pass', async () => {
    mainDb.exec('DROP TABLE "files"');

    expect(await settleLegacyFileReferences()).toMatchObject({ filed: 0, errors: 0, done: true });
    expect(marker('fileReferenceRetarget')).toBe('"done"');
    expect(marker('fileReferenceSweepArchive')).toBe('"done"');
    expect(await settleLegacyFileReferences()).toMatchObject({ alreadyDone: true });
  });

  it('a pass during which a restore replaced the data records neither marker (S15.P3)', async () => {
    seedRow(ORDINARY_ROW, { storageKey: ORDINARY_KEY, originalFilename: 'lamp.png' });
    putFile(ORDINARY_KEY, 'lamp bytes');
    const write = jest.mocked(writeLibraryFileBytes).getMockImplementation()!;
    jest.mocked(writeLibraryFileBytes).mockImplementationOnce((...args) => { noteDataChange(); return write(...args); });

    expect(await settleLegacyFileReferences()).toMatchObject({ errors: 0, done: false });
    expect(writeLibraryFileBytes).toHaveBeenCalledTimes(1);
    expect(marker('fileReferenceRetarget')).toBeNull();
    expect(marker('fileReferenceSweepArchive')).toBeNull();

    expect(await settleLegacyFileReferences()).toMatchObject({ done: true });
  });
});
