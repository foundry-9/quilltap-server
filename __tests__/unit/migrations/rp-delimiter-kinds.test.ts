/**
 * rp-delimiter-kinds-v1 (#754): rendering patterns the old generator derived
 * are regenerated; patterns written by hand are kept.
 *
 * Guards: migrations/scripts/rp-delimiter-kinds-v1.ts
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

import { rpDelimiterKindsMigration as migration, legacyGeneratedPatterns } from '../../../migrations/scripts/rp-delimiter-kinds-v1';

const LEGACY_DELIMITERS = [
  { name: 'Narration', buttonName: 'Nar', delimiters: ['[', ']'], style: 'qt-chat-narration' },
  { name: 'Out of Character', buttonName: 'OOC', delimiters: ['// ', ''], style: 'qt-chat-ooc' },
];
const CUSTOM_PATTERNS = [{ pattern: '<<[^>]+>>', className: 'my-own-style' }];

function template(id: string): { delimiters: any[]; renderingPatterns: any[] } {
  const row = db.prepare('SELECT delimiters, renderingPatterns FROM roleplay_templates WHERE id = ?').get(id) as { delimiters: string; renderingPatterns: string };
  return { delimiters: JSON.parse(row.delimiters), renderingPatterns: JSON.parse(row.renderingPatterns) };
}

describe('legacyGeneratedPatterns', () => {
  it('gives what the pre-4.7 generator gave', () => {
    expect(legacyGeneratedPatterns([...LEGACY_DELIMITERS, { name: 'Emphasis', buttonName: 'Em', delimiters: '*', style: 'em' }], ['{', '}'])).toEqual([
      { pattern: '\\[[^\\]]+\\](?!\\()', className: 'qt-chat-narration' },
      { pattern: '^// .+$', className: 'qt-chat-ooc', flags: 'm' },
      { pattern: '(?<!\\*)\\*[^\\*]+\\*(?!\\*)', className: 'em' },
      { pattern: '\\{[^\\}]+\\}', className: 'qt-chat-narration' },
    ]);
  });
});

describe('rp-delimiter-kinds-v1', () => {
  beforeEach(() => {
    db.exec(`CREATE TABLE "roleplay_templates" (
      "id" TEXT PRIMARY KEY, "delimiters" TEXT, "narrationDelimiters" TEXT, "renderingPatterns" TEXT, "updatedAt" TEXT
    )`);
  });

  function add(id: string, patterns: unknown): void {
    db.prepare('INSERT INTO roleplay_templates (id, delimiters, narrationDelimiters, renderingPatterns) VALUES (?, ?, ?, ?)')
      .run(id, JSON.stringify(LEGACY_DELIMITERS), JSON.stringify(['[', ']']), patterns === null ? null : JSON.stringify(patterns));
  }

  it('regenerates patterns the old generator derived, and fills in missing ones', async () => {
    add('derived', legacyGeneratedPatterns(LEGACY_DELIMITERS, ['[', ']']));
    add('none', null);

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    for (const id of ['derived', 'none']) {
      const { delimiters, renderingPatterns } = template(id);
      expect(delimiters.map((d) => d.kind)).toEqual(['wrap', 'linePrefix']);
      // The line prefix's regenerated rule carries its line scope.
      expect(renderingPatterns.some((p) => p.scope === 'line')).toBe(true);
    }
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('tags the delimiters and keeps patterns that were written by hand', async () => {
    add('custom', CUSTOM_PATTERNS);

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(result.message).toContain('kept the hand-written rendering patterns of 1');
    const { delimiters, renderingPatterns } = template('custom');
    expect(delimiters.map((d) => d.kind)).toEqual(['wrap', 'linePrefix']);
    expect(renderingPatterns).toEqual(CUSTOM_PATTERNS);
  });
});
