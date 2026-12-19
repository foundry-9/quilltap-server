/**
 * migrate-plugin-templates-to-native-v1 (#749): the whole migration is one
 * transaction, and a database an earlier release left half-migrated is
 * finished rather than refused.
 *
 * Guards: migrations/scripts/migrate-plugin-templates-to-native.ts
 */

import path from 'path';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/progress', () => ({
  reportProgress: jest.fn(),
}));

jest.mock('../../../migrations/lib/database-utils', () => {
  const actual = jest.requireActual('../../../migrations/lib/database-utils');
  const mainDb = () => (global as Record<string, any>).__testMainDb;
  return {
    isSQLiteBackend: jest.fn(() => true),
    getSQLiteDatabase: jest.fn(() => mainDb()),
    sqliteTableExists: jest.fn((table: string) => actual.tableExists(mainDb(), table)),
    sqliteColumnExists: jest.fn((table: string, column: string) => actual.columnExists(mainDb(), table, column)),
    getSQLiteTableColumns: jest.fn((table: string) => mainDb().prepare(`PRAGMA table_info("${table}")`).all()),
    addColumnIfMissing: jest.fn((table: string, column: string, ddl: string) => {
      if (actual.columnExists(mainDb(), table, column)) return false;
      mainDb().exec(`ALTER TABLE "${table}" ADD COLUMN "${column}" ${ddl}`);
      return true;
    }),
  };
});

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

let db: any;

function columns(table: string): string[] {
  return (db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).map((c) => c.name);
}

/** Make every UPDATE of a table fail, standing in for a crash between the add and the backfill. */
function refuseUpdates(table: string): void {
  db.exec(`
    CREATE TRIGGER "refuse_update_${table}" BEFORE UPDATE ON "${table}"
    BEGIN SELECT RAISE(ABORT, 'update refused'); END;
  `);
}

beforeEach(() => {
  db = new Database(':memory:');
  (global as Record<string, unknown>).__testMainDb = db;
});

afterEach(() => {
  db.close();
});

import { migratePluginTemplatesToNativeMigration as migration } from '../../../migrations/scripts/migrate-plugin-templates-to-native';

const BUTTONS = JSON.stringify([{ label: 'Narration', abbrev: 'Nar', prefix: '[', suffix: ']' }]);

function delimitersOf(id: string): unknown {
  return JSON.parse((db.prepare('SELECT delimiters FROM roleplay_templates WHERE id = ?').get(id) as { delimiters: string }).delimiters);
}

describe('migrate-plugin-templates-to-native-v1', () => {
  beforeEach(() => {
    db.exec(`CREATE TABLE "roleplay_templates" (
      "id" TEXT PRIMARY KEY, "userId" TEXT, "name" TEXT, "description" TEXT, "systemPrompt" TEXT,
      "isBuiltIn" INTEGER DEFAULT 0, "tags" TEXT, "annotationButtons" TEXT, "pluginName" TEXT,
      "renderingPatterns" TEXT, "dialogueDetection" TEXT, "narrationDelimiters" TEXT,
      "createdAt" TEXT, "updatedAt" TEXT
    )`);
    db.exec('CREATE TABLE "chats" ("id" TEXT PRIMARY KEY, "roleplayTemplateId" TEXT)');
    db.prepare('INSERT INTO roleplay_templates (id, name, annotationButtons) VALUES (?, ?, ?)').run('t1', 'Mine', BUTTONS);
    db.prepare('INSERT INTO chats (id, roleplayTemplateId) VALUES (?, ?)').run('chat-1', 'plugin:quilltap-rp');
  });

  it('converts the buttons, seeds the built-in template, rewrites references and drops the old columns', async () => {
    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.error).toBeUndefined();
    expect(result.success).toBe(true);
    expect(columns('roleplay_templates')).toContain('delimiters');
    expect(columns('roleplay_templates')).not.toContain('annotationButtons');
    expect(delimitersOf('t1')).not.toEqual([]);
    const builtIn = db.prepare(`SELECT id FROM roleplay_templates WHERE name = 'Quilltap RP' AND isBuiltIn = 1`).get() as { id: string };
    expect((db.prepare('SELECT roleplayTemplateId FROM chats').get() as { roleplayTemplateId: string }).roleplayTemplateId).toBe(builtIn.id);
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('leaves nothing behind when a step fails, so the next start can run it whole', async () => {
    refuseUpdates('chats');

    const result = await migration.run();

    expect(result.success).toBe(false);
    expect(columns('roleplay_templates')).not.toContain('delimiters');
    expect(db.prepare(`SELECT COUNT(*) AS n FROM roleplay_templates WHERE name = 'Quilltap RP'`).get()).toEqual({ n: 0 });

    db.exec('DROP TRIGGER "refuse_update_chats"');
    expect((await migration.run()).success).toBe(true);
    expect(columns('roleplay_templates')).not.toContain('annotationButtons');
  });

  it('finishes a database an earlier release left with delimiters added and the old column still there', async () => {
    db.exec(`ALTER TABLE "roleplay_templates" ADD COLUMN "delimiters" TEXT DEFAULT '[]'`);

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.error).toBeUndefined();
    expect(result.success).toBe(true);
    expect(delimitersOf('t1')).not.toEqual([]);
    expect(columns('roleplay_templates')).not.toContain('annotationButtons');
  });
});
