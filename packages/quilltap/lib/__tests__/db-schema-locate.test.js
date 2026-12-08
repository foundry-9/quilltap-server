/**
 * `db schema` finds a table in whichever database holds it, and lists each
 * database's tables from `sqlite_master`, with no hand-made table list.
 *
 * These open real temporary databases (plaintext) with the real driver.
 *
 * @jest-environment node
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO_ROOT = path.join(__dirname, '..', '..', '..', '..');

// The root Jest config maps both driver names onto a mock that answers every
// query with nothing; point the CLI's driver name at the real binding.
jest.mock('better-sqlite3-multiple-ciphers', () =>
  require(require('path').join(__dirname, '..', '..', '..', '..', 'node_modules', 'better-sqlite3')),
);

const Database = require(path.join(REPO_ROOT, 'node_modules', 'better-sqlite3'));
const { makeCtx, listTables, schemaForTable, schemaOverview } = require('../db-commands');

let tempDir;
let dataDir;
let savedPepper;
let logSpy;
let tableSpy;
let writeSpy;

function seed(file, statements) {
  const db = new Database(path.join(dataDir, file));
  for (const sql of statements) db.exec(sql);
  db.close();
}

function printed() {
  return logSpy.mock.calls.map((c) => c.join(' ')).join('\n');
}

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-schema-locate-'));
  dataDir = path.join(tempDir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  savedPepper = process.env.ENCRYPTION_MASTER_PEPPER;
  delete process.env.ENCRYPTION_MASTER_PEPPER;

  // `zebras` and `apples` are unsorted on purpose; the autoincrement table
  // makes SQLite create `sqlite_sequence`.
  seed('quilltap.db', [
    'CREATE TABLE zebras (id TEXT PRIMARY KEY, stripes INTEGER)',
    'CREATE TABLE apples (id TEXT PRIMARY KEY)',
    'CREATE TABLE counted (id INTEGER PRIMARY KEY AUTOINCREMENT, note TEXT)',
  ]);
  seed('quilltap-llm-logs.db', ['CREATE TABLE only_in_logs (id TEXT PRIMARY KEY, message TEXT)']);
  seed('quilltap-mount-index.db', ['CREATE TABLE only_in_mounts (id TEXT PRIMARY KEY, path TEXT)']);

  logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  tableSpy = jest.spyOn(console, 'table').mockImplementation(() => {});
  writeSpy = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
});

afterEach(() => {
  logSpy.mockRestore();
  tableSpy.mockRestore();
  writeSpy.mockRestore();
  if (savedPepper === undefined) delete process.env.ENCRYPTION_MASTER_PEPPER;
  else process.env.ENCRYPTION_MASTER_PEPPER = savedPepper;
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('db schema <table> looks in main, then the LLM logs, then the mount index', () => {
  it('finds a table only in the main database', () => {
    schemaForTable('zebras', { json: false, ctx: makeCtx(dataDir, null) });
    expect(printed()).toContain('Table: zebras  (database: main)');
    expect(printed()).toContain('Schema reference: ');
    expect(printed()).toContain('#zebras');
  });

  it('finds a table only in the LLM logs', () => {
    schemaForTable('only_in_logs', { json: false, ctx: makeCtx(dataDir, null) });
    expect(printed()).toContain('Table: only_in_logs  (database: logs)');
  });

  it('finds a table only in the mount index', () => {
    schemaForTable('only_in_mounts', { json: false, ctx: makeCtx(dataDir, null) });
    expect(printed()).toContain('Table: only_in_mounts  (database: mount)');
  });

  it('names the database in --json', () => {
    // Under --json the data is returned for the dispatcher's envelope; nothing prints.
    const out = schemaForTable('only_in_logs', { json: true, ctx: makeCtx(dataDir, null) });
    expect(writeSpy).not.toHaveBeenCalled();
    expect(logSpy).not.toHaveBeenCalled();
    expect(out.database).toBe('logs');
    expect(out.table).toBe('only_in_logs');
    expect(out.columns.map((c) => c.name)).toEqual(['id', 'message']);
  });

  it('answers clearly when no database holds the table', () => {
    expect(() => schemaForTable('nowhere', { json: false, ctx: makeCtx(dataDir, null) }))
      .toThrow(expect.objectContaining({ code: 'NOT_FOUND', message: "Table 'nowhere' not found in any database." }));
  });

  it('skips a database that is absent', () => {
    fs.rmSync(path.join(dataDir, 'quilltap-llm-logs.db'));
    schemaForTable('only_in_mounts', { json: false, ctx: makeCtx(dataDir, null) });
    expect(printed()).toContain('(database: mount)');
  });
});

describe('db schema with no table lists each database from sqlite_master', () => {
  it('lists sorted tables per database and leaves sqlite_* out', () => {
    expect(listTables(makeCtx(dataDir, null))).toEqual({
      main: ['apples', 'counted', 'zebras'],
      logs: ['only_in_logs'],
      mount: ['only_in_mounts'],
    });
  });

  it('returns --json as { databases } with no domains', () => {
    const out = schemaOverview({ json: true, ctx: makeCtx(dataDir, null) });
    expect(writeSpy).not.toHaveBeenCalled();
    expect(Object.keys(out)).toEqual(['databases']);
    expect(out.databases.main).toEqual(['apples', 'counted', 'zebras']);
  });

  it('prints each database with its table count, in order', () => {
    schemaOverview({ json: false, ctx: makeCtx(dataDir, null) });
    const text = printed();
    expect(text).toContain('── main database (3 tables) ──');
    expect(text).toContain('── logs database (1 tables) ──');
    expect(text.indexOf('apples')).toBeLessThan(text.indexOf('zebras'));
    expect(text).not.toContain('sqlite_sequence');
  });
});
