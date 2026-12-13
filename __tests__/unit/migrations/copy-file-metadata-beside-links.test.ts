/**
 * @jest-environment node
 *
 * `copy-file-metadata-beside-links-v1` (refactor 4.17 file identity spec
 * §5.5, Phase 7) against real SQLite: a main database and an encrypted
 * mount-index file, as the migration opens them.
 *
 * The fixture holds a row with a recorded link, a row known only by its
 * alias, two rows sharing one link through their aliases, a row whose
 * recorded link is gone but whose alias lives, a row no link holds, an
 * `ARCHIVE` row and a `BACKUP` row, and a link that already has meta (a
 * bridge wrote it). A second run must change nothing.
 *
 * Guards:
 *   - migrations/scripts/copy-file-metadata-beside-links-v1.ts
 *   - lib/files/link-meta-backfill.ts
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
}));

// The jest moduleNameMapper replaces the bare name with a no-op mock; hand the
// migration the real binding by absolute path (TESTING_GUIDE.md).
jest.mock('better-sqlite3', () => require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')));

import { copyFileMetadataBesideLinksMigration as migration } from '../../../migrations/scripts/copy-file-metadata-beside-links-v1';
import { reportProgress } from '../../../migrations/lib/progress';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

// Ids are UUIDs: the meta schema holds tags and subjects to ids.
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const LINK_RECORDED = id(1);
const LINK_ALIASED = id(2);
const LINK_SHARED = id(3);
const LINK_REALIASED = id(4);
const LINK_HAS_META = id(5);
const LINK_GONE = id(6);
const LINK_ODD = id(7);
const CHAT = id(100);
const MESSAGE_A = id(101);
const MESSAGE_B = id(102);
const CHARACTER = id(103);

let tmpDir: string;
let mainDb: any;
let mountDb: any;

const at = (minute: number): string => new Date(Date.UTC(2026, 5, 1, 12, minute)).toISOString();

function makeMainDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE "files" (
      "id" TEXT PRIMARY KEY, "originalFilename" TEXT NOT NULL, "category" TEXT NOT NULL, "source" TEXT NOT NULL,
      "width" REAL, "height" REAL,
      "generationPrompt" TEXT, "generationModel" TEXT, "generationRevisedPrompt" TEXT,
      "generationKey" TEXT, "generationModeration" TEXT,
      "tags" TEXT DEFAULT '[]', "linkedTo" TEXT DEFAULT '[]',
      "storageKey" TEXT, "mountLinkId" TEXT,
      "createdAt" TEXT NOT NULL, "updatedAt" TEXT NOT NULL
    );
  `);
  return db;
}

/** Encrypted the way the migration opens it (ENCRYPTION_MASTER_PEPPER when set). */
function makeMountDb(file: string) {
  const db = new Database(file);
  const pepper = process.env.ENCRYPTION_MASTER_PEPPER;
  if (pepper) db.pragma(`key = "x'${Buffer.from(pepper, 'base64').toString('hex')}'"`);
  db.exec(`
    CREATE TABLE "doc_mount_file_links" (
      "id" TEXT PRIMARY KEY, "fileId" TEXT NOT NULL, "mountPointId" TEXT NOT NULL, "relativePath" TEXT NOT NULL,
      "fileName" TEXT NOT NULL, "originalFileName" TEXT, "createdAt" TEXT NOT NULL
    );
    CREATE TABLE "doc_mount_link_aliases" (
      "legacyFileId" TEXT PRIMARY KEY, "linkId" TEXT NOT NULL, "matchedBy" TEXT NOT NULL, "createdAt" TEXT NOT NULL
    );
  `);
  return db;
}

function seedLink(linkId: string, relativePath: string) {
  mountDb
    .prepare('INSERT INTO doc_mount_file_links VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(linkId, `content-${linkId}`, 'mp-uploads', relativePath, path.posix.basename(relativePath), null, at(0));
}

function seedAlias(legacyFileId: string, linkId: string) {
  mountDb.prepare('INSERT INTO doc_mount_link_aliases VALUES (?, ?, ?, ?)').run(legacyFileId, linkId, 'inferred', at(0));
}

interface RowSeed {
  category?: string;
  source?: string;
  width?: number | null;
  height?: number | null;
  prompt?: string | null;
  model?: string | null;
  key?: string | null;
  moderation?: string | null;
  tags?: unknown;
  linkedTo?: unknown;
  mountLinkId?: string | null;
  createdAt: string;
}

function seedRow(fileId: string, seed: RowSeed) {
  mainDb
    .prepare(
      `INSERT INTO files (id, originalFilename, category, source, width, height, generationPrompt, generationModel,
         generationRevisedPrompt, generationKey, generationModeration, tags, linkedTo, storageKey, mountLinkId, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      fileId, `${fileId}.webp`, seed.category ?? 'IMAGE', seed.source ?? 'UPLOADED',
      seed.width ?? null, seed.height ?? null, seed.prompt ?? null, seed.model ?? null,
      seed.key ?? null, seed.moderation ?? null,
      typeof seed.tags === 'string' ? seed.tags : JSON.stringify(seed.tags ?? []),
      typeof seed.linkedTo === 'string' ? seed.linkedTo : JSON.stringify(seed.linkedTo ?? []),
      'mount-blob:mp-uploads:blob', seed.mountLinkId ?? null, seed.createdAt, seed.createdAt,
    );
}

function seedFixture() {
  seedLink(LINK_RECORDED, 'images/avatar.webp');
  seedLink(LINK_ALIASED, 'chat/note.pdf');
  seedLink(LINK_SHARED, 'chat/twin.webp');
  seedLink(LINK_REALIASED, 'images/moved.webp');
  seedLink(LINK_HAS_META, 'images/new.webp');
  seedLink(LINK_ODD, 'images/odd.webp');

  // Recorded: a generated avatar roll with the whole generation record.
  seedRow('file-recorded', {
    source: 'GENERATED', width: 1024, height: 1536, prompt: 'a portrait', model: 'painter-2', key: 'roll-key',
    moderation: 'uncensored-routed', tags: [CHARACTER], linkedTo: [CHAT, CHARACTER], mountLinkId: LINK_RECORDED, createdAt: at(1),
  });
  // Alias only (no mountLinkId): a chat attachment.
  seedRow('file-aliased', { category: 'ATTACHMENT', linkedTo: [CHAT, MESSAGE_A], createdAt: at(2) });
  seedAlias('file-aliased', LINK_ALIASED);
  // Two rows sharing one link through their aliases: the older one's meta
  // stands, the subjects are both rows' together.
  seedRow('file-twin-old', { width: 10, height: 10, tags: [], linkedTo: [MESSAGE_A], createdAt: at(3) });
  seedRow('file-twin-new', { width: 20, height: 20, tags: [CHARACTER], linkedTo: [MESSAGE_B], createdAt: at(4) });
  seedAlias('file-twin-old', LINK_SHARED);
  seedAlias('file-twin-new', LINK_SHARED);
  // Its recorded link is gone; its alias lives.
  seedRow('file-realiased', { mountLinkId: LINK_GONE, linkedTo: [CHAT], createdAt: at(5) });
  seedAlias('file-realiased', LINK_REALIASED);
  // A bridge already wrote this link's meta; the row must not replace it.
  seedRow('file-has-meta', { source: 'IMPORTED', mountLinkId: LINK_HAS_META, linkedTo: [MESSAGE_B], createdAt: at(6) });
  // No link anywhere; an alias to a link that is gone.
  seedRow('file-nowhere', { createdAt: at(7) });
  seedRow('file-dangling-alias', { createdAt: at(8) });
  seedAlias('file-dangling-alias', LINK_GONE);
  // Never a file in a store.
  seedRow('file-archive', { category: 'ARCHIVE', mountLinkId: LINK_RECORDED, createdAt: at(9) });
  seedRow('file-backup', { category: 'BACKUP', createdAt: at(10) });
  seedAlias('file-backup', LINK_ALIASED);
  // Odd values: a tag that is not an id, unparseable linkedTo.
  seedRow('file-odd', { tags: [CHARACTER, 'not-an-id'], linkedTo: '{broken', mountLinkId: LINK_ODD, createdAt: at(11) });
}

/** Meta a bridge wrote with the link, before the migration runs. */
function seedExistingMeta() {
  mountDb.exec(`
    CREATE TABLE IF NOT EXISTS "doc_mount_link_meta" (
      "linkId" TEXT PRIMARY KEY, "category" TEXT NOT NULL, "source" TEXT NOT NULL, "width" INTEGER, "height" INTEGER,
      "generationPrompt" TEXT, "generationModel" TEXT, "generationRevisedPrompt" TEXT, "generationKey" TEXT,
      "generationModeration" TEXT, "tags" TEXT NOT NULL DEFAULT '[]', "createdAt" TEXT NOT NULL, "updatedAt" TEXT NOT NULL
    );
  `);
  mountDb
    .prepare(`INSERT INTO doc_mount_link_meta (linkId, category, source, tags, createdAt, updatedAt) VALUES (?, 'IMAGE', 'UPLOADED', '[]', ?, ?)`)
    .run(LINK_HAS_META, at(30), at(30));
}

const meta = (linkId: string) => mountDb.prepare('SELECT * FROM doc_mount_link_meta WHERE linkId = ?').get(linkId);
const subjects = (linkId: string): string[] =>
  (mountDb.prepare('SELECT subjectId FROM doc_mount_link_subjects WHERE linkId = ? ORDER BY subjectId').all(linkId) as Array<{ subjectId: string }>)
    .map(r => r.subjectId);
const snapshot = () => ({
  meta: mountDb.prepare('SELECT * FROM doc_mount_link_meta ORDER BY linkId').all(),
  subjects: mountDb.prepare('SELECT * FROM doc_mount_link_subjects ORDER BY linkId, subjectId').all(),
  files: mainDb.prepare('SELECT * FROM files ORDER BY id').all(),
});

beforeEach(() => {
  jest.clearAllMocks();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'copy-link-meta-'));
  const mountPath = path.join(tmpDir, 'quilltap-mount-index.db');
  mainDb = makeMainDb();
  mountDb = makeMountDb(mountPath);
  (global as Record<string, unknown>).__testMainDb = mainDb;
  (global as Record<string, unknown>).__testMountIndexPath = mountPath;
  seedFixture();
  seedExistingMeta();
});

afterEach(() => {
  mainDb?.close();
  mountDb?.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('copy-file-metadata-beside-links-v1', () => {
  it('should run while a files row could carry meta, and not on an instance with none', async () => {
    expect(await migration.shouldRun()).toBe(true);
    mainDb.exec(`DELETE FROM files WHERE category NOT IN ('ARCHIVE', 'BACKUP')`);
    expect(await migration.shouldRun()).toBe(false);
    mainDb.exec('DROP TABLE files');
    expect(await migration.shouldRun()).toBe(false);
  });

  it('should copy a recorded row\'s whole record onto its link', async () => {
    const result = await migration.run();
    expect(result.success).toBe(true);

    expect(meta(LINK_RECORDED)).toEqual({
      linkId: LINK_RECORDED,
      category: 'IMAGE',
      source: 'GENERATED',
      width: 1024,
      height: 1536,
      generationPrompt: 'a portrait',
      generationModel: 'painter-2',
      generationRevisedPrompt: null,
      generationKey: 'roll-key',
      generationModeration: 'uncensored-routed',
      tags: JSON.stringify([CHARACTER]),
      // Added by refactor 4.17 Phase 11; the backfill leaves it empty.
      refiledFromFolder: null,
      createdAt: at(1),
      updatedAt: at(1),
    });
    expect(subjects(LINK_RECORDED)).toEqual([CHAT, CHARACTER].sort());
  });

  it('should reach a row with no recorded link through its alias, and one whose recorded link is gone', async () => {
    await migration.run();

    expect(meta(LINK_ALIASED)).toMatchObject({ category: 'ATTACHMENT', source: 'UPLOADED', generationKey: null });
    expect(subjects(LINK_ALIASED)).toEqual([CHAT, MESSAGE_A].sort());
    expect(meta(LINK_REALIASED)).toMatchObject({ category: 'IMAGE', createdAt: at(5) });
    expect(subjects(LINK_REALIASED)).toEqual([CHAT]);
  });

  it('should keep the first row\'s meta on a shared link and every row\'s subjects', async () => {
    await migration.run();

    expect(meta(LINK_SHARED)).toMatchObject({ width: 10, height: 10, tags: '[]', createdAt: at(3) });
    expect(subjects(LINK_SHARED)).toEqual([MESSAGE_A, MESSAGE_B].sort());
  });

  it('should never replace meta a writer already put beside a link, but add the row\'s subjects', async () => {
    await migration.run();

    expect(meta(LINK_HAS_META)).toMatchObject({ source: 'UPLOADED', createdAt: at(30) });
    expect(subjects(LINK_HAS_META)).toEqual([MESSAGE_B]);
  });

  it('should skip ARCHIVE and BACKUP rows, rows no link holds and aliases to links that are gone', async () => {
    const result = await migration.run();

    expect(meta(LINK_GONE)).toBeUndefined();
    expect(mountDb.prepare('SELECT COUNT(*) AS c FROM doc_mount_link_meta').get().c).toBe(6);
    // The archive row recorded LINK_RECORDED and the backup row is aliased to
    // LINK_ALIASED: neither leaves a trace there.
    expect(meta(LINK_RECORDED)).toMatchObject({ category: 'IMAGE', createdAt: at(1) });
    expect(meta(LINK_ALIASED)).toMatchObject({ category: 'ATTACHMENT' });
    expect(result.message).toContain('skipped 2 archive or backup row(s) and 2 row(s) no link holds');
  });

  it('should leave out a tag that is not an id and unparseable links, and still write the row', async () => {
    const result = await migration.run();

    expect(meta(LINK_ODD)).toMatchObject({ category: 'IMAGE', tags: JSON.stringify([CHARACTER]), createdAt: at(11) });
    expect(subjects(LINK_ODD)).toEqual([]);
    expect(result.message).toContain('1 tag or link value(s) that are not ids left out');
  });

  it('should change nothing in the main database, report progress, and change nothing on a second run', async () => {
    const filesBefore = mainDb.prepare('SELECT * FROM files ORDER BY id').all();
    const first = await migration.run();
    expect(first.success).toBe(true);
    expect(mainDb.prepare('SELECT * FROM files ORDER BY id').all()).toEqual(filesBefore);
    expect(reportProgress).toHaveBeenCalledWith(expect.any(Number), expect.any(Number), 'files examined');
    expect(reportProgress).toHaveBeenCalledWith(expect.any(Number), expect.any(Number), 'records written');

    const after = snapshot();
    const second = await migration.run();
    expect(second.success).toBe(true);
    expect(second.itemsAffected).toBe(0);
    expect(snapshot()).toEqual(after);
  });

  it('should resume a run cut off part-way, writing only what is missing', async () => {
    await migration.run();
    const complete = snapshot();
    // As if the pass had stopped after the first batch: lose some rows.
    mountDb.prepare('DELETE FROM doc_mount_link_meta WHERE linkId IN (?, ?)').run(LINK_SHARED, LINK_REALIASED);
    mountDb.prepare('DELETE FROM doc_mount_link_subjects WHERE linkId = ?').run(LINK_SHARED);

    const resumed = await migration.run();
    expect(resumed.success).toBe(true);
    expect(snapshot()).toEqual(complete);
  });

  it('should succeed with nothing to do when there is no mount-index database', async () => {
    mountDb.close();
    mountDb = null;
    fs.rmSync(path.join(tmpDir, 'quilltap-mount-index.db'));

    const result = await migration.run();
    expect(result).toMatchObject({ success: true, itemsAffected: 0 });
  });
});
