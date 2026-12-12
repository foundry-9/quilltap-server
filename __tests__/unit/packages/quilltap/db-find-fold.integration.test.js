/**
 * @jest-environment node
 *
 * `quilltap db find character|chat|project` matches a name outside ASCII in
 * any case (#561). The searches used SQLite's `LOWER(..) LIKE LOWER(?)`, and
 * SQLite's LOWER() folds ASCII only, so "élodie" missed "Élodie". They now
 * compare under the server's name fold (`foldName`, through the CLI core
 * bundle), as the CLI's resolvers do. Runs the verb in-process against a
 * plaintext temporary database on the real driver.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const QUILLTAP_PKG = path.join(__dirname, '..', '..', '..', '..', 'packages', 'quilltap');
const dbCommands = require(path.join(QUILLTAP_PKG, 'lib', 'db-commands'));
const output = require(path.join(QUILLTAP_PKG, 'lib', 'cli', 'output'));
const { parse } = require(path.join(QUILLTAP_PKG, 'lib', '__tests__', 'helpers', 'invoke'));

function loadDriver() {
  try {
    return require(path.join(QUILLTAP_PKG, 'node_modules', 'better-sqlite3-multiple-ciphers'));
  } catch {
    return require(path.join(QUILLTAP_PKG, '..', '..', 'node_modules', 'better-sqlite3'));
  }
}

let tempDir;
let dbPath;

beforeAll(() => {
  const Database = loadDriver();
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-db-find-fold-'));
  dbPath = path.join(tempDir, 'quilltap.db');
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE characters (id TEXT PRIMARY KEY, name TEXT NOT NULL, npc INTEGER, isFavorite INTEGER,
      controlledBy TEXT, characterDocumentMountPointId TEXT);
    CREATE TABLE chats (id TEXT PRIMARY KEY, title TEXT, chatType TEXT, projectId TEXT,
      messageCount INTEGER, lastMessageAt TEXT);
    CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT, createdAt TEXT);
  `);
  const ch = db.prepare('INSERT INTO characters VALUES (?, ?, 0, 0, ?, NULL)');
  ch.run('c-1', 'Élodie Marchetti', 'llm');
  ch.run('c-2', 'Barnaby Quist', 'user');
  const chat = db.prepare('INSERT INTO chats VALUES (?, ?, ?, NULL, ?, ?)');
  chat.run('t-1', 'Über alles', 'salon', 3, '2026-12-01T00:00:00.000Z');
  chat.run('t-2', 'Harbor Market', 'salon', 5, '2026-12-02T00:00:00.000Z');
  const pr = db.prepare('INSERT INTO projects VALUES (?, ?, NULL, ?)');
  pr.run('p-1', 'Ödön', '2026-11-01T00:00:00.000Z');
  pr.run('p-2', 'Clockwork Garden', '2026-11-02T00:00:00.000Z');
  db.close();
});

afterAll(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

afterEach(() => {
  output.resetCurrent();
});

/** `quilltap db find <argv> --json` in-process; returns the rows and the page. */
async function find(argv) {
  const Database = loadDriver();
  const parsed = parse(['db', 'find', ...argv, '--json']);
  output.setCurrent(output.createOutput({ json: true }));
  const ctx = {
    dataDir: tempDir,
    pepper: null,
    openMain: () => new Database(dbPath, { readonly: true }),
    openMounts: () => { throw new Error('no mount index here'); },
  };
  const value = await dbCommands.runVerb(parsed.entry.handler[1], parsed, ctx);
  return output.isResult(value) ? { rows: value.data, page: value.page } : { rows: value, page: null };
}

describe('db find folds names outside ASCII (#561)', () => {
  it('finds a character typed in another case', async () => {
    const { rows, page } = await find(['character', 'élodie']);
    expect(rows.map((r) => r.id)).toEqual(['c-1']);
    expect(page).toMatchObject({ returned: 1, total: 1 });
  });

  it('finds a chat typed in another case', async () => {
    const { rows, page } = await find(['chat', 'über']);
    expect(rows.map((r) => r.id)).toEqual(['t-1']);
    expect(page).toMatchObject({ returned: 1, total: 1 });
  });

  it('finds a project typed in another case', async () => {
    const { rows, page } = await find(['project', 'ÖDÖN']);
    expect(rows.map((r) => r.id)).toEqual(['p-1']);
    expect(page).toMatchObject({ returned: 1, total: 1 });
  });

  it('still matches a part of an ASCII name, and pages the matches', async () => {
    const { rows } = await find(['chat', 'ARBOR']);
    expect(rows.map((r) => r.title)).toEqual(['Harbor Market']);
    const none = await find(['project', 'nothing like it']);
    expect(none.rows).toEqual([]);
    expect(none.page).toMatchObject({ returned: 0, total: 0 });
  });
});
