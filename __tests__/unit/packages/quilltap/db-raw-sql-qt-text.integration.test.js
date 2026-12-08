/**
 * @jest-environment node
 *
 * Regression test for bug 162 — the CLI's low-level `db` path (raw SQL,
 * `--repl`, `--tables`, `--count`) opened its own connection and never
 * registered `qt_text()`, so it could neither read inside a compressed text
 * column nor write a `chat_messages` row (the FTS5 sync triggers call the
 * function, so the write failed loudly).
 *
 * Also covers bug 173 — the raw-SQL printer handed compressed BLOBs to
 * JSON.stringify / console.table, which printed them as Buffer byte arrays.
 *
 * These drive the bin itself, because the defect lived in the bin's private
 * opener and not in `openEncryptedDb`, which had the registration all along.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const { execFileSync } = require('child_process');

const QUILLTAP_PKG = path.join(__dirname, '..', '..', '..', '..', 'packages', 'quilltap');
const BIN = path.join(QUILLTAP_PKG, 'bin', 'quilltap.js');

// The REPL case runs in this process. Where the CLI's own node_modules is not
// installed (CI), its driver lookup falls back to a bare `better-sqlite3`, which
// Jest would answer with the root __mocks__ stand-in. Hand it the real driver.
jest.mock('better-sqlite3', () => jest.requireActual(require('path').join(__dirname, '..', '..', '..', '..', 'node_modules', 'better-sqlite3')));

function loadDriver() {
  try {
    return require(path.join(QUILLTAP_PKG, 'node_modules', 'better-sqlite3-multiple-ciphers'));
  } catch {
    try {
      return require('better-sqlite3-multiple-ciphers');
    } catch {
      return require(path.join(QUILLTAP_PKG, '..', '..', 'node_modules', 'better-sqlite3'));
    }
  }
}

/** Mirror of the server's compressed-text header: 'Q', version 1, brotli. */
function compressText(text) {
  return Buffer.concat([
    Buffer.from([0x51, 0x01, 0x01]),
    zlib.brotliCompressSync(Buffer.from(text, 'utf-8')),
  ]);
}

const LONG_TEXT =
  'The Tuesday-night pie was, as ever, an act of considerable optimism. ' +
  'x'.repeat(600);
const SHORT_TEXT = 'A brief remark, well under the compression floor.';

/** Run the bin's `db` command against the fixture dir; returns stdout. */
function runDb(tempDir, extraArgs) {
  return execFileSync(process.execPath, [BIN, 'db', '--data-dir', tempDir, ...extraArgs], {
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

describe('quilltap db — low-level path registers qt_text() (bug 162)', () => {
  let tempDir;

  beforeEach(() => {
    const Database = loadDriver();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-rawsql-test-'));
    // `--data-dir` names an instance base; the databases live under `data/`.
    const dataDir = path.join(tempDir, 'data');
    fs.mkdirSync(dataDir, { recursive: true });

    // No .dbkey file, so loadDbKey returns null and the fixture stays plain —
    // the registration under test is independent of the cipher.
    const db = new Database(path.join(dataDir, 'quilltap.db'));
    db.exec(`
      CREATE TABLE chat_messages (
        id TEXT PRIMARY KEY,
        chatId TEXT,
        content TEXT,
        embedding BLOB,
        updatedAt TEXT
      );
      CREATE VIRTUAL TABLE chat_messages_fts USING fts5(content);
      CREATE TABLE chat_messages_fts_map (rowid INTEGER PRIMARY KEY, messageId TEXT);
    `);
    // The real schema's update trigger calls qt_text() on the new row. A
    // connection without the function fails every UPDATE here, which is the
    // write half of the bug.
    db.exec(`
      CREATE TRIGGER chat_messages_fts_update AFTER UPDATE ON chat_messages
      BEGIN
        INSERT INTO chat_messages_fts (rowid, content)
        VALUES (new.rowid, qt_text(new.content));
      END;
    `);
    const insert = db.prepare(
      'INSERT INTO chat_messages (id, chatId, content, embedding, updatedAt) VALUES (?, ?, ?, ?, ?)'
    );
    insert.run('m-1', 'c-1', compressText(LONG_TEXT), Buffer.from([0xeb, 1, 2, 3]), '2026-09-21T23:30:00.000Z');
    insert.run('m-2', 'c-1', SHORT_TEXT, null, '2026-09-21T23:31:00.000Z');
    db.close();
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('reads inside a compressed column through raw SQL', () => {
    const out = runDb(tempDir, [
      '--json',
      "SELECT substr(qt_text(content), 1, 40) AS s FROM chat_messages LIMIT 1",
    ]);
    const rows = JSON.parse(out).data;
    expect(rows).toHaveLength(1);
    expect(rows[0].s).toBe(LONG_TEXT.slice(0, 40));
  });

  it('prints a compressed column as text without qt_text() (bug 173)', () => {
    const out = runDb(tempDir, ['--json', 'SELECT id, content FROM chat_messages ORDER BY id']);
    const rows = JSON.parse(out).data;
    expect(rows).toHaveLength(2);
    expect(rows[0].content).toBe(LONG_TEXT);
    expect(rows[1].content).toBe(SHORT_TEXT);
  });

  it('prints a compressed column as text in table output (bug 173)', () => {
    const full = runDb(tempDir, ['SELECT content FROM chat_messages WHERE id = \'m-1\'']);
    expect(full).toContain(LONG_TEXT.slice(0, 40));
    expect(full).not.toContain('Buffer');
  });

  // `db repl` needs a person at the keyboard: since Phase 4 a piped stdin
  // (--no-input by itself) refuses it, so its line loop is driven here
  // in-process, through a stream, on the same connection the command opens.
  it('prints a compressed column as text from the REPL (bug 173)', async () => {
    const { PassThrough } = require('stream');
    const { runRepl } = require(path.join(QUILLTAP_PKG, 'lib', 'db-raw'));
    const { openEncryptedDb } = require(path.join(QUILLTAP_PKG, 'lib', 'db-helpers'));
    const printed = [];
    const log = jest.spyOn(console, 'log').mockImplementation((...a) => { printed.push(a.join(' ')); });
    const db = openEncryptedDb(path.join(tempDir, 'data', 'quilltap.db'), null, { readonly: true, connection: 'main' });
    try {
      const input = new PassThrough();
      const done = runRepl(db, { dbPath: 'quilltap.db', writable: false, input, output: new PassThrough() });
      input.end("SELECT content FROM chat_messages WHERE id = 'm-1'\n");
      await done;
    } finally {
      db.close();
      log.mockRestore();
    }
    const out = printed.join('\n');
    expect(out).toContain(LONG_TEXT.slice(0, 40));
    expect(out).not.toContain('Buffer');
  });

  it('refuses db repl when stdin is not a terminal (--no-input by itself)', () => {
    const r = require('child_process').spawnSync(process.execPath, [BIN, 'db', 'repl', '--data-dir', tempDir], {
      encoding: 'utf-8',
      input: 'SELECT 1\n',
    });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('is interactive and this run asks no questions');
  });

  it('leaves non-text BLOBs (embeddings) as BLOBs: their size, or their bytes with --blobs', () => {
    const out = runDb(tempDir, ['--json', 'SELECT embedding FROM chat_messages WHERE id = \'m-1\'']);
    expect(JSON.parse(out).data[0].embedding).toEqual({ blob: { bytes: 4 } });
    const hex = runDb(tempDir, ['--json', '--blobs', 'hex', 'SELECT embedding FROM chat_messages WHERE id = \'m-1\'']);
    expect(JSON.parse(hex).data[0].embedding).toEqual({ blob: { bytes: 4, hex: 'eb010203' } });
  });

  it('completes a --write UPDATE whose index trigger calls qt_text()', () => {
    const out = runDb(tempDir, [
      '--write',
      '--json',
      "UPDATE chat_messages SET updatedAt = '2026-09-22T00:00:00.000Z' WHERE id = 'm-1'",
    ]);
    expect(JSON.parse(out).data.changes).toBe(1);
  });

  it('still serves --tables and --count from the same opener', () => {
    expect(runDb(tempDir, ['--count', 'chat_messages']).trim()).toBe('2');
    expect(runDb(tempDir, ['--tables'])).toContain('chat_messages');
  });
});
