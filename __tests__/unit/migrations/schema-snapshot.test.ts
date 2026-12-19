/**
 * Reading a schema as statements and creating a database from them
 * (`migrations/bootstrap/schema-snapshot.ts`), against real SQLite: a
 * database built from another's snapshot has the same schema, a table that
 * was altered keeps its columns, a full-text table's shadow tables are not
 * created twice, and a repeated run changes nothing.
 */

import path from 'path';
import {
  applySchema,
  describeSchema,
  hasNoTables,
  readSchema,
} from '../../../migrations/bootstrap/schema-snapshot';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

function source(): any {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE IF NOT EXISTS "notes" ("id" TEXT PRIMARY KEY, "title" TEXT NOT NULL, "old" TEXT);
    ALTER TABLE "notes" ADD COLUMN "body" TEXT DEFAULT '';
    ALTER TABLE "notes" DROP COLUMN "old";
    CREATE UNIQUE INDEX IF NOT EXISTS "idx_notes_title" ON "notes" ("title");
    CREATE TABLE "ledger" ("id" TEXT PRIMARY KEY);
    CREATE VIRTUAL TABLE "notes_fts" USING fts5(body);
    CREATE TRIGGER "notes_ai" AFTER INSERT ON "notes" BEGIN
      INSERT INTO "notes_fts" (rowid, body) VALUES (new.rowid, new.body);
    END;
    PRAGMA user_version = 3;
  `);
  return db;
}

describe('a schema snapshot', () => {
  it('lists what creates the schema, and nothing SQLite makes for itself', () => {
    const schema = readSchema(source());
    expect(schema.userVersion).toBe(3);
    expect(schema.objects.map((o) => `${o.type} ${o.name}`)).toEqual([
      'table notes',
      'index idx_notes_title',
      'table ledger',
      'table notes_fts',
      'trigger notes_ai',
    ]);
  });

  it('leaves out an excluded table', () => {
    const names = readSchema(source(), new Set(['ledger'])).objects.map((o) => o.name);
    expect(names).not.toContain('ledger');
    expect(names).toContain('notes');
  });

  it('creates a database with the same schema', () => {
    const from = source();
    const to = new Database(':memory:');
    const created = to.transaction(() => applySchema(to, readSchema(from)))();
    expect(created).toBe(5);
    expect(describeSchema(to, 'db')).toEqual(describeSchema(from, 'db'));
    // The altered table has the columns the alterations left.
    expect(to.prepare('PRAGMA table_info("notes")').all().map((c: { name: string }) => c.name)).toEqual([
      'id',
      'title',
      'body',
    ]);
  });

  it('creates only what is missing when run again', () => {
    const from = source();
    const to = new Database(':memory:');
    to.exec(`CREATE TABLE "ledger" ("id" TEXT PRIMARY KEY)`);
    expect(applySchema(to, readSchema(from))).toBe(4);
    expect(applySchema(to, readSchema(from))).toBe(0);
    expect(describeSchema(to, 'db')).toEqual(describeSchema(from, 'db'));
  });

  it('tells a database with no tables of its own', () => {
    const db = new Database(':memory:');
    expect(hasNoTables(db)).toBe(true);
    db.exec(`CREATE TABLE "ledger" ("id" TEXT PRIMARY KEY)`);
    expect(hasNoTables(db)).toBe(false);
    expect(hasNoTables(db, new Set(['ledger']))).toBe(true);
  });
});
