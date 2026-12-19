/**
 * Case-collision repair for database-backed vaults: sibling folders, file
 * links, and mount-point names may never match a peer except for casing.
 * Runs the real repair helpers against a real in-memory SQLite DB (mirrors
 * doc-mount-file-links-policy.integration.test.ts) so the renames, the
 * legacy→NOCASE index swap, and the resulting unique constraint are
 * exercised end-to-end.
 *
 * Guards:
 *   - lib/database/repositories/mount-index-case-repair.ts
 *   - lib/mount-index/unique-mount-point-name.ts (case-insensitive matching)
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

jest.mock('@/lib/logger', () => ({
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

import {
  ensureFolderNocaseUniqueIndex,
  ensureFolderPathUniqueIndex,
  FOLDER_PATH_INDEX,
  ensureLinkGroupColumn,
  ensureLinkNocaseUniqueIndex,
  isReadOnlyHandle,
  repairMountPointNameCollisions,
  ensureMountPointNameUniqueIndex,
  MOUNT_POINT_NAME_NOCASE_INDEX,
  FOLDER_NOCASE_INDEX,
  LINK_NOCASE_INDEX,
} from '@/lib/database/repositories/mount-index-case-repair';
import { nextUniqueMountPointName } from '@/lib/mount-index/unique-mount-point-name';

// Root package.json aliases better-sqlite3-multiple-ciphers as better-sqlite3,
// and the jest moduleNameMapper replaces both bare names with a no-op mock.
// Require the real binding by absolute path (which the mapper's `^name$`
// patterns don't match) so this suite exercises actual SQL. The root alias is
// always installed by `npm ci`, unlike packages/quilltap's nested copy.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const MP = 'mp-1';

function freshDb(file = ':memory:') {
  const db = new Database(file);
  db.exec(`
    CREATE TABLE doc_mount_points (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      createdAt TEXT NOT NULL
    );
    CREATE TABLE doc_mount_folders (
      id TEXT PRIMARY KEY,
      mountPointId TEXT NOT NULL,
      parentId TEXT,
      name TEXT NOT NULL,
      path TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
    CREATE TABLE doc_mount_file_links (
      id TEXT PRIMARY KEY,
      mountPointId TEXT NOT NULL,
      relativePath TEXT NOT NULL,
      fileName TEXT NOT NULL,
      folderId TEXT,
      createdAt TEXT NOT NULL
    );
  `);
  // The legacy case-sensitive indexes the repair must replace.
  db.exec(
    `CREATE UNIQUE INDEX "idx_doc_mount_folders_mp_parent_name" ` +
    `ON "doc_mount_folders" ("mountPointId", COALESCE("parentId", ''), "name")`
  );
  db.exec(
    `CREATE UNIQUE INDEX "idx_doc_mount_file_links_mp_path" ` +
    `ON "doc_mount_file_links" ("mountPointId", "relativePath")`
  );
  return db;
}

function insertFolder(db: any, id: string, parentId: string | null, name: string, folderPath: string, createdAt: string) {
  db.prepare(
    `INSERT INTO doc_mount_folders (id, mountPointId, parentId, name, path, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(id, MP, parentId, name, folderPath, createdAt, createdAt);
}

function insertLink(db: any, id: string, relativePath: string, folderId: string | null, createdAt: string) {
  db.prepare(
    `INSERT INTO doc_mount_file_links (id, mountPointId, relativePath, fileName, folderId, createdAt)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(id, MP, relativePath, path.posix.basename(relativePath), folderId, createdAt);
}

function indexExists(db: any, name: string): boolean {
  return db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?`).get(name) !== undefined;
}

describe('ensureFolderPathUniqueIndex', () => {
  let db: any;
  afterEach(() => db.close());

  const sqlOf = (name: string): string | undefined =>
    (db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?`).get(name) as { sql: string } | undefined)?.sql;

  it('creates the unique index, and a second folder row with the same path is refused', () => {
    db = freshDb();
    insertFolder(db, 'a', null, 'Lore', 'Lore', '2024-01-01T00:00:00.000Z');

    ensureFolderPathUniqueIndex(db);

    expect(sqlOf(FOLDER_PATH_INDEX)).toMatch(/CREATE UNIQUE INDEX/);
    // A different name under another parent, but a stale copy of the same path.
    expect(() => insertFolder(db, 'b', 'a', 'Notes', 'Lore', '2024-02-01T00:00:00.000Z')).toThrow(/UNIQUE/i);
  });

  it('leaves the unique index the provisioning migrations made as it is', () => {
    db = freshDb();
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS "${FOLDER_PATH_INDEX}" ON "doc_mount_folders" ("mountPointId", "path")`);
    const before = sqlOf(FOLDER_PATH_INDEX);

    ensureFolderPathUniqueIndex(db);

    expect(sqlOf(FOLDER_PATH_INDEX)).toBe(before);
  });

  it('replaces a plain index of that name with the unique one', () => {
    db = freshDb();
    db.exec(`CREATE INDEX "${FOLDER_PATH_INDEX}" ON "doc_mount_folders" ("mountPointId", "path")`);
    insertFolder(db, 'a', null, 'Lore', 'Lore', '2024-01-01T00:00:00.000Z');

    ensureFolderPathUniqueIndex(db);

    expect(sqlOf(FOLDER_PATH_INDEX)).toMatch(/CREATE UNIQUE INDEX/);
  });

  it('keeps a plain index when two rows already share a path, instead of failing the table init', () => {
    db = freshDb();
    db.exec(`DROP INDEX "idx_doc_mount_folders_mp_parent_name"`);
    insertFolder(db, 'a', null, 'Lore', 'Lore', '2024-01-01T00:00:00.000Z');
    insertFolder(db, 'b', 'a', 'Notes', 'Lore', '2024-02-01T00:00:00.000Z');

    expect(() => ensureFolderPathUniqueIndex(db)).not.toThrow();

    expect(sqlOf(FOLDER_PATH_INDEX)).toMatch(/^CREATE INDEX/);
  });

  it('writes nothing on a read-only connection', () => {
    db = freshDb();
    const readOnly = { readonly: true, prepare: jest.fn(), exec: jest.fn() };

    ensureFolderPathUniqueIndex(readOnly as never);

    expect(readOnly.exec).not.toHaveBeenCalled();
    expect(readOnly.prepare).not.toHaveBeenCalled();
  });
});

describe('ensureFolderNocaseUniqueIndex', () => {
  let db: any;
  afterEach(() => db.close());

  it('renames the newer of two case-colliding siblings and repairs its subtree and links', () => {
    db = freshDb();
    insertFolder(db, 'keep', null, 'Lore', 'Lore', '2024-01-01T00:00:00.000Z');
    insertFolder(db, 'lose', null, 'lore', 'lore', '2024-06-01T00:00:00.000Z');
    insertFolder(db, 'lose-child', 'lose', 'maps', 'lore/maps', '2024-06-02T00:00:00.000Z');
    insertLink(db, 'l1', 'lore/notes.md', 'lose', '2024-06-03T00:00:00.000Z');
    insertLink(db, 'l2', 'lore/maps/atlas.md', 'lose-child', '2024-06-03T00:00:00.000Z');
    insertLink(db, 'l3', 'Lore/canon.md', 'keep', '2024-01-02T00:00:00.000Z');

    ensureFolderNocaseUniqueIndex(db);

    const kept = db.prepare(`SELECT name, path FROM doc_mount_folders WHERE id = 'keep'`).get();
    expect(kept).toEqual({ name: 'Lore', path: 'Lore' });
    const renamed = db.prepare(`SELECT name, path FROM doc_mount_folders WHERE id = 'lose'`).get();
    expect(renamed).toEqual({ name: 'lore (2)', path: 'lore (2)' });
    const child = db.prepare(`SELECT path FROM doc_mount_folders WHERE id = 'lose-child'`).get();
    expect(child).toEqual({ path: 'lore (2)/maps' });

    const rels = db.prepare(`SELECT id, relativePath FROM doc_mount_file_links ORDER BY id`).all();
    expect(rels).toEqual([
      { id: 'l1', relativePath: 'lore (2)/notes.md' },
      { id: 'l2', relativePath: 'lore (2)/maps/atlas.md' },
      { id: 'l3', relativePath: 'Lore/canon.md' },
    ]);

    expect(indexExists(db, FOLDER_NOCASE_INDEX)).toBe(true);
    expect(indexExists(db, 'idx_doc_mount_folders_mp_parent_name')).toBe(false);
  });

  it('renames a colliding child under its parent\'s new name when the parent also collided', () => {
    db = freshDb();
    insertFolder(db, 'keep', null, 'Lore', 'Lore', '2024-01-01T00:00:00.000Z');
    insertFolder(db, 'lose', null, 'lore', 'lore', '2024-02-01T00:00:00.000Z');
    insertFolder(db, 'child-keep', 'lose', 'a', 'lore/a', '2024-03-01T00:00:00.000Z');
    insertFolder(db, 'child-lose', 'lose', 'A', 'lore/A', '2024-04-01T00:00:00.000Z');
    insertLink(db, 'l1', 'lore/A/x.md', 'child-lose', '2024-05-01T00:00:00.000Z');

    ensureFolderNocaseUniqueIndex(db);

    const paths = Object.fromEntries(
      (db.prepare(`SELECT id, path FROM doc_mount_folders`).all() as Array<{ id: string; path: string }>)
        .map(r => [r.id, r.path])
    );
    expect(paths).toEqual({
      keep: 'Lore',
      lose: 'lore (2)',
      'child-keep': 'lore (2)/a',
      'child-lose': 'lore (2)/A (2)',
    });
    expect(db.prepare(`SELECT relativePath FROM doc_mount_file_links WHERE id = 'l1'`).get())
      .toEqual({ relativePath: 'lore (2)/A (2)/x.md' });
  });

  it('enforces case-insensitive sibling uniqueness afterwards, scoped to the parent', () => {
    db = freshDb();
    insertFolder(db, 'a', null, 'Lore', 'Lore', '2024-01-01T00:00:00.000Z');
    ensureFolderNocaseUniqueIndex(db);

    expect(() =>
      insertFolder(db, 'b', null, 'LORE', 'LORE', '2024-02-01T00:00:00.000Z')
    ).toThrow(/UNIQUE/i);
    // Same name under a different parent stays legal.
    insertFolder(db, 'c', 'a', 'lore', 'Lore/lore', '2024-02-01T00:00:00.000Z');
  });

  it('is idempotent once the NOCASE index exists', () => {
    db = freshDb();
    insertFolder(db, 'a', null, 'Lore', 'Lore', '2024-01-01T00:00:00.000Z');
    ensureFolderNocaseUniqueIndex(db);
    ensureFolderNocaseUniqueIndex(db);
    expect(db.prepare(`SELECT COUNT(*) AS n FROM doc_mount_folders`).get().n).toBe(1);
  });

  it('leaves non-ASCII case variants alone: the store holds them as two folders', () => {
    db = freshDb();
    ensureFolderNocaseUniqueIndex(db);
    // NOCASE folds ASCII only, so the index, the lookups and the writers all
    // treat these as two different folders. The repair must agree with them
    // (`foldStorePath`), not with `toLowerCase()`.
    insertFolder(db, 'older', null, 'Ärger', 'Ärger', '2024-01-01T00:00:00.000Z');
    insertFolder(db, 'newer', null, 'ärger', 'ärger', '2024-06-01T00:00:00.000Z');
    insertLink(db, 'l1', 'ärger/notes.md', 'newer', '2024-06-03T00:00:00.000Z');

    ensureFolderNocaseUniqueIndex(db);

    const rows = db.prepare(`SELECT id, name, path FROM doc_mount_folders ORDER BY id`).all();
    expect(rows).toEqual([
      { id: 'newer', name: 'ärger', path: 'ärger' },
      { id: 'older', name: 'Ärger', path: 'Ärger' },
    ]);
    expect(db.prepare(`SELECT relativePath FROM doc_mount_file_links WHERE id = 'l1'`).get())
      .toEqual({ relativePath: 'ärger/notes.md' });
  });

  it('still repairs siblings that differ only in ASCII case, whatever else is in the name', () => {
    db = freshDb();
    // No index yet, as on a database that predates it.
    db.exec(`DROP INDEX IF EXISTS "idx_doc_mount_folders_mp_parent_name"`);
    insertFolder(db, 'keep', null, 'Café Notes', 'Café Notes', '2024-01-01T00:00:00.000Z');
    insertFolder(db, 'lose', null, 'café notes', 'café notes', '2024-06-01T00:00:00.000Z');

    ensureFolderNocaseUniqueIndex(db);

    expect(db.prepare(`SELECT name FROM doc_mount_folders WHERE id = 'keep'`).get()).toEqual({ name: 'Café Notes' });
    expect(db.prepare(`SELECT name FROM doc_mount_folders WHERE id = 'lose'`).get()).toEqual({ name: 'café notes (2)' });
  });

  it('replaces a tampered index that has the right name but the wrong definition', () => {
    db = freshDb();
    // Simulate manual tampering: drop both real indexes, plant a non-unique
    // stand-in under the NOCASE index's name, and insert case-colliding rows.
    db.exec(`DROP INDEX IF EXISTS "idx_doc_mount_folders_mp_parent_name"`);
    db.exec(`CREATE INDEX "${FOLDER_NOCASE_INDEX}" ON "doc_mount_folders" ("mountPointId")`);
    insertFolder(db, 'keep', null, 'Lore', 'Lore', '2024-01-01T00:00:00.000Z');
    insertFolder(db, 'lose', null, 'lore', 'lore', '2024-06-01T00:00:00.000Z');

    ensureFolderNocaseUniqueIndex(db);

    const renamed = db.prepare(`SELECT name FROM doc_mount_folders WHERE id = 'lose'`).get();
    expect(renamed).toEqual({ name: 'lore (2)' });
    // The stand-in was replaced by the genuine unique NOCASE constraint.
    expect(() =>
      insertFolder(db, 'again', null, 'LORE', 'LORE', '2024-07-01T00:00:00.000Z')
    ).toThrow(/UNIQUE/i);
  });
});

describe('ensureLinkNocaseUniqueIndex', () => {
  let db: any;
  afterEach(() => db.close());

  it('renames the newer of two case-colliding links, suffix before the extension', () => {
    db = freshDb();
    insertLink(db, 'old', 'notes/Plan.md', null, '2024-01-01T00:00:00.000Z');
    insertLink(db, 'new', 'notes/plan.md', null, '2024-06-01T00:00:00.000Z');

    ensureLinkNocaseUniqueIndex(db);

    const rows = db.prepare(`SELECT id, relativePath, fileName FROM doc_mount_file_links ORDER BY id DESC`).all();
    expect(rows).toEqual([
      { id: 'old', relativePath: 'notes/Plan.md', fileName: 'Plan.md' },
      { id: 'new', relativePath: 'notes/plan (2).md', fileName: 'plan (2).md' },
    ]);

    expect(indexExists(db, LINK_NOCASE_INDEX)).toBe(true);
    expect(indexExists(db, 'idx_doc_mount_file_links_mp_path')).toBe(false);

    expect(() =>
      insertLink(db, 'again', 'NOTES/PLAN.MD', null, '2024-07-01T00:00:00.000Z')
    ).toThrow(/UNIQUE/i);
  });

  it('leaves non-ASCII case variants alone: the store holds them as two files', () => {
    db = freshDb();
    ensureLinkNocaseUniqueIndex(db);
    // `Café.md` and `CAFÉ.md` differ in `é`/`É`, which NOCASE does not fold:
    // two rows to the index, to `pathEquals` and to the writers (#224).
    insertLink(db, 'older', 'Café.md', null, '2024-01-01T00:00:00.000Z');
    insertLink(db, 'newer', 'CAFÉ.md', null, '2024-06-01T00:00:00.000Z');

    ensureLinkNocaseUniqueIndex(db);
    // Every start runs it again; neither may ever be renamed.
    ensureLinkNocaseUniqueIndex(db);

    const rows = db.prepare(`SELECT id, relativePath, fileName FROM doc_mount_file_links ORDER BY id`).all();
    expect(rows).toEqual([
      { id: 'newer', relativePath: 'CAFÉ.md', fileName: 'CAFÉ.md' },
      { id: 'older', relativePath: 'Café.md', fileName: 'Café.md' },
    ]);
  });

  it('still repairs paths that differ only in ASCII case, whatever else is in the name', () => {
    db = freshDb();
    insertLink(db, 'old', 'Café/Menü.md', null, '2024-01-01T00:00:00.000Z');
    insertLink(db, 'new', 'café/menü.md', null, '2024-06-01T00:00:00.000Z');

    ensureLinkNocaseUniqueIndex(db);

    const rows = db.prepare(`SELECT id, relativePath, fileName FROM doc_mount_file_links ORDER BY id DESC`).all();
    expect(rows).toEqual([
      { id: 'old', relativePath: 'Café/Menü.md', fileName: 'Menü.md' },
      { id: 'new', relativePath: 'café/menü (2).md', fileName: 'menü (2).md' },
    ]);
  });

  it('a suffix chosen for a loser never lands on a path the store would call taken', () => {
    db = freshDb();
    insertLink(db, 'old', 'Plan.md', null, '2024-01-01T00:00:00.000Z');
    insertLink(db, 'new', 'plan.md', null, '2024-06-01T00:00:00.000Z');
    insertLink(db, 'squatter', 'PLAN (2).md', null, '2024-03-01T00:00:00.000Z');

    ensureLinkNocaseUniqueIndex(db);

    expect(db.prepare(`SELECT relativePath FROM doc_mount_file_links WHERE id = 'new'`).get())
      .toEqual({ relativePath: 'plan (3).md' });
  });
});

describe('on a handle that must not be written', () => {
  let dir: string;
  let db: any;

  /** Case-colliding rows and no index: everything the repair would act on. */
  function seedCollisions(target: any) {
    target.exec(`DROP INDEX IF EXISTS "idx_doc_mount_folders_mp_parent_name"`);
    target.exec(`DROP INDEX IF EXISTS "idx_doc_mount_file_links_mp_path"`);
    insertFolder(target, 'f-old', null, 'Lore', 'Lore', '2024-01-01T00:00:00.000Z');
    insertFolder(target, 'f-new', null, 'lore', 'lore', '2024-06-01T00:00:00.000Z');
    insertLink(target, 'l-old', 'notes/Plan.md', null, '2024-01-01T00:00:00.000Z');
    insertLink(target, 'l-new', 'notes/plan.md', null, '2024-06-01T00:00:00.000Z');
    const ins = target.prepare(`INSERT INTO doc_mount_points (id, name, createdAt) VALUES (?, ?, ?)`);
    ins.run('s-old', 'My Vault', '2024-01-01T00:00:00.000Z');
    ins.run('s-new', 'my vault', '2024-02-01T00:00:00.000Z');
  }

  function expectUntouched(target: any) {
    expect(target.prepare(`SELECT name FROM doc_mount_folders WHERE id = 'f-new'`).get()).toEqual({ name: 'lore' });
    expect(target.prepare(`SELECT relativePath FROM doc_mount_file_links WHERE id = 'l-new'`).get())
      .toEqual({ relativePath: 'notes/plan.md' });
    expect(target.prepare(`SELECT name FROM doc_mount_points WHERE id = 's-new'`).get()).toEqual({ name: 'my vault' });
    expect(indexExists(target, FOLDER_NOCASE_INDEX)).toBe(false);
    expect(indexExists(target, LINK_NOCASE_INDEX)).toBe(false);
    expect(indexExists(target, MOUNT_POINT_NAME_NOCASE_INDEX)).toBe(false);
  }

  function runEveryEnsure(target: any) {
    ensureLinkGroupColumn(target);
    ensureFolderNocaseUniqueIndex(target);
    ensureLinkNocaseUniqueIndex(target);
    ensureMountPointNameUniqueIndex(target);
  }

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-case-repair-'));
  });

  afterEach(() => {
    delete process.env.QUILLTAP_JOB_CHILD;
    try { db?.close(); } catch { /* ignore */ }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('a read-only connection is left as it is found, without a throw', () => {
    const file = path.join(dir, 'index.db');
    const writable = freshDb(file);
    seedCollisions(writable);
    writable.close();
    db = new Database(file, { readonly: true });

    expect(() => runEveryEnsure(db)).not.toThrow();

    expectUntouched(db);
    expect(isReadOnlyHandle(db)).toBe(true);
  });

  it('the job child repairs nothing, whatever its connection allows', () => {
    db = freshDb();
    seedCollisions(db);
    process.env.QUILLTAP_JOB_CHILD = '1';

    runEveryEnsure(db);

    expectUntouched(db);
    const columns = db.prepare('PRAGMA table_info("doc_mount_file_links")').all() as Array<{ name: string }>;
    expect(columns.some(c => c.name === 'linkGroupId')).toBe(false);
    expect(isReadOnlyHandle(db)).toBe(true);
  });

  it('the parent, on its ordinary connection, repairs as before', () => {
    db = freshDb();
    seedCollisions(db);

    expect(isReadOnlyHandle(db)).toBe(false);
    runEveryEnsure(db);

    expect(db.prepare(`SELECT name FROM doc_mount_folders WHERE id = 'f-new'`).get()).toEqual({ name: 'lore (2)' });
    expect(db.prepare(`SELECT relativePath FROM doc_mount_file_links WHERE id = 'l-new'`).get())
      .toEqual({ relativePath: 'notes/plan (2).md' });
    expect(db.prepare(`SELECT name FROM doc_mount_points WHERE id = 's-new'`).get()).toEqual({ name: 'my vault (2)' });
    expect(indexExists(db, LINK_NOCASE_INDEX)).toBe(true);
  });
});

describe('repairMountPointNameCollisions', () => {
  let db: any;
  afterEach(() => db.close());

  it('keeps the oldest name and suffixes the rest, matching case-insensitively and trimmed', () => {
    db = freshDb();
    const ins = db.prepare(`INSERT INTO doc_mount_points (id, name, createdAt) VALUES (?, ?, ?)`);
    ins.run('a', 'My Vault', '2024-01-01T00:00:00.000Z');
    ins.run('b', 'my vault', '2024-02-01T00:00:00.000Z');
    ins.run('c', 'MY VAULT ', '2024-03-01T00:00:00.000Z');
    ins.run('d', 'Other', '2024-01-01T00:00:00.000Z');

    const renamed = repairMountPointNameCollisions(db);
    expect(renamed).toBe(2);

    const names = db.prepare(`SELECT id, name FROM doc_mount_points ORDER BY id`).all();
    expect(names).toEqual([
      { id: 'a', name: 'My Vault' },
      { id: 'b', name: 'my vault (2)' },
      { id: 'c', name: 'MY VAULT (3)' },
      { id: 'd', name: 'Other' },
    ]);

    // Second pass is a no-op.
    expect(repairMountPointNameCollisions(db)).toBe(0);
  });
});

describe('ensureMountPointNameUniqueIndex (bug 186)', () => {
  let db: any;
  afterEach(() => db.close());

  it('repairs collisions, then refuses a second store of the same name in any casing', () => {
    db = freshDb();
    const ins = db.prepare(`INSERT INTO doc_mount_points (id, name, createdAt) VALUES (?, ?, ?)`);
    ins.run('a', 'Tester Character Vault', '2024-01-01T00:00:00.000Z');
    ins.run('b', 'tester character vault', '2024-02-01T00:00:00.000Z');

    ensureMountPointNameUniqueIndex(db);

    expect(db.prepare(`SELECT name FROM doc_mount_points WHERE id = 'b'`).get().name).toBe('tester character vault (2)');
    expect(() => ins.run('c', 'TESTER CHARACTER VAULT', '2024-03-01T00:00:00.000Z')).toThrow(/UNIQUE/);
    const sql = db.prepare(`SELECT sql FROM sqlite_master WHERE name = ?`).get(MOUNT_POINT_NAME_NOCASE_INDEX).sql;
    expect(sql).toMatch(/UNIQUE/i);

    // Idempotent: a second init keeps the index and renames nothing.
    ensureMountPointNameUniqueIndex(db);
    expect(db.prepare(`SELECT COUNT(*) AS n FROM doc_mount_points`).get().n).toBe(2);
  });
});

describe('nextUniqueMountPointName (case-insensitive)', () => {
  it('treats a case-variant of a taken name as taken', () => {
    expect(nextUniqueMountPointName(new Set(['Lore']), 'lore')).toBe('lore (2)');
    expect(nextUniqueMountPointName(new Set(['Lore', 'LORE (2)']), 'lore')).toBe('lore (3)');
    expect(nextUniqueMountPointName(new Set(['Other']), 'Lore')).toBe('Lore');
  });
});
