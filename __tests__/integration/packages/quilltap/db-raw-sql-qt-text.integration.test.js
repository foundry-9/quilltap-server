/**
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

/** Run a `db` command (`sql`, `count`, `tables`) against the fixture dir; returns stdout. */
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
      'sql',
      '--json',
      "SELECT substr(qt_text(content), 1, 40) AS s FROM chat_messages LIMIT 1",
    ]);
    const rows = JSON.parse(out).data;
    expect(rows).toHaveLength(1);
    expect(rows[0].s).toBe(LONG_TEXT.slice(0, 40));
  });

  it('prints a compressed column as text without qt_text() (bug 173)', () => {
    const out = runDb(tempDir, ['sql', '--json', 'SELECT id, content FROM chat_messages ORDER BY id']);
    const rows = JSON.parse(out).data;
    expect(rows).toHaveLength(2);
    expect(rows[0].content).toBe(LONG_TEXT);
    expect(rows[1].content).toBe(SHORT_TEXT);
  });

  it('prints a compressed column as text in table output (bug 173)', () => {
    const full = runDb(tempDir, ['sql', 'SELECT content FROM chat_messages WHERE id = \'m-1\'']);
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
    const out = runDb(tempDir, ['sql', '--json', 'SELECT embedding FROM chat_messages WHERE id = \'m-1\'']);
    expect(JSON.parse(out).data[0].embedding).toEqual({ blob: { bytes: 4 } });
    const hex = runDb(tempDir, ['sql', '--json', '--blobs', 'hex', 'SELECT embedding FROM chat_messages WHERE id = \'m-1\'']);
    expect(JSON.parse(hex).data[0].embedding).toEqual({ blob: { bytes: 4, hex: 'eb010203' } });
  });

  it('completes a --write UPDATE whose index trigger calls qt_text()', () => {
    const out = runDb(tempDir, [
      'sql',
      '--write',
      '--json',
      "UPDATE chat_messages SET updatedAt = '2026-09-22T00:00:00.000Z' WHERE id = 'm-1'",
    ]);
    expect(JSON.parse(out).data.changes).toBe(1);
  });

  it('still serves --tables and --count from the same opener', () => {
    expect(runDb(tempDir, ['count', 'chat_messages']).trim()).toBe('2');
    expect(runDb(tempDir, ['tables'])).toContain('chat_messages');
  });
});

/**
 * `db sql` says what else a statement changes (refactor-5-1-cli.md §5.5): the
 * rows a cascade, a reference set to null or a trigger touches, which SQLite
 * leaves out of the statement's own `changes`.
 *
 * The database is a new instance's main database: every table of the schema
 * snapshot, encrypted, with its key file. Tables named `invented_…` stand for
 * shapes that schema does not have.
 */
describe('quilltap db sql: what else a statement would change', () => {
  const SNAPSHOT = require('../../../../migrations/bootstrap/current-schema.generated.json');
  const core = require(path.join(QUILLTAP_PKG, 'lib', 'cli-core.generated'));
  const output = require(path.join(QUILLTAP_PKG, 'lib', 'cli', 'output'));
  const { previewStatement } = require(path.join(QUILLTAP_PKG, 'lib', 'db-raw'));
  const PEPPER = Buffer.alloc(32, 7).toString('base64');
  const T = '2026-12-06T05:09:12.000Z';
  const DELETE_CHAT = "DELETE FROM chats WHERE id = 'pie-night'";
  let tempDir;
  let dbFile;

  const withDb = (work) => {
    const Database = loadDriver();
    const db = new Database(dbFile);
    try {
      core.prepareConnection(db, core.MAIN_DATABASE_CONNECTION, PEPPER);
      return work(db);
    } finally {
      db.close();
    }
  };
  const countOf = (table) => withDb((db) => db.prepare(`SELECT count(*) AS n FROM "${table}"`).get().n);
  const run = (...args) => {
    const r = require('child_process').spawnSync(process.execPath, [BIN, 'db', 'sql', '--data-dir', tempDir, ...args], { encoding: 'utf-8' });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  const envelope = (...args) => JSON.parse(run('--json', ...args).stdout);
  /** In-process, for the shapes: the preview and the warnings it gave. */
  const previewed = (statement, prepare = null) => {
    const sink = output.setCurrent(output.createOutput({ json: true }));
    try {
      return withDb((db) => {
        if (prepare) {
          const real = db.prepare.bind(db);
          db.prepare = (sql) => prepare(sql, real);
        }
        const data = previewStatement(db, statement);
        expect(db.inTransaction).toBe(false);
        return { ...data, warnings: sink.warnings.map((w) => w.code) };
      });
    } finally {
      output.resetCurrent();
    }
  };
  const nothingElse = { otherRows: {}, otherRowsMayChangeIn: [], warnings: [] };
  const unknown = { previewed: true, reason: null, otherRows: null, otherRowsMayChangeIn: null, warnings: ['OTHER_ROWS_UNKNOWN'] };

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-sql-others-'));
    const dataDir = path.join(tempDir, 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    dbFile = path.join(dataDir, 'quilltap.db');
    core.writeDbKeyFile(core.dbKeyPathFor(dataDir), core.wrapPepper(PEPPER, core.INTERNAL_PASSPHRASE));
    withDb((db) => {
      for (const { sql } of SNAPSHOT.databases.main.objects) db.exec(sql);
      const chat = db.prepare('INSERT INTO chats (id, userId, title, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)');
      chat.run('pie-night', 'u1', 'Pie night', T, T);
      chat.run('empty', 'u1', 'Nothing said', T, T);
      const message = db.prepare("INSERT INTO chat_messages (id, chatId, role, content, createdAt) VALUES (?, 'pie-night', 'USER', ?, ?)");
      for (const n of [1, 2, 3]) message.run(`m-${n}`, `Slice ${n}`, T);
      const chunk = db.prepare("INSERT INTO conversation_chunks (id, chatId, interchangeIndex, content, createdAt, updatedAt) VALUES (?, 'pie-night', ?, ?, ?, ?)");
      for (const n of [1, 2]) chunk.run(`c-${n}`, n, 'Pie.', T, T);
      db.exec(`
        CREATE TABLE invented_shelves (id TEXT PRIMARY KEY, title TEXT);
        CREATE TABLE invented_boxes (id TEXT PRIMARY KEY, shelfId TEXT REFERENCES invented_shelves(id) ON DELETE CASCADE);
        CREATE TABLE invented_coins (id TEXT PRIMARY KEY, boxId TEXT REFERENCES invented_boxes(id) ON DELETE CASCADE) WITHOUT ROWID;
        CREATE TABLE invented_labels (id TEXT PRIMARY KEY, shelfId TEXT REFERENCES invented_shelves(id) ON DELETE SET NULL);
        CREATE TABLE invented_tree (id TEXT PRIMARY KEY, parentId TEXT REFERENCES invented_tree(id) ON DELETE CASCADE);
        CREATE TABLE invented_tags (id TEXT PRIMARY KEY);
        CREATE TABLE invented_audit (tagId TEXT);
        CREATE TRIGGER invented_tags_ai AFTER INSERT ON invented_tags BEGIN INSERT INTO invented_audit VALUES (new.id); END;
        CREATE TABLE invented_log (id INTEGER PRIMARY KEY, line TEXT);
        CREATE TRIGGER invented_log_trim AFTER INSERT ON invented_log BEGIN DELETE FROM invented_log WHERE id <= new.id - 3; END;
        INSERT INTO invented_shelves VALUES ('full', ''), ('labelled', ''), ('bare', '');
        INSERT INTO invented_boxes VALUES ('b-1', 'full'), ('b-2', 'full');
        INSERT INTO invented_coins VALUES ('k-1', 'b-1'), ('k-2', 'b-1'), ('k-3', 'b-2');
        INSERT INTO invented_labels VALUES ('l-1', 'labelled');
        INSERT INTO invented_tree VALUES ('root', NULL), ('x', 'root'), ('y', 'root'), ('z', 'root');
        INSERT INTO invented_log (line) VALUES ('one'), ('two'), ('three');
      `);
    });
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("a dry-run delete of a chat reports the chunks the database ties to it, and not its messages, which stay", () => {
    const data = envelope('--dry-run', DELETE_CHAT).data;
    expect(data).toMatchObject({ previewed: true, changes: 1, reason: null, dryRun: true });
    expect(data.otherRows).toEqual({ conversation_chunks: -2 });
    const text = run('--dry-run', DELETE_CHAT).stdout;
    expect(text).toContain('this statement would change 1 row in the main database.');
    expect(text).toContain('It would also remove 2 rows from conversation_chunks.');
    expect(text).not.toContain('chat_messages');
    expect([countOf('chats'), countOf('conversation_chunks')]).toEqual([2, 2]);

    const real = envelope('--write', DELETE_CHAT);
    expect(real.data).toMatchObject({ changes: 1, otherRowsChanged: true });
    expect([countOf('chats'), countOf('conversation_chunks'), countOf('chat_messages')]).toEqual([1, 0, 3]);
  });

  it('a delete with nothing below it reports no other rows and counts nothing', () => {
    const statement = "DELETE FROM chats WHERE id = 'empty'";
    expect(envelope('--dry-run', statement).data).toMatchObject({ changes: 1, otherRows: {}, otherRowsMayChangeIn: [] });
    expect(run('--dry-run', statement).stdout.trim().split('\n')).toHaveLength(1);
    const counts = [];
    const watching = (sql, real) => {
      if (/count\(\*\)/i.test(sql)) counts.push(sql);
      return real(sql);
    };
    expect(previewed(statement, watching)).toMatchObject({ changes: 1, ...nothingElse });
    expect(counts).toEqual([]);
    previewed(DELETE_CHAT, watching);
    expect(counts).not.toEqual([]);
  });

  it("never lists the search index's own tables, or says other rows change, when only they do", () => {
    for (const statement of ["DELETE FROM chat_messages WHERE id = 'm-1'", "UPDATE chat_messages SET content = 'Crumbs' WHERE id = 'm-1'"]) {
      expect(previewed(statement)).toMatchObject({ changes: 1, ...nothingElse });
    }
    const real = envelope('--write', "DELETE FROM chat_messages WHERE id = 'm-1'");
    expect(real.data).toMatchObject({ changes: 1, otherRowsChanged: false });
    expect(real.warnings).toEqual([]);
  });

  it('follows a cascade two levels down', () => {
    expect(previewed("DELETE FROM invented_shelves WHERE id = 'full'")).toMatchObject({
      changes: 1, otherRows: { invented_boxes: -2, invented_coins: -3 },
    });
  });

  it('names the table where a reference is set to null, which no row count shows', () => {
    const statement = "DELETE FROM invented_shelves WHERE id = 'labelled'";
    expect(previewed(statement)).toMatchObject({ changes: 1, otherRows: {}, otherRowsMayChangeIn: ['invented_labels'] });
    expect(run('--dry-run', statement).stdout).toContain('Rows of invented_labels may change too');
    expect(withDb((db) => db.prepare('SELECT shelfId FROM invented_labels').get().shelfId)).toBe('labelled');
  });

  it('covers a RETURNING statement, previewed and run', () => {
    const statement = `${DELETE_CHAT} RETURNING id`;
    expect(envelope('--dry-run', statement).data).toMatchObject({ changes: 1, otherRows: { conversation_chunks: -2 } });
    const real = envelope('--write', statement);
    expect(real.data).toEqual([{ id: 'pie-night' }]);
    expect(real.warnings.map((w) => w.code)).toEqual(['OTHER_ROWS_CHANGED']);
  });

  it('counts rows a trigger adds, and what goes when a row is replaced or a table dropped', () => {
    const add = "INSERT INTO invented_tags VALUES ('pie')";
    expect(previewed(add)).toMatchObject({ changes: 1, otherRows: { invented_audit: 1 } });
    expect(run('--dry-run', add).stdout).toContain('It would also add 1 row to invented_audit.');
    expect(previewed("INSERT OR REPLACE INTO invented_shelves VALUES ('full', 'new')")).toMatchObject({
      changes: 1, otherRows: { invented_boxes: -2, invented_coins: -3 },
    });
    expect(previewed('DROP TABLE invented_shelves').otherRows).toEqual({ invented_boxes: -2, invented_coins: -3 });
    expect(previewed('DROP TABLE invented_tree')).toMatchObject({ previewed: true, warnings: [] });
  });

  it("reports what a cascade or a trigger does to the statement's own table", () => {
    expect(previewed("DELETE FROM invented_tree WHERE id = 'root'")).toMatchObject({ changes: 1, otherRows: { invented_tree: -3 } });
    // A log that trims itself: one line in, one line out.
    expect(previewed("INSERT INTO invented_log (line) VALUES ('four')")).toMatchObject({ changes: 1, otherRows: { invented_log: -1 } });
    // The replaced row and the cascaded ones cannot be told apart by a count.
    expect(previewed("INSERT OR REPLACE INTO invented_tree VALUES ('root', NULL)")).toMatchObject({
      changes: 1, otherRows: {}, otherRowsMayChangeIn: ['invented_tree'], warnings: [],
    });
    expect(previewed("INSERT INTO invented_tree VALUES ('w', 'root')")).toMatchObject({ changes: 1, ...nothingElse });
  });

  it('lists a table whose name only begins like a virtual one', () => {
    withDb((db) => db.exec(`
      CREATE VIRTUAL TABLE invented_notes USING fts5(content);
      CREATE TABLE invented_notes_real (id TEXT PRIMARY KEY, shelfId TEXT REFERENCES invented_shelves(id) ON DELETE CASCADE);
      INSERT INTO invented_notes_real VALUES ('n-1', 'bare');
    `));
    expect(previewed("DELETE FROM invented_shelves WHERE id = 'bare'")).toMatchObject({ changes: 1, otherRows: { invented_notes_real: -1 } });
  });

  it("Quilltap's own schema hides no table but the search index's map", () => {
    for (const { objects } of Object.values(SNAPSHOT.databases)) {
      const tables = objects.filter((o) => o.type === 'table');
      const virtual = tables.filter((o) => /^\s*CREATE VIRTUAL/i.test(o.sql)).map((o) => o.name);
      const companions = tables.map((o) => o.name).filter((name) => virtual.some((v) => name.startsWith(`${v}_`)));
      // A new one is either part of an index (add it to INDEX_COMPANION_TABLES) or badly named.
      expect(companions.filter((name) => !core.INDEX_COMPANION_TABLES.includes(name))).toEqual([]);
    }
  });

  it('a real run says that other rows changed with it', () => {
    const real = envelope('--write', DELETE_CHAT);
    expect(real.warnings.map((w) => w.code)).toEqual(['OTHER_ROWS_CHANGED']);
    const text = run('--write', "DELETE FROM invented_shelves WHERE id = 'labelled'");
    expect(text.stdout).toBe('Changes: 1\n');
    expect(text.stderr).toContain('--dry-run');
    expect(envelope('--write', "DELETE FROM chats WHERE id = 'empty'").data.otherRowsChanged).toBe(false);
  });

  it('does not advise a preview to someone who has just answered one', async () => {
    const { handlers } = require(path.join(QUILLTAP_PKG, 'lib', 'db-raw'));
    const sink = output.setCurrent(output.createOutput({ json: true }));
    try {
      await handlers.sql({ args: [DELETE_CHAT], flags: {} }, {
        instance: () => ({ dataDir: path.join(tempDir, 'data'), passphrase: '' }),
        refuseIfReadOnly() {},
        confirmWrite: async () => true,
      });
      expect(sink.warnings).toEqual([expect.objectContaining({ code: 'OTHER_ROWS_CHANGED' })]);
      expect(sink.warnings[0].message).not.toContain('--dry-run');
    } finally {
      output.resetCurrent();
    }
    expect(countOf('chats')).toBe(1);
  });

  it('a statement that fails, or is not previewed, has no report', () => {
    const failed = envelope('--dry-run', "INSERT INTO invented_shelves VALUES ('full', 'again')");
    expect(failed.error.code).toBe('SQL_ERROR');
    expect(failed.error.details).toBeUndefined();
    expect(previewed('VACUUM')).toMatchObject({ previewed: false, changes: null, otherRows: null, otherRowsMayChangeIn: null });
  });

  it.each([/total_changes/i, /table_list/i, /count\(\*\)/i])("still gives the statement's own result when the measurement fails at %s", (broken) => {
    expect(previewed(DELETE_CHAT, (sql, real) => {
      if (broken.test(sql)) throw new Error('disk I/O error');
      return real(sql);
    })).toEqual({ ...unknown, changes: 1 });
    expect(countOf('conversation_chunks')).toBe(2);
  });

  // Another SQLite may spell its programs otherwise. `EXPLAIN` has no promised
  // format, so a program that cannot be read is "unknown", never "nothing else".
  const rename = (from, to) => (op) => (op.opcode === from ? { ...op, opcode: to } : op);
  const dropColumn = (name) => (op) => {
    const { [name]: value, ...rest } = op;
    return { ...rest, renamed: value };
  };
  const NULLED = "DELETE FROM invented_shelves WHERE id = 'labelled'";
  const FAKES = [
    ['OpenWrite renamed', DELETE_CHAT, rename('OpenWrite', 'WriteOpen')],
    ['column p2 renamed', DELETE_CHAT, dropColumn('p2')],
    ['Insert renamed', NULLED, rename('Insert', 'InsertRow')],
    ['a root page that is no table', DELETE_CHAT, (op) => (op.opcode === 'OpenWrite' ? { ...op, p2: 999999 } : op)],
  ];
  it.each(FAKES)('says it does not know when the plan cannot be read: %s', (_what, statement, change) => {
    const faked = (sql, real) => {
      const stmt = real(sql);
      return /^EXPLAIN /.test(sql) ? { all: () => stmt.all().map(change) } : stmt;
    };
    expect(previewed(statement, faked)).toEqual({ ...unknown, changes: 1 });
  });

  it.each(FAKES)('and its self-check on a plan it knows finds the same: %s', (_what, _statement, change) => {
    // Every connection reads so, the self-check's own included, and the
    // statement itself has nothing below it that could give the fault away.
    const { prototype } = loadDriver();
    const { prepare } = prototype;
    prototype.prepare = function (sql, ...rest) {
      const stmt = prepare.call(this, sql, ...rest);
      return /^EXPLAIN /.test(sql) ? { all: () => stmt.all().map(change) } : stmt;
    };
    try {
      expect(previewed("DELETE FROM chats WHERE id = 'empty'")).toEqual({ ...unknown, changes: 1 });
    } finally {
      prototype.prepare = prepare;
    }
  });

  it('a RETURNING statement that was applied is not reported as failed when it cannot be measured', async () => {
    const { runRepl } = require(path.join(QUILLTAP_PKG, 'lib', 'db-raw'));
    const { PassThrough } = require('stream');
    const sink = output.setCurrent(output.createOutput({ json: true }));
    const errorLine = jest.spyOn(sink, 'errorLine');
    try {
      await withDbAsync(async (db) => {
        const real = db.prepare.bind(db);
        db.prepare = (sql) => {
          if (/SELECT changes\(\)/i.test(sql)) throw new Error('disk I/O error');
          return real(sql);
        };
        const input = new PassThrough();
        const done = runRepl(db, { dbPath: 'quilltap.db', writable: true, input, output: new PassThrough() });
        input.end(`${DELETE_CHAT} RETURNING id\n`);
        await done;
      });
      expect(errorLine).not.toHaveBeenCalled();
      expect(sink.warnings.map((w) => w.code)).toEqual(['OTHER_ROWS_UNKNOWN']);
    } finally {
      output.resetCurrent();
    }
    expect(countOf('chats')).toBe(1);
  });

  async function withDbAsync(work) {
    const Database = loadDriver();
    const db = new Database(dbFile);
    try {
      core.prepareConnection(db, core.MAIN_DATABASE_CONNECTION, PEPPER);
      await work(db);
    } finally {
      db.close();
    }
  }
});
