/**
 * Refactor 4.17 Phase 11 (file identity spec §6 item 11, §8 decision 19, the
 * owner's decisions of 2026-12-13): `move-file-row-facts-onto-links-v1` moves
 * what a `files` row still knew onto its link (caption, project subject,
 * re-filed folder) and gives each `ARCHIVE` row's bundle its sidecar;
 * `drop-files-table-v1` drops the table only once every row is accounted for,
 * and waits (`skipMeansNotYet`) while one is not.
 *
 * Real SQLite: a main database and an encrypted mount-index file, as the
 * migrations open them, and a real `files/` directory.
 *
 * Guards:
 *   - migrations/scripts/move-file-row-facts-onto-links-v1.ts
 *   - migrations/scripts/drop-files-table-v1.ts
 *   - migrations/lib/file-row-facts-sql.ts
 *   - lib/files/file-row-facts.ts
 */

import path from 'path';
import fs from 'fs';
import os from 'os';

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  logger.child = jest.fn(() => logger);
  return { logger };
});

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/progress', () => ({
  reportProgress: jest.fn(),
}));

jest.mock('../../../migrations/lib/database-utils', () => {
  const actual = jest.requireActual('../../../migrations/lib/database-utils');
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

jest.mock('../../../lib/paths', () => ({
  getMountIndexDatabasePath: jest.fn(() => (global as Record<string, unknown>).__testMountIndexPath as string),
  getFilesDir: jest.fn(() => (global as Record<string, unknown>).__testFilesDir as string),
}));

jest.mock('better-sqlite3', () => require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')));

import { moveFileRowFactsOntoLinksMigration as moveFacts } from '../../../migrations/scripts/move-file-row-facts-onto-links-v1';
import { dropFilesTableMigration as dropTable } from '../../../migrations/scripts/drop-files-table-v1';
import { logger as migrationLogger } from '../../../migrations/lib/logger';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SHA = 'a'.repeat(64);

const LINK_UNCAPTIONED = id(1);
const LINK_CAPTIONED = id(2);
const LINK_RECOVERED = id(3);
const LINK_GONE = id(9);
const PROJECT = id(50);
const ROW_CAPTION = id(101);
const ROW_KEEP_CAPTION = id(102);
const ROW_RECOVERED = id(103);
const ROW_ARCHIVE = id(104);
const ROW_LOOSE = id(105);
const ROW_DEAD_LINK = id(106);
const ROW_BACKUP = id(107);
const ROW_NO_BYTES = id(108);

let tmpDir: string;
let filesDir: string;
let mainDb: any;
let mountDb: any;

const at = (minute: number): string => new Date(Date.UTC(2026, 5, 1, 12, minute)).toISOString();

function makeMainDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE "files" (
      "id" TEXT PRIMARY KEY, "userId" TEXT, "sha256" TEXT NOT NULL, "originalFilename" TEXT NOT NULL,
      "mimeType" TEXT NOT NULL, "size" INTEGER NOT NULL, "category" TEXT NOT NULL, "source" TEXT NOT NULL,
      "description" TEXT, "projectId" TEXT, "folderPath" TEXT, "storageKey" TEXT, "mountLinkId" TEXT,
      "fileStatus" TEXT, "tags" TEXT DEFAULT '[]', "linkedTo" TEXT DEFAULT '[]',
      "createdAt" TEXT NOT NULL, "updatedAt" TEXT NOT NULL
    );
    CREATE TABLE "instance_settings" ("key" TEXT PRIMARY KEY, "value" TEXT);
  `);
  return db;
}

function makeMountDb(file: string) {
  const db = new Database(file);
  const pepper = process.env.ENCRYPTION_MASTER_PEPPER;
  if (pepper) db.pragma(`key = "x'${Buffer.from(pepper, 'base64').toString('hex')}'"`);
  db.exec(`
    CREATE TABLE "doc_mount_file_links" (
      "id" TEXT PRIMARY KEY, "fileId" TEXT NOT NULL, "mountPointId" TEXT NOT NULL, "relativePath" TEXT NOT NULL,
      "fileName" TEXT NOT NULL, "description" TEXT NOT NULL DEFAULT '', "descriptionUpdatedAt" TEXT,
      "createdAt" TEXT NOT NULL
    );
    CREATE TABLE "doc_mount_link_aliases" (
      "legacyFileId" TEXT PRIMARY KEY, "linkId" TEXT NOT NULL, "matchedBy" TEXT NOT NULL, "createdAt" TEXT NOT NULL
    );
    CREATE TABLE "doc_mount_link_meta" (
      "linkId" TEXT PRIMARY KEY, "category" TEXT NOT NULL, "source" TEXT NOT NULL, "width" INTEGER, "height" INTEGER,
      "generationPrompt" TEXT, "generationModel" TEXT, "generationRevisedPrompt" TEXT, "generationKey" TEXT,
      "generationModeration" TEXT, "tags" TEXT NOT NULL DEFAULT '[]', "createdAt" TEXT NOT NULL, "updatedAt" TEXT NOT NULL
    );
  `);
  return db;
}

function seedLink(linkId: string, relativePath: string, description = '') {
  mountDb
    .prepare('INSERT INTO doc_mount_file_links (id, fileId, mountPointId, relativePath, fileName, description, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(linkId, `content-${linkId}`, 'mp-uploads', relativePath, path.posix.basename(relativePath), description, at(0));
  mountDb
    .prepare(`INSERT INTO doc_mount_link_meta (linkId, category, source, tags, createdAt, updatedAt) VALUES (?, 'IMAGE', 'UPLOADED', '[]', ?, ?)`)
    .run(linkId, at(0), at(0));
}

interface RowSeed {
  category?: string;
  description?: string | null;
  projectId?: string | null;
  folderPath?: string | null;
  storageKey?: string | null;
  mountLinkId?: string | null;
  createdAt: string;
}

function seedRow(fileId: string, seed: RowSeed) {
  mainDb
    .prepare(
      `INSERT INTO files (id, sha256, originalFilename, mimeType, size, category, source, description, projectId,
         folderPath, storageKey, mountLinkId, fileStatus, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, 'UPLOADED', ?, ?, ?, ?, ?, 'ok', ?, ?)`,
    )
    .run(
      fileId, SHA, `${fileId}.webp`, 'image/webp', 42, seed.category ?? 'IMAGE', seed.description ?? null,
      seed.projectId ?? null, seed.folderPath ?? null,
      seed.storageKey === undefined ? 'mount-blob:mp-uploads:blob' : seed.storageKey,
      seed.mountLinkId ?? null, seed.createdAt, seed.createdAt,
    );
}

function seedFixture() {
  seedLink(LINK_UNCAPTIONED, 'chat/dusk.webp');
  seedLink(LINK_CAPTIONED, 'chat/noon.webp', 'already said');
  seedLink(LINK_RECOVERED, 'recovered/backdrop.webp');

  seedRow(ROW_CAPTION, { description: 'a lighthouse at dusk', projectId: PROJECT, mountLinkId: LINK_UNCAPTIONED, createdAt: at(1) });
  seedRow(ROW_KEEP_CAPTION, { description: 'row caption', createdAt: at(2) });
  mountDb.prepare(`INSERT INTO doc_mount_link_aliases VALUES (?, ?, 'inferred', ?)`).run(ROW_KEEP_CAPTION, LINK_CAPTIONED, at(0));
  seedRow(ROW_RECOVERED, { folderPath: '/story-backgrounds/', storageKey: 'loose/backdrop.png', createdAt: at(3) });
  mountDb.prepare(`INSERT INTO doc_mount_link_aliases VALUES (?, ?, 'recorded', ?)`).run(ROW_RECOVERED, LINK_RECOVERED, at(0));

  // An archive bundle on disk with no sidecar yet.
  seedRow(ROW_ARCHIVE, { category: 'ARCHIVE', storageKey: `${ROW_ARCHIVE}/character-archive.qtap`, folderPath: '/archives', createdAt: at(4) });
  fs.mkdirSync(path.join(filesDir, ROW_ARCHIVE), { recursive: true });
  fs.writeFileSync(path.join(filesDir, ROW_ARCHIVE, 'character-archive.qtap'), Buffer.alloc(42, 7));

  // A row whose recorded link is gone (a pruned vault a rehydrate brings back).
  seedRow(ROW_DEAD_LINK, { mountLinkId: LINK_GONE, createdAt: at(5) });
  seedRow(ROW_BACKUP, { category: 'BACKUP', storageKey: 'backups/old.zip', folderPath: '/backups', createdAt: at(6) });
  seedRow(ROW_NO_BYTES, { storageKey: 'gone/nothing.png', createdAt: at(7) });
}

/** A loose pre-4.17 file the start-up filing has not reached. */
function seedLooseFile() {
  seedRow(ROW_LOOSE, { storageKey: 'loose/forgotten.png', createdAt: at(8) });
  fs.mkdirSync(path.join(filesDir, 'loose'), { recursive: true });
  fs.writeFileSync(path.join(filesDir, 'loose', 'forgotten.png'), Buffer.from('png'));
}

const link = (linkId: string) => mountDb.prepare('SELECT * FROM doc_mount_file_links WHERE id = ?').get(linkId);
const metaOf = (linkId: string) => mountDb.prepare('SELECT * FROM doc_mount_link_meta WHERE linkId = ?').get(linkId);
const subjects = (linkId: string): string[] =>
  (mountDb.prepare('SELECT subjectId FROM doc_mount_link_subjects WHERE linkId = ?').all(linkId) as Array<{ subjectId: string }>).map(r => r.subjectId);
const filesTableExists = () => !!mainDb.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'files'`).get();

beforeEach(() => {
  jest.clearAllMocks();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drop-files-table-'));
  filesDir = path.join(tmpDir, 'files');
  fs.mkdirSync(filesDir, { recursive: true });
  const mountPath = path.join(tmpDir, 'quilltap-mount-index.db');
  mainDb = makeMainDb();
  mountDb = makeMountDb(mountPath);
  (global as Record<string, unknown>).__testMainDb = mainDb;
  (global as Record<string, unknown>).__testMountIndexPath = mountPath;
  (global as Record<string, unknown>).__testFilesDir = filesDir;
  seedFixture();
});

afterEach(() => {
  mainDb?.close();
  mountDb?.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('move-file-row-facts-onto-links-v1', () => {
  it('runs while the files table holds a row', async () => {
    expect(await moveFacts.shouldRun()).toBe(true);
    mainDb.exec('DELETE FROM files');
    expect(await moveFacts.shouldRun()).toBe(false);
    mainDb.exec('DROP TABLE files');
    expect(await moveFacts.shouldRun()).toBe(false);
  });

  it('moves the caption, the project and the re-filed folder onto each link', async () => {
    const result = await moveFacts.run();
    expect(result.success).toBe(true);

    expect(link(LINK_UNCAPTIONED).description).toBe('a lighthouse at dusk');
    expect(link(LINK_UNCAPTIONED).descriptionUpdatedAt).toEqual(expect.any(String));
    // A link with its own caption keeps it.
    expect(link(LINK_CAPTIONED).description).toBe('already said');
    expect(subjects(LINK_UNCAPTIONED)).toEqual([PROJECT]);
    expect(metaOf(LINK_RECOVERED).refiledFromFolder).toBe('/story-backgrounds/');
    // The rows are untouched.
    expect(mainDb.prepare('SELECT COUNT(*) AS n FROM files').get().n).toBe(7);
  });

  it('writes an archive bundle\'s sidecar from its row', async () => {
    await moveFacts.run();
    const sidecar = JSON.parse(fs.readFileSync(path.join(filesDir, ROW_ARCHIVE, 'bundle.json'), 'utf8'));
    expect(sidecar).toEqual({
      id: ROW_ARCHIVE,
      sha256: SHA,
      size: 42,
      originalFilename: `${ROW_ARCHIVE}.webp`,
      mimeType: 'image/webp',
      createdAt: at(4),
      updatedAt: at(4),
    });
  });

  it('changes nothing on a second run', async () => {
    await moveFacts.run();
    const snapshot = () => ({
      links: mountDb.prepare('SELECT id, description FROM doc_mount_file_links ORDER BY id').all(),
      meta: mountDb.prepare('SELECT linkId, refiledFromFolder FROM doc_mount_link_meta ORDER BY linkId').all(),
      subjects: mountDb.prepare('SELECT linkId, subjectId FROM doc_mount_link_subjects ORDER BY linkId').all(),
    });
    const first = snapshot();
    const second = await moveFacts.run();
    expect(second.success).toBe(true);
    expect(second.itemsAffected).toBe(0);
    expect(snapshot()).toEqual(first);
  });
});

describe('drop-files-table-v1', () => {
  it('does not wait on an archive bundle with no sidecar: its own pass writes one before it drops (#674)', async () => {
    expect(dropTable.skipMeansNotYet).toBe(true);
    expect(await dropTable.shouldRun()).toBe(true);
    expect(migrationLogger.debug).toHaveBeenCalledWith(
      expect.stringContaining('settled by the drop\'s own pass'),
      expect.objectContaining({ awaitingLastPass: 1, archiveWithoutSidecar: 1, looseNotYetFiled: 0, noMountIndex: 0 }),
    );
    expect((await dropTable.run()).success).toBe(true);
    expect(fs.existsSync(path.join(filesDir, ROW_ARCHIVE, 'bundle.json'))).toBe(true);
    expect(filesTableExists()).toBe(false);
  });

  it('waits on a loose file and names the count', async () => {
    seedLooseFile();
    expect(await dropTable.shouldRun()).toBe(false);
    expect(migrationLogger.info).toHaveBeenCalledWith(
      expect.stringContaining('1 of 8 row(s) are not accounted for'),
      expect.objectContaining({ archiveWithoutSidecar: 1, looseNotYetFiled: 1, noMountIndex: 0, archivedVaultRowNotCarried: 0 }),
    );
  });

  it('waits on a row whose bytes a 4.4 sweep archived, even after the start-up filing finished (#721)', async () => {
    await moveFacts.run();
    seedRow('row-swept', { storageKey: '_general/uploads/skipped.png', createdAt: at(9) });
    fs.mkdirSync(path.join(filesDir, '_general', '_uploads_archive', 'uploads'), { recursive: true });
    fs.writeFileSync(path.join(filesDir, '_general', '_uploads_archive', 'uploads', 'skipped.png'), Buffer.from('png'));
    mainDb.prepare(`INSERT INTO instance_settings VALUES ('fileReferenceRetarget', '"done"')`).run();

    expect(await dropTable.shouldRun()).toBe(false);
    expect(migrationLogger.info).toHaveBeenLastCalledWith(
      expect.stringContaining('are not accounted for'),
      expect.objectContaining({ sweepArchivedNotYetFiled: 1, looseNotYetFiled: 0 }),
    );

    // Once the archived copy is gone too, the row names nothing.
    fs.rmSync(path.join(filesDir, '_general', '_uploads_archive'), { recursive: true, force: true });
    expect(await dropTable.shouldRun()).toBe(true);
  });

  it('does not wait on a caption or project a user took off after the facts moved, and does not put them back', async () => {
    await moveFacts.run();
    seedLooseFile();
    // During the wait: the project is deleted and the caption cleared.
    mountDb.prepare('DELETE FROM doc_mount_link_subjects WHERE linkId = ?').run(LINK_UNCAPTIONED);
    mountDb.prepare(`UPDATE doc_mount_file_links SET description = '' WHERE id = ?`).run(LINK_UNCAPTIONED);
    expect(await dropTable.shouldRun()).toBe(false);
    expect(migrationLogger.info).toHaveBeenLastCalledWith(
      expect.stringContaining('1 of 8'),
      expect.objectContaining({ looseNotYetFiled: 1 }),
    );
    mainDb.prepare(`INSERT INTO instance_settings VALUES ('fileReferenceRetarget', '"done"')`).run();
    expect(await dropTable.shouldRun()).toBe(true);
    expect((await dropTable.run()).success).toBe(true);
    expect(filesTableExists()).toBe(false);
    expect(link(LINK_UNCAPTIONED).description).toBe('');
    expect(subjects(LINK_UNCAPTIONED)).toEqual([]);
  });

  it('drops a row the start-up filing moved to Uploads without its project, and adds no subject', async () => {
    // The filing's fallback: filed into Uploads, project dropped, row marked.
    seedRow(ROW_LOOSE, { projectId: PROJECT, storageKey: 'loose/forgotten.png', createdAt: at(8) });
    // The migration runs first: the loose row has no link yet, so nothing moves.
    await moveFacts.run();
    // Then the start-up filing files it (its alias), moves its own facts and marks it.
    mountDb.prepare(`INSERT INTO doc_mount_link_aliases VALUES (?, ?, 'recorded', ?)`).run(ROW_LOOSE, LINK_RECOVERED, at(0));
    mainDb.prepare('UPDATE files SET factsMovedAt = ? WHERE id = ?').run(at(30), ROW_LOOSE);
    expect(await dropTable.shouldRun()).toBe(true);
    expect((await dropTable.run()).success).toBe(true);
    expect(subjects(LINK_RECOVERED)).toEqual([]);
  });

  it('waits while mount-blob rows exist and the mount index is missing', async () => {
    (global as Record<string, unknown>).__testMountIndexPath = path.join(tmpDir, 'absent.db');
    await moveFacts.run();
    expect(await dropTable.shouldRun()).toBe(false);
    expect(migrationLogger.info).toHaveBeenLastCalledWith(
      expect.stringContaining('row(s) are not accounted for'),
      expect.objectContaining({ noMountIndex: 3 }),
    );
    expect(filesTableExists()).toBe(true);
  });

  it('reads rows the strict row schema refuses, and moves their facts', async () => {
    // A short hash: the strict schema refuses this row; its facts still move.
    seedLink(id(20), 'chat/odd.webp');
    mainDb
      .prepare(`INSERT INTO files (id, sha256, originalFilename, mimeType, size, category, source, description, projectId,
         storageKey, mountLinkId, createdAt, updatedAt) VALUES (?, 'short', 'odd.webp', 'image/webp', 1, 'IMAGE', 'UPLOADED',
         'an odd one', ?, 'mount-blob:mp-uploads:blob', ?, ?, ?)`)
      .run(id(120), PROJECT, id(20), at(9), at(9));
    await moveFacts.run();
    expect(link(id(20)).description).toBe('an odd one');
    expect(subjects(id(20))).toEqual([PROJECT]);
  });

  it('carries an archived vault\'s unlinked rows into its bundle\'s sidecar before it drops', async () => {
    const BUNDLE = id(300);
    mainDb.exec(`CREATE TABLE "characters" ("id" TEXT PRIMARY KEY, "archivedAt" TEXT, "archiveFileId" TEXT, "characterDocumentMountPointId" TEXT)`);
    mainDb.prepare('INSERT INTO characters VALUES (?, ?, ?, ?)').run(id(301), at(0), BUNDLE, 'mp-vault');
    fs.mkdirSync(path.join(filesDir, BUNDLE), { recursive: true });
    fs.writeFileSync(path.join(filesDir, BUNDLE, 'character-archive.qtap'), Buffer.alloc(8, 1));
    fs.writeFileSync(path.join(filesDir, BUNDLE, 'bundle.json'), JSON.stringify({
      id: BUNDLE, sha256: SHA, size: 8, originalFilename: 'x-character-archive.qtap', mimeType: 'application/octet-stream',
      createdAt: at(0), updatedAt: at(0),
    }));
    // An Atlas picture whose link the archive prune took; no recorded link (pre-4.16).
    seedRow(id(130), { storageKey: 'mount-blob:mp-vault:blob-9', description: 'a map', createdAt: at(12) });
    fs.writeFileSync(path.join(filesDir, ROW_ARCHIVE, 'bundle.json'), '{}');
    fs.rmSync(path.join(filesDir, ROW_ARCHIVE), { recursive: true, force: true });

    // Not carried yet, but the drop's own pass carries it: it does not wait.
    expect(await dropTable.shouldRun()).toBe(true);
    expect(migrationLogger.debug).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({ archivedVaultRowNotCarried: 1, awaitingLastPass: 1 }),
    );
    await moveFacts.run();
    const sidecar = JSON.parse(fs.readFileSync(path.join(filesDir, BUNDLE, 'bundle.json'), 'utf8'));
    expect(sidecar.legacyFileRows).toEqual([
      expect.objectContaining({ id: id(130), storageKey: 'mount-blob:mp-vault:blob-9', description: 'a map' }),
    ]);
    expect(await dropTable.shouldRun()).toBe(true);
    // A second pass does not carry it twice.
    await moveFacts.run();
    expect(JSON.parse(fs.readFileSync(path.join(filesDir, BUNDLE, 'bundle.json'), 'utf8')).legacyFileRows).toHaveLength(1);
  });

  it('makes the missing sidecar of an archived character\'s bundle from its bytes, carries the vault rows, and drops (#674)', async () => {
    const BUNDLE = id(310);
    const bytes = Buffer.from('an encrypted character bundle, as stored');
    mainDb.exec(`CREATE TABLE "characters" ("id" TEXT PRIMARY KEY, "archivedAt" TEXT, "archiveFileId" TEXT, "characterDocumentMountPointId" TEXT)`);
    mainDb.prepare('INSERT INTO characters VALUES (?, ?, ?, ?)').run(id(311), at(0), BUNDLE, 'mp-vault');
    // The bundle on disk: no sidecar, and no ARCHIVE row to make one from.
    fs.mkdirSync(path.join(filesDir, BUNDLE), { recursive: true });
    fs.writeFileSync(path.join(filesDir, BUNDLE, 'character-archive.qtap'), bytes);
    seedRow(id(131), { storageKey: 'mount-blob:mp-vault:blob-7', description: 'a portrait', createdAt: at(13) });

    // As on an instance whose first pass ran before: nothing carried yet.
    await moveFacts.run();
    fs.rmSync(path.join(filesDir, BUNDLE, 'bundle.json'), { force: true });
    expect(await dropTable.shouldRun()).toBe(true);
    const result = await dropTable.run();
    expect(result.success).toBe(true);
    expect(filesTableExists()).toBe(false);

    const sidecar = JSON.parse(fs.readFileSync(path.join(filesDir, BUNDLE, 'bundle.json'), 'utf8'));
    expect(sidecar).toEqual(expect.objectContaining({
      id: BUNDLE,
      sha256: require('crypto').createHash('sha256').update(bytes).digest('hex'),
      size: bytes.length,
      originalFilename: 'character-archive.qtap',
    }));
    expect(sidecar.legacyFileRows).toEqual([
      expect.objectContaining({ id: id(131), storageKey: 'mount-blob:mp-vault:blob-7', description: 'a portrait' }),
    ]);
  });

  it('makes a sidecar from the bundle\'s bytes when its ARCHIVE row cannot make one (#674)', async () => {
    mainDb.prepare(`UPDATE files SET sha256 = 'short' WHERE id = ?`).run(ROW_ARCHIVE);
    await moveFacts.run();
    const sidecar = JSON.parse(fs.readFileSync(path.join(filesDir, ROW_ARCHIVE, 'bundle.json'), 'utf8'));
    expect(sidecar.sha256).toBe(require('crypto').createHash('sha256').update(Buffer.alloc(42, 7)).digest('hex'));
    expect(sidecar.size).toBe(42);
    expect(await dropTable.shouldRun()).toBe(true);
  });

  it('drops once the facts are moved, and writes an alias for a recorded link awaiting a rehydrate', async () => {
    await moveFacts.run();
    expect(await dropTable.shouldRun()).toBe(true);
    const result = await dropTable.run();
    expect(result.success).toBe(true);
    expect(filesTableExists()).toBe(false);
    expect(mountDb.prepare('SELECT linkId, matchedBy FROM doc_mount_link_aliases WHERE legacyFileId = ?').get(ROW_DEAD_LINK))
      .toEqual({ linkId: LINK_GONE, matchedBy: 'recorded' });
    // Nothing left to do afterwards.
    expect(await dropTable.shouldRun()).toBe(false);
  });

  it('waits for a loose file the start-up filing has not reached, then drops once it has finished', async () => {
    seedLooseFile();
    await moveFacts.run();
    expect(await dropTable.shouldRun()).toBe(false);
    expect(migrationLogger.info).toHaveBeenCalledWith(
      expect.stringContaining('1 of 8 row(s) are not accounted for'),
      expect.objectContaining({ looseNotYetFiled: 1 }),
    );

    // The start-up filing finishes: what is left loose is a stray nothing references.
    mainDb.prepare(`INSERT INTO instance_settings VALUES ('fileReferenceRetarget', '"done"')`).run();
    expect(await dropTable.shouldRun()).toBe(true);
    expect((await dropTable.run()).success).toBe(true);
    expect(filesTableExists()).toBe(false);
    // The loose bytes stay on disk for the stray-file tool.
    expect(fs.existsSync(path.join(filesDir, 'loose', 'forgotten.png'))).toBe(true);
  });

  it('counts a loose row with an alias to a live link as accounted for', async () => {
    seedLooseFile();
    mountDb.prepare(`INSERT INTO doc_mount_link_aliases VALUES (?, ?, 'recorded', ?)`).run(ROW_LOOSE, LINK_CAPTIONED, at(0));
    await moveFacts.run();
    expect(await dropTable.shouldRun()).toBe(true);
  });

  it('moves the facts itself when run, and drops', async () => {
    // As when the start-up filing gave rows links after the first pass.
    const result = await dropTable.run();
    expect(result.success).toBe(true);
    expect(filesTableExists()).toBe(false);
    expect(link(LINK_UNCAPTIONED).description).toBe('a lighthouse at dusk');
    expect(fs.existsSync(path.join(filesDir, ROW_ARCHIVE, 'bundle.json'))).toBe(true);
  });

  it('drops an empty table on a fresh instance whose mount index has no links table yet', async () => {
    // A fresh instance: migrations run before the mount-index repositories
    // create their tables, so the file exists and holds none of them.
    mainDb.exec('DELETE FROM files');
    const freshPath = path.join(tmpDir, 'fresh-mount-index.db');
    const fresh = new Database(freshPath);
    const pepper = process.env.ENCRYPTION_MASTER_PEPPER;
    if (pepper) fresh.pragma(`key = "x'${Buffer.from(pepper, 'base64').toString('hex')}'"`);
    fresh.exec('CREATE TABLE "placeholder" ("id" TEXT)');
    fresh.close();
    (global as Record<string, unknown>).__testMountIndexPath = freshPath;

    expect(await dropTable.shouldRun()).toBe(true);
    const result = await dropTable.run();
    expect(result.error).toBeUndefined();
    expect(result.success).toBe(true);
    expect(filesTableExists()).toBe(false);
  });

  it('does nothing when the table is gone', async () => {
    mainDb.exec('DROP TABLE files');
    expect(await dropTable.shouldRun()).toBe(false);
    expect((await dropTable.run()).itemsAffected).toBe(0);
  });
});
