/**
 * @jest-environment node
 *
 * Unit tests for the Brahma Console's read-only SQL handler (`executeRunSqlTool`).
 *
 * The load-bearing guarantee is read-only enforcement. We cover all three
 * defense layers: the keyword/statement pre-scan, the authoritative
 * `better-sqlite3` `stmt.readonly` check (driven in isolation with a stub
 * statement that reports `readonly: false` for an otherwise-allowed SELECT),
 * and the `max_rows` cap. Plus database routing, degraded-handle handling, and
 * row shaping (BLOB → placeholder, columns even for empty results).
 *
 * Strategy: real in-memory SQLite via the native binding (not the jest mock
 * stub), wired into the handler by mocking the three raw-database accessors.
 * The `@jest-environment node` docblock is mandatory for real-binding suites —
 * it keeps native Buffers off the jsdom realm boundary that segfaults SQLCipher.
 */

import path from 'path';

// ---------------------------------------------------------------------------
// Load the real native SQLite driver (not the jest mock alias).
//
// Path-based requires come first because they bypass jest's moduleNameMapper;
// the bare names are mapped to __mocks__/better-sqlite3.ts in the unit config,
// so a bare require can silently hand back the mock (whose statements never
// report readonly:true, which trips the handler's fail-closed guard). The
// probe below rejects any candidate that isn't a real binding.
// ---------------------------------------------------------------------------
function loadDriver() {
  const repoRoot = path.join(__dirname, '..', '..', '..', '..');
  const candidates = [
    () => require(path.join(repoRoot, 'packages', 'quilltap', 'node_modules', 'better-sqlite3-multiple-ciphers')),
    () => require(path.join(repoRoot, 'node_modules', 'better-sqlite3')),
    () => require('better-sqlite3-multiple-ciphers'),
  ];
  for (const candidate of candidates) {
    try {
      const Driver = candidate();
      const probe = new Driver(':memory:');
      const isReal = probe.prepare('SELECT 1').readonly === true;
      probe.close();
      if (isReal) return Driver;
    } catch {
      // try the next candidate
    }
  }
  throw new Error('run-sql-handler.test: no real SQLite binding available (only the jest mock resolved)');
}
const Database = loadDriver();
type DatabaseInstance = ReturnType<typeof Database>;

// ── Mocks (bare factories; configured in beforeEach via jest.mocked) ──────────
jest.mock('@/lib/logger', () => {
  const l = {
    child: jest.fn(),
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
  l.child.mockReturnValue(l);
  return { logger: l };
});

// The read-only connection module imports the bare driver name, which jest maps
// to a stub; hand it the real binding so file-backed handles can be reopened.
jest.mock('better-sqlite3', () => ({ __esModule: true, default: loadDriver() }));

jest.mock('@/lib/database/backends/sqlite/client', () => ({
  getRawDatabase: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/llm-logs-client', () => ({
  getRawLLMLogsDatabase: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/mount-index-client', () => ({
  getRawMountIndexDatabase: jest.fn(),
}));

// ── Imports (after mocks) ─────────────────────────────────────────────────────
import { executeRunSqlTool, fitToBudget } from '../run-sql-handler';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawLLMLogsDatabase } from '@/lib/database/backends/sqlite/llm-logs-client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';

import { applySqlcipherKey } from '@/lib/database/backends/sqlite/sqlcipher-key';
import { getReadonlyQueryClient, closeReadonlyQueryClients } from '@/lib/database/backends/sqlite/readonly-query-client';

const CTX = { userId: 'user-1' };

let mainDb: DatabaseInstance;
let llmLogsDb: DatabaseInstance;
let mountIndexDb: DatabaseInstance;

beforeEach(() => {
  jest.clearAllMocks();

  // main DB: a notes table (writable target) + a memories table with a BLOB.
  mainDb = new Database(':memory:');
  mainDb.exec(`
    CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT);
    CREATE TABLE memories (id TEXT, importance REAL, embedding BLOB);
    CREATE TABLE api_keys (id TEXT PRIMARY KEY, provider TEXT, key_value TEXT NOT NULL);
    CREATE INDEX idx_api_keys_provider ON api_keys (provider);
    CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT, passwordHash TEXT);
    CREATE TABLE plugin_configs (id TEXT PRIMARY KEY, pluginName TEXT, config TEXT);
    INSERT INTO api_keys VALUES ('k1', 'OPENAI', 'sk-test-value');
    INSERT INTO users VALUES ('u1', 'operator', 'hash');
    INSERT INTO plugin_configs VALUES ('p1', 'qtap-plugin-mcp', '{"servers":[]}');
  `);
  const insertNote = mainDb.prepare('INSERT INTO notes (body) VALUES (?)');
  for (let i = 0; i < 5; i++) insertNote.run(`note-${i}`);
  mainDb
    .prepare('INSERT INTO memories (id, importance, embedding) VALUES (?, ?, ?)')
    .run('m1', 0.7, Buffer.from(new Uint8Array([1, 2, 3, 4])));

  // llm-logs DB: a distinguishing table to prove routing.
  llmLogsDb = new Database(':memory:');
  llmLogsDb.exec('CREATE TABLE llm_logs (id TEXT, marker TEXT)');
  llmLogsDb.prepare('INSERT INTO llm_logs (id, marker) VALUES (?, ?)').run('l1', 'LLMLOGS');

  // mount-index DB: a distinguishing table to prove routing.
  mountIndexDb = new Database(':memory:');
  mountIndexDb.exec('CREATE TABLE doc_mount_documents (fileId TEXT, marker TEXT)');
  mountIndexDb.prepare('INSERT INTO doc_mount_documents (fileId, marker) VALUES (?, ?)').run('f1', 'MOUNTINDEX');

  jest.mocked(getRawDatabase).mockReturnValue(mainDb as never);
  jest.mocked(getRawLLMLogsDatabase).mockReturnValue(llmLogsDb as never);
  jest.mocked(getRawMountIndexDatabase).mockReturnValue(mountIndexDb as never);
});

afterEach(() => {
  mainDb?.close();
  llmLogsDb?.close();
  mountIndexDb?.close();
});

describe('executeRunSqlTool — read-only guard', () => {
  const writeQueries: Array<[string, string]> = [
    ['UPDATE', "UPDATE notes SET body = 'x'"],
    ['DELETE', 'DELETE FROM notes'],
    ['INSERT', "INSERT INTO notes (body) VALUES ('x')"],
    ['DROP', 'DROP TABLE notes'],
    ['ALTER', 'ALTER TABLE notes ADD COLUMN extra TEXT'],
    ['CREATE', 'CREATE TABLE t (id INTEGER)'],
    ['VACUUM', 'VACUUM'],
    ['REINDEX', 'REINDEX'],
    ['mutating PRAGMA', 'PRAGMA journal_mode = WAL'],
    ['PRAGMA rekey function form', "PRAGMA rekey('x')"],
    ['PRAGMA key function form', "PRAGMA key('x')"],
    ['PRAGMA query_only function form', 'PRAGMA query_only(1)'],
    ['PRAGMA writable_schema function form', 'PRAGMA writable_schema(1)'],
    ['PRAGMA foreign_keys function form', 'PRAGMA foreign_keys(0)'],
    ['PRAGMA cipher assignment', "PRAGMA cipher='x'"],
    ['lowercase PRAGMA assignment', 'pragma query_only = 1'],
    ['allowlisted PRAGMA with assignment', 'PRAGMA table_info = 1'],
    ['allowlisted PRAGMA with two arguments', 'PRAGMA table_info(a, b)'],
    ['non-allowlisted pragma table-valued function', "SELECT * FROM pragma_journal_mode"],
    ['multi-statement', 'SELECT 1; DELETE FROM notes'],
    ['CTE wrapping a write', 'WITH x AS (SELECT 1) DELETE FROM notes'],
  ];

  for (const [label, sql] of writeQueries) {
    it(`rejects ${label}`, async () => {
      const result = await executeRunSqlTool({ sql }, CTX);
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBeTruthy();
    });
  }

  const readQueries: Array<[string, string]> = [
    ['SELECT', 'SELECT id, body FROM notes ORDER BY id'],
    ['WITH … SELECT', 'WITH t AS (SELECT 1 AS n) SELECT n FROM t'],
    ['EXPLAIN', 'EXPLAIN SELECT * FROM notes'],
    ['read-only PRAGMA', 'PRAGMA table_info(memories)'],
    ['quoted PRAGMA argument', "PRAGMA table_info('memories')"],
    ['pragma table-valued function', "SELECT name FROM pragma_table_info('memories')"],
  ];

  for (const [label, sql] of readQueries) {
    it(`allows ${label}`, async () => {
      const result = await executeRunSqlTool({ sql }, CTX);
      expect(result.success).toBe(true);
    });
  }

  it('allows a scalar REPLACE() function call (not the INSERT OR REPLACE statement)', async () => {
    const result = await executeRunSqlTool(
      { sql: "SELECT REPLACE(body, 'note', 'item') AS renamed FROM notes LIMIT 1" },
      CTX
    );
    expect(result.success).toBe(true);
    if (result.success) expect(result.rows[0].renamed).toBe('item-0');
  });

  it('fails closed via the stmt.readonly check when a SELECT prepares to a non-readonly statement', async () => {
    // A statement that sails past the keyword pre-scan (leading SELECT, no
    // forbidden keyword) but whose prepared form reports readonly:false. This
    // isolates layer 2 — the authoritative better-sqlite3 guard.
    const stubDb = {
      prepare: jest.fn().mockReturnValue({ readonly: false, reader: false }),
    };
    jest.mocked(getRawDatabase).mockReturnValue(stubDb as never);

    const result = await executeRunSqlTool({ sql: 'SELECT writes_somehow()' }, CTX);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toMatch(/read-only/i);
  });

  it('documents the guard basis: a real prepared write reports readonly === false', () => {
    expect(mainDb.prepare("INSERT INTO notes (body) VALUES ('z')").readonly).toBe(false);
    expect(mainDb.prepare('SELECT * FROM notes').readonly).toBe(true);
  });
});

describe('executeRunSqlTool — withheld tables', () => {
  const reads: Array<[string, string]> = [
    ['a plain read', 'SELECT key_value FROM api_keys'],
    ['an upper-case, quoted, schema-qualified name', 'SELECT * FROM main."API_KEYS"'],
    ['a bracketed name', 'SELECT * FROM [api_keys]'],
    ['a string-literal table name', "SELECT * FROM 'api_keys'"],
    ['a subquery', 'SELECT (SELECT key_value FROM api_keys LIMIT 1) AS v'],
    ['a CTE', 'WITH k AS (SELECT * FROM api_keys) SELECT * FROM k'],
    ['a join', 'SELECT n.body, a.key_value FROM notes n JOIN api_keys a'],
    ['an index-only read', "SELECT provider FROM api_keys WHERE provider = 'OPENAI'"],
    ['a count', 'SELECT COUNT(*) FROM api_keys'],
    ['the users table', 'SELECT passwordHash FROM users'],
    ['the plugin_configs table', 'SELECT config FROM plugin_configs'],
  ];
  for (const [label, sql] of reads) {
    it(`refuses ${label}`, async () => {
      const result = await executeRunSqlTool({ sql }, CTX);
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toMatch(/does not expose/);
    });
  }

  it('still reads the other tables, and the schema of a withheld one', async () => {
    expect((await executeRunSqlTool({ sql: 'SELECT body FROM notes' }, CTX)).success).toBe(true);
    const columns = await executeRunSqlTool({ sql: "SELECT name FROM pragma_table_info('api_keys')" }, CTX);
    expect(columns.success).toBe(true);
    const master = await executeRunSqlTool({ sql: "SELECT name FROM sqlite_master WHERE type = 'table'" }, CTX);
    expect(master.success).toBe(true);
  });

  it('refuses an equality lookup on a withheld table by its primary key (#658)', async () => {
    const result = await executeRunSqlTool({ sql: "SELECT * FROM api_keys WHERE id = 'k1'" }, CTX);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toMatch(/does not expose/);
  });

  describe('equality lookups on exposed tables (#658)', () => {
    beforeEach(() => {
      mainDb.exec(`
        CREATE TABLE things (id TEXT PRIMARY KEY, body TEXT, kind TEXT);
        CREATE INDEX idx_things_kind ON things (kind);
        CREATE TABLE parts (id TEXT PRIMARY KEY, thingId TEXT, label TEXT);
        CREATE INDEX idx_parts_thing ON parts (thingId);
        INSERT INTO things VALUES ('a', 'body-a', 'gear'), ('b', 'body-b', 'spring');
        INSERT INTO parts VALUES ('p1', 'a', 'cog'), ('p2', 'b', 'coil');
      `);
    });

    it('marks an index equality seek with SQLite\'s OPFLAG_SEEKEQ (0x02), the case the guard must allow', () => {
      const program = mainDb.prepare("EXPLAIN SELECT body FROM things WHERE id = 'a'").all() as Array<{
        opcode: string;
        p5: number;
      }>;
      const opens = program.filter((op) => op.opcode === 'OpenRead');
      expect(opens.some((op) => (Number(op.p5) & 0x02) !== 0)).toBe(true);
    });

    it('reads a row by its text primary key', async () => {
      const result = await executeRunSqlTool({ sql: "SELECT body FROM things WHERE id = 'a'" }, CTX);
      expect(result.success).toBe(true);
      if (result.success) expect(result.rows).toEqual([{ body: 'body-a' }]);
    });

    it('reads rows through a secondary index', async () => {
      const result = await executeRunSqlTool({ sql: "SELECT id FROM things WHERE kind = 'spring'" }, CTX);
      expect(result.success).toBe(true);
      if (result.success) expect(result.rows).toEqual([{ id: 'b' }]);
    });

    it('joins two exposed tables on an indexed key', async () => {
      const result = await executeRunSqlTool(
        { sql: "SELECT t.body, p.label FROM things t JOIN parts p ON p.thingId = t.id WHERE t.id = 'a'" },
        CTX
      );
      expect(result.success).toBe(true);
      if (result.success) expect(result.rows).toEqual([{ body: 'body-a', label: 'cog' }]);
    });
  });

  it('leaves the other databases alone', async () => {
    llmLogsDb.exec("CREATE TABLE api_keys (id TEXT); INSERT INTO api_keys VALUES ('x')");
    const result = await executeRunSqlTool({ sql: 'SELECT id FROM api_keys', database: 'llm-logs' }, CTX);
    expect(result.success).toBe(true);
  });
});

describe('executeRunSqlTool — dedicated read-only connection', () => {
  it('runs file-backed queries on a separate read-only handle', async () => {
    const fs = require('fs');
    const os = require('os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-sql-ro-'));
    const file = path.join(dir, 'db.sqlite');
    const rw = new Database(file);
    applySqlcipherKey(rw);
    rw.exec("CREATE TABLE t (id INTEGER); INSERT INTO t VALUES (1);");
    jest.mocked(getRawDatabase).mockReturnValue(rw as never);
    try {
      const result = await executeRunSqlTool({ sql: 'SELECT id FROM t' }, CTX);
      expect(result.success).toBe(true);
      const ro = getReadonlyQueryClient(rw as never);
      expect(ro).not.toBeNull();
      expect(ro).not.toBe(rw);
      expect(() => ro!.exec('INSERT INTO t VALUES (2)')).toThrow();
    } finally {
      closeReadonlyQueryClients();
      rw.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('executeRunSqlTool — database routing', () => {
  it('routes database:"main" to the main accessor', async () => {
    const result = await executeRunSqlTool({ sql: 'SELECT body FROM notes LIMIT 1', database: 'main' }, CTX);
    expect(result.success).toBe(true);
    if (result.success) expect(result.database).toBe('main');
    expect(getRawDatabase).toHaveBeenCalled();
  });

  it('routes database:"llm-logs" to the llm-logs accessor', async () => {
    const result = await executeRunSqlTool({ sql: 'SELECT marker FROM llm_logs', database: 'llm-logs' }, CTX);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.database).toBe('llm-logs');
      expect(result.rows[0].marker).toBe('LLMLOGS');
    }
    expect(getRawLLMLogsDatabase).toHaveBeenCalled();
  });

  it('routes database:"mount-index" to the mount-index accessor', async () => {
    const result = await executeRunSqlTool(
      { sql: 'SELECT marker FROM doc_mount_documents', database: 'mount-index' },
      CTX
    );
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.database).toBe('mount-index');
      expect(result.rows[0].marker).toBe('MOUNTINDEX');
    }
    expect(getRawMountIndexDatabase).toHaveBeenCalled();
  });

  it('defaults to the main database when no database is given', async () => {
    const result = await executeRunSqlTool({ sql: 'SELECT body FROM notes LIMIT 1' }, CTX);
    expect(result.success).toBe(true);
    if (result.success) expect(result.database).toBe('main');
  });

  it('returns a clean error (not a throw) for a degraded/null handle', async () => {
    jest.mocked(getRawLLMLogsDatabase).mockReturnValue(null);
    const result = await executeRunSqlTool({ sql: 'SELECT 1', database: 'llm-logs' }, CTX);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toMatch(/not available/i);
  });
});

describe('executeRunSqlTool — shaping', () => {
  it('replaces BLOB columns with a <blob: N bytes> placeholder', async () => {
    const result = await executeRunSqlTool({ sql: 'SELECT id, importance, embedding FROM memories' }, CTX);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.rows[0].embedding).toBe('<blob: 4 bytes>');
      expect(result.rows[0].importance).toBe(0.7);
    }
  });

  it('can still test BLOB presence with IS NOT NULL', async () => {
    const result = await executeRunSqlTool(
      { sql: 'SELECT COUNT(*) AS n FROM memories WHERE embedding IS NOT NULL' },
      CTX
    );
    expect(result.success).toBe(true);
    if (result.success) expect(result.rows[0].n).toBe(1);
  });

  it('sets truncated:true and caps rowCount when the result exceeds max_rows', async () => {
    const result = await executeRunSqlTool({ sql: 'SELECT id FROM notes ORDER BY id', max_rows: 2 }, CTX);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.rowCount).toBe(2);
      expect(result.rows).toHaveLength(2);
      expect(result.truncated).toBe(true);
    }
  });

  it('sets truncated:false when the result fits under max_rows', async () => {
    const result = await executeRunSqlTool({ sql: 'SELECT id FROM notes ORDER BY id', max_rows: 100 }, CTX);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.rowCount).toBe(5);
      expect(result.truncated).toBe(false);
    }
  });

  it('populates columns even when the result set is empty', async () => {
    const result = await executeRunSqlTool({ sql: 'SELECT id, body FROM notes WHERE 1 = 0' }, CTX);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.rows).toHaveLength(0);
      expect(result.columns).toEqual(['id', 'body']);
    }
  });
});

describe('executeRunSqlTool — input validation', () => {
  it('rejects an empty sql string', async () => {
    const result = await executeRunSqlTool({ sql: '' }, CTX);
    expect(result.success).toBe(false);
  });

  it('rejects max_rows above the hard cap (1000)', async () => {
    const result = await executeRunSqlTool({ sql: 'SELECT 1', max_rows: 5000 }, CTX);
    expect(result.success).toBe(false);
  });

  it('rejects a missing sql argument', async () => {
    const result = await executeRunSqlTool({}, CTX);
    expect(result.success).toBe(false);
  });

  it('returns a clean error for a SQL syntax error (errors are data, not throws)', async () => {
    const result = await executeRunSqlTool({ sql: 'SELECT * FROM no_such_table' }, CTX);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toMatch(/SQL error/i);
  });
});

describe('fitToBudget — result size budget', () => {
  it('leaves a small result untouched', () => {
    const rows = [{ a: 'short' }];
    expect(fitToBudget(rows)).toEqual({ rows, clippedCells: 0, droppedRows: 0 });
  });

  it('shortens long text cells before dropping any rows', () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({ id: i, content: 'x'.repeat(5000) }));
    const fitted = fitToBudget(rows);
    expect(fitted.droppedRows).toBe(0);
    expect(fitted.clippedCells).toBe(10);
    expect(String(fitted.rows[0].content)).toMatch(/\[5000 chars; select substr\(content/);
    expect(fitted.note).toMatch(/shortened/);
  });

  it('drops trailing rows when shortening is not enough, and says so', () => {
    const rows = Array.from({ length: 400 }, (_, i) => ({ id: i, a: 'y'.repeat(500), b: 'z'.repeat(500) }));
    const fitted = fitToBudget(rows);
    expect(fitted.droppedRows).toBeGreaterThan(0);
    expect(JSON.stringify(fitted.rows).length).toBeLessThanOrEqual(24_000);
    expect(fitted.rows[0].id).toBe(0);
    expect(fitted.note).toMatch(/only the first \d+ of 400 rows fit/);
  });
});

describe('executeRunSqlTool — self-correcting schema errors (research kit §5.8)', () => {
  it('answers a wrong column with the referenced table\'s real columns', async () => {
    const result = await executeRunSqlTool({ sql: 'SELECT title FROM notes' }, CTX);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toContain('Real columns — notes: id, body.');
  });

  it('answers a wrong table with this database\'s tables', async () => {
    const result = await executeRunSqlTool({ sql: 'SELECT * FROM note' }, CTX);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toContain('Tables in main: memories, notes.');
  });

  it('names the database a table lives in when it is asked for in the wrong one', async () => {
    const result = await executeRunSqlTool({ sql: 'SELECT * FROM llm_logs' }, CTX);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toContain('`llm_logs` is in the llm-logs database; pass database: "llm-logs".');
  });
});

describe('executeRunSqlTool — the qt_documents view', () => {
  it('is made on the read-only mount-index connection and joins store, path and text', async () => {
    const fs = require('fs');
    const os = require('os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-sql-view-'));
    const file = path.join(dir, 'mount-index.sqlite');
    const rw = new Database(file);
    applySqlcipherKey(rw);
    rw.exec(`
      CREATE TABLE doc_mount_points (id TEXT PRIMARY KEY, name TEXT);
      CREATE TABLE doc_mount_file_links (mountPointId TEXT, relativePath TEXT, fileId TEXT, extractedText TEXT, lastModified TEXT);
      CREATE TABLE doc_mount_documents (fileId TEXT, content TEXT);
      INSERT INTO doc_mount_points VALUES ('mp-1', 'Estate Lore');
      INSERT INTO doc_mount_file_links VALUES ('mp-1', 'Places/Inn.md', 'f-1', NULL, '2026-11-01');
      INSERT INTO doc_mount_file_links VALUES ('mp-1', 'Letters/old.pdf', 'f-2', 'extracted words', '2026-10-01');
      INSERT INTO doc_mount_documents VALUES ('f-1', 'The inn by the quay.');
    `);
    jest.mocked(getRawMountIndexDatabase).mockReturnValue(rw as never);
    try {
      const result = await executeRunSqlTool(
        { sql: 'SELECT store, path, text FROM qt_documents ORDER BY path', database: 'mount-index' },
        CTX
      );
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.rows).toEqual([
          { store: 'Estate Lore', path: 'Letters/old.pdf', text: 'extracted words' },
          { store: 'Estate Lore', path: 'Places/Inn.md', text: 'The inn by the quay.' },
        ]);
      }
      // Nothing was written to the database file itself.
      expect(rw.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name = 'qt_documents'").get()).toEqual({ n: 0 });
    } finally {
      closeReadonlyQueryClients();
      rw.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
