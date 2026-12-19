/**
 * rebuild-group-join-tables-not-null-id-v1 (#767): group join tables that
 * create-group-join-tables-v1 made with a nullable `id` are rebuilt to the
 * statements a new instance has, keeping every row; a table holding a NULL
 * id is left alone.
 *
 * Guards: migrations/scripts/rebuild-group-join-tables-not-null-id-v1.ts
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/database-utils', () => {
  const actual = jest.requireActual('../../../migrations/lib/database-utils');
  const BetterSqlite = require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3'));
  return {
    isSQLiteBackend: jest.fn(() => true),
    tableExists: actual.tableExists,
    openMountIndexDbIfPresent: jest.fn(() => new BetterSqlite((global as Record<string, any>).__testMountIndexPath)),
  };
});

import { rebuildGroupJoinTablesNotNullIdMigration as migration } from '../../../migrations/scripts/rebuild-group-join-tables-not-null-id-v1';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));
const SNAPSHOT = require('../../../migrations/bootstrap/current-schema.generated.json');
const GROUP_TABLES = ['group_doc_mount_links', 'group_character_members'];

let dir: string;
let dbPath: string;

/** The tables as create-group-join-tables-v1 made them before 4.20, with the repositories' createdAt index. */
function createOldTables(): void {
  const db = new Database(dbPath);
  db.exec(`CREATE TABLE IF NOT EXISTS "group_doc_mount_links" (
    "id" TEXT PRIMARY KEY,
    "groupId" TEXT NOT NULL,
    "mountPointId" TEXT NOT NULL,
    "createdAt" TEXT NOT NULL,
    "updatedAt" TEXT NOT NULL
  )`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS "idx_group_doc_mount_links_group_mount" ON "group_doc_mount_links" ("groupId", "mountPointId")`);
  db.exec(`CREATE INDEX IF NOT EXISTS "idx_group_doc_mount_links_mountPointId" ON "group_doc_mount_links" ("mountPointId")`);
  db.exec(`CREATE INDEX IF NOT EXISTS "idx_group_doc_mount_links_createdAt" ON "group_doc_mount_links" ("createdAt" DESC)`);
  db.exec(`CREATE TABLE IF NOT EXISTS "group_character_members" (
    "id" TEXT PRIMARY KEY,
    "groupId" TEXT NOT NULL,
    "characterId" TEXT NOT NULL,
    "createdAt" TEXT NOT NULL,
    "updatedAt" TEXT NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS "idx_group_character_members_characterId" ON "group_character_members" ("characterId")`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS "idx_group_character_members_group_char" ON "group_character_members" ("groupId", "characterId")`);
  db.exec(`CREATE INDEX IF NOT EXISTS "idx_group_character_members_createdAt" ON "group_character_members" ("createdAt" DESC)`);
  const t = '2026-01-01T00:00:00.000Z';
  db.prepare(`INSERT INTO "group_doc_mount_links" VALUES (?, ?, ?, ?, ?)`).run('l1', 'g1', 'm1', t, t);
  db.prepare(`INSERT INTO "group_doc_mount_links" VALUES (?, ?, ?, ?, ?)`).run('l2', 'g1', 'm2', t, t);
  db.prepare(`INSERT INTO "group_character_members" VALUES (?, ?, ?, ?, ?)`).run('p1', 'g1', 'c1', t, t);
  db.close();
}

function read<T>(fn: (db: any) => T): T {
  const db = new Database(dbPath);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

/** The group tables' schema objects as `type name` → statement. */
function groupObjects(): Record<string, string> {
  return read((db) =>
    Object.fromEntries(
      (
        db
          .prepare(
            `SELECT type, name, sql FROM sqlite_master WHERE tbl_name IN (${GROUP_TABLES.map(() => '?').join(', ')}) AND sql IS NOT NULL`,
          )
          .all(...GROUP_TABLES) as Array<{ type: string; name: string; sql: string }>
      ).map((o) => [`${o.type} ${o.name}`, o.sql]),
    ),
  );
}

function snapshotGroupObjects(): Record<string, string> {
  return Object.fromEntries(
    (SNAPSHOT.databases.mountIndex.objects as Array<{ type: string; name: string; table: string; sql: string }>)
      .filter((o) => GROUP_TABLES.includes(o.table))
      .map((o) => [`${o.type} ${o.name}`, o.sql]),
  );
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rebuild-group-join-'));
  dbPath = path.join(dir, 'mount-index.db');
  (global as Record<string, unknown>).__testMountIndexPath = dbPath;
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('rebuild-group-join-tables-not-null-id-v1', () => {
  it('rebuilds both tables to the statements a new instance has, keeping every row', async () => {
    createOldTables();
    expect(groupObjects()).not.toEqual(snapshotGroupObjects());

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(result.itemsAffected).toBe(2);
    expect(groupObjects()).toEqual(snapshotGroupObjects());
    expect(read((db) => db.prepare(`SELECT id FROM "group_doc_mount_links" ORDER BY id`).all())).toEqual([
      { id: 'l1' },
      { id: 'l2' },
    ]);
    expect(read((db) => db.prepare(`SELECT * FROM "group_character_members"`).all())).toEqual([
      expect.objectContaining({ id: 'p1', groupId: 'g1', characterId: 'c1' }),
    ]);
    await expect(migration.shouldRun()).resolves.toBe(false);
    expect(
      read((db) => db.prepare(`SELECT type, name FROM sqlite_master WHERE name LIKE '%\\_\\_rebuild\\_%' ESCAPE '\\'`).all()),
    ).toEqual([]);
  });

  it('changes nothing when run a second time', async () => {
    createOldTables();
    await migration.run();
    const allObjects = () =>
      read((db) => db.prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name`).all());
    const before = allObjects();

    const second = await migration.run();

    expect(second.success).toBe(true);
    expect(second.itemsAffected).toBe(0);
    expect(allObjects()).toEqual(before);
    expect(read((db) => db.prepare(`SELECT COUNT(*) AS n FROM "group_doc_mount_links"`).get().n)).toBe(2);
    expect(read((db) => db.prepare(`SELECT COUNT(*) AS n FROM "group_character_members"`).get().n)).toBe(1);
  });

  it('leaves a table holding a NULL id alone and rebuilds the other', async () => {
    createOldTables();
    read((db) =>
      db
        .prepare(`INSERT INTO "group_character_members" VALUES (NULL, 'g2', 'c2', 't', 't')`)
        .run(),
    );

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(result.itemsAffected).toBe(1);
    expect(read((db) => db.prepare(`SELECT COUNT(*) AS n FROM "group_character_members"`).get().n)).toBe(2);
    const objects = groupObjects();
    expect(objects['table group_doc_mount_links']).toBe(snapshotGroupObjects()['table group_doc_mount_links']);
    expect(objects['table group_character_members']).not.toContain('NOT NULL,\n  "groupId"');
  });

  it('has nothing to do on a mount index without the group tables', async () => {
    await expect(migration.shouldRun()).resolves.toBe(false);
  });
});
