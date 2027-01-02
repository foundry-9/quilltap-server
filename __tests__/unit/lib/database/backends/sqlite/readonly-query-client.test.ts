/**
 * The read-only query connection — the handle model-authored SQL (`run_sql`)
 * actually runs on when the database is a file.
 *
 * Regression: `run_sql` tells the model that `REGEXP` works on the LLM logs
 * database, and the logs' own read-write connection does register it, but the
 * read-only twin opened here registered only `qt_text`. Every `REGEXP` query
 * the model wrote against a real instance failed with "no such function:
 * REGEXP". The read-only connection now gets whatever its database's own
 * connection gets.
 *
 * Everything else in this file pins what the connection already did: a
 * separate read-only handle to the same file, cached per file, keyed, with
 * `qt_text`, a one-time `prepare` hook, and a null answer (never a throw) when
 * it cannot be opened.
 */

import path from 'path';
import os from 'os';
import fs from 'fs';
import type { Database as DatabaseType } from 'better-sqlite3';

import {
  getReadonlyQueryClient,
  closeReadonlyQueryClients,
} from '@/lib/database/backends/sqlite/readonly-query-client';
import {
  getLLMLogsSQLiteClient,
  closeLLMLogsSQLiteClient,
  getRawLLMLogsDatabase,
} from '@/lib/database/backends/sqlite/llm-logs-client';
import {
  getMountIndexSQLiteClient,
  closeMountIndexSQLiteClient,
} from '@/lib/database/backends/sqlite/mount-index-client';
import { applySqlcipherKey } from '@/lib/database/backends/sqlite/sqlcipher-key';
import { loadLLMLogsConfig, loadMountIndexConfig } from '@/lib/database/config';
import { executeRunSqlTool } from '@/lib/tools/handlers/run-sql-handler';
import { logger } from '@/lib/logger';

// The connection modules import the bare driver name, which the unit config
// maps to a stub; hand them the real binding by absolute path
// (TESTING_GUIDE.md).
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')),
}));

jest.mock('@/lib/logger', () => {
  const mockChildren: Record<string, Record<string, jest.Mock>> = {};
  const child = jest.fn((context: Record<string, unknown>) => {
    const key = String(context?.module ?? context?.context ?? '');
    mockChildren[key] ??= { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    return mockChildren[key];
  });
  return { logger: { child, debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() } };
});

jest.mock('@/lib/utils/sleep', () => ({ sleepSync: jest.fn() }));

// Load the real binding by ABSOLUTE root path (see TESTING_GUIDE.md).
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

type ModuleLog = Record<'debug' | 'info' | 'warn' | 'error', jest.Mock>;
const log = (logger.child as unknown as (context: { module: string }) => ModuleLog)({
  module: 'database:readonly-query-client',
});

const ENV_KEYS = [
  'QUILLTAP_DATA_DIR',
  'SQLITE_WAL_MODE',
  'SQLITE_BUSY_TIMEOUT',
  'SQLITE_SYNCHRONOUS',
  'SQLITE_CACHE_SIZE',
  'ENCRYPTION_MASTER_PEPPER',
] as const;

const globals = globalThis as unknown as Record<string, unknown>;
const SIBLING_GLOBAL_KEYS = [
  '__quilltapMountIndexDatabase',
  '__quilltapMountIndexDegraded',
  '__quilltapLLMLogsDatabase',
  '__quilltapLLMLogsDegraded',
];

let tmpDir: string;
let savedEnv: Record<string, string | undefined>;
const opened: DatabaseType[] = [];

/** A keyed, file-backed read-write handle that belongs to no sibling client. */
function openOrdinaryDatabase(name = 'ordinary.db'): DatabaseType {
  const rw: DatabaseType = new Database(path.join(tmpDir, name));
  applySqlcipherKey(rw);
  rw.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, body TEXT); INSERT INTO t (body) VALUES ('first')");
  opened.push(rw);
  return rw;
}

function openLLMLogs(): DatabaseType {
  const rw = getLLMLogsSQLiteClient(loadLLMLogsConfig());
  if (!rw) throw new Error('LLM logs failed to open');
  rw.exec(`
    CREATE TABLE log_entries (id TEXT PRIMARY KEY, message TEXT);
    INSERT INTO log_entries VALUES ('e1', 'The locksmith came at dawn.');
    INSERT INTO log_entries VALUES ('e2', 'A lockpick lay on the sill.');
    INSERT INTO log_entries VALUES ('e3', 'Nothing of note.');
  `);
  return rw;
}

beforeEach(() => {
  savedEnv = {};
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-readonly-query-'));
  // The instance's base directory: the sibling databases open in its data/.
  process.env.QUILLTAP_DATA_DIR = tmpDir;
  process.env.ENCRYPTION_MASTER_PEPPER = Buffer.alloc(32, 11).toString('base64');
  for (const key of SIBLING_GLOBAL_KEYS) globals[key] = undefined;
  jest.clearAllMocks();
});

afterEach(() => {
  closeReadonlyQueryClients();
  closeLLMLogsSQLiteClient();
  closeMountIndexSQLiteClient();
  for (const db of opened.splice(0)) {
    if (db.open) db.close();
  }
  for (const key of SIBLING_GLOBAL_KEYS) globals[key] = undefined;
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('getReadonlyQueryClient', () => {
  it('answers null for an in-memory handle', () => {
    const memory: DatabaseType = new Database(':memory:');
    opened.push(memory);

    expect(getReadonlyQueryClient(memory)).toBeNull();
  });

  it('opens a separate, keyed, read-only connection to the same file', () => {
    const rw = openOrdinaryDatabase();

    const ro = getReadonlyQueryClient(rw);

    expect(ro).not.toBeNull();
    expect(ro).not.toBe(rw);
    expect(ro!.readonly).toBe(true);
    expect(ro!.name).toBe(rw.name);
    expect(ro!.prepare('SELECT body FROM t').all()).toEqual([{ body: 'first' }]);
    expect(log.debug).toHaveBeenCalledWith('Opened read-only query connection', { path: rw.name });
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('cannot write, whatever the statement', () => {
    const ro = getReadonlyQueryClient(openOrdinaryDatabase())!;

    expect(() => ro.exec("INSERT INTO t (body) VALUES ('second')")).toThrow();
    expect(() => ro.exec('CREATE TABLE u (id INTEGER)')).toThrow();
    expect(ro.pragma('query_only', { simple: true })).toBe(1);
  });

  it('sees what the read-write handle commits afterwards', () => {
    const rw = openOrdinaryDatabase();
    const ro = getReadonlyQueryClient(rw)!;

    rw.exec("INSERT INTO t (body) VALUES ('second')");

    expect(ro.prepare('SELECT count(*) AS n FROM t').get()).toEqual({ n: 2 });
  });

  it('waits five seconds on a busy database', () => {
    const ro = getReadonlyQueryClient(openOrdinaryDatabase())!;

    expect(ro.pragma('busy_timeout', { simple: true })).toBe(5000);
  });

  it('has the text codec function', () => {
    const ro = getReadonlyQueryClient(openOrdinaryDatabase())!;

    expect(ro.prepare("SELECT qt_text('plain words') AS text").get()).toEqual({ text: 'plain words' });
  });

  it('keeps one connection per file', () => {
    const first = openOrdinaryDatabase('one.db');
    const second = openOrdinaryDatabase('two.db');

    const roFirst = getReadonlyQueryClient(first);

    expect(getReadonlyQueryClient(first)).toBe(roFirst);
    expect(getReadonlyQueryClient(second)).not.toBe(roFirst);
  });

  it('replaces a cached connection that was closed behind its back', () => {
    const rw = openOrdinaryDatabase();
    const stale = getReadonlyQueryClient(rw)!;
    stale.close();

    const fresh = getReadonlyQueryClient(rw);

    expect(fresh).not.toBe(stale);
    expect(fresh!.open).toBe(true);
  });

  describe('the prepare hook', () => {
    it('runs once, when the connection is opened, and may make temporary objects', () => {
      const rw = openOrdinaryDatabase();
      const prepare = jest.fn((db: DatabaseType) => {
        db.exec('CREATE TEMP VIEW t_bodies AS SELECT body FROM t');
      });

      const ro = getReadonlyQueryClient(rw, { prepare })!;
      getReadonlyQueryClient(rw, { prepare });

      expect(prepare).toHaveBeenCalledTimes(1);
      expect(ro.prepare('SELECT body FROM t_bodies').all()).toEqual([{ body: 'first' }]);
      // Nothing reached the file.
      expect(rw.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name = 't_bodies'").get()).toEqual({ n: 0 });
    });

    it('is not fatal: a failure is a warning and the connection is still used', () => {
      const rw = openOrdinaryDatabase();

      const ro = getReadonlyQueryClient(rw, {
        prepare: () => {
          throw new Error('no such table: elsewhere');
        },
      });

      expect(ro).not.toBeNull();
      expect(ro!.prepare('SELECT body FROM t').all()).toEqual([{ body: 'first' }]);
      expect(log.warn.mock.calls).toEqual([
        [
          'Read-only query connection preparation failed; continuing without it',
          { path: rw.name, error: 'no such table: elsewhere' },
        ],
      ]);
    });
  });

  it('answers null, with a warning, for a file it cannot read', () => {
    const garbage = path.join(tmpDir, 'garbage.db');
    fs.writeFileSync(garbage, Buffer.alloc(8192, 0x58));

    const ro = getReadonlyQueryClient({ name: garbage, open: true } as unknown as DatabaseType);

    expect(ro).toBeNull();
    expect(log.warn.mock.calls).toEqual([
      ['Could not open read-only query connection', { path: garbage, error: expect.any(String) }],
    ]);
  });

  it('does not cache a connection it could not open', () => {
    const file = path.join(tmpDir, 'late.db');
    fs.writeFileSync(file, Buffer.alloc(8192, 0x58));
    expect(getReadonlyQueryClient({ name: file, open: true } as unknown as DatabaseType)).toBeNull();

    fs.rmSync(file);
    const rw = openOrdinaryDatabase('late.db');

    expect(getReadonlyQueryClient(rw)).not.toBeNull();
  });
});

describe('closeReadonlyQueryClients', () => {
  it('closes every cached connection and forgets them', () => {
    const rw = openOrdinaryDatabase();
    const ro = getReadonlyQueryClient(rw)!;

    closeReadonlyQueryClients();

    expect(ro.open).toBe(false);
    expect(log.debug).toHaveBeenCalledWith('Closed read-only query connection', { path: rw.name });
    const reopened = getReadonlyQueryClient(rw);
    expect(reopened).not.toBe(ro);
    expect(reopened!.open).toBe(true);
  });

  it('never throws, open connections or none', () => {
    expect(() => closeReadonlyQueryClients()).not.toThrow();

    getReadonlyQueryClient(openOrdinaryDatabase())!.close();

    expect(() => closeReadonlyQueryClients()).not.toThrow();
  });
});

describe('SQL functions on the read-only connection', () => {
  const regexpQuery = (db: DatabaseType) => () => db.prepare("SELECT 'abc' REGEXP 'b' AS hit").get();

  it('gives a database with no extra functions none', () => {
    const ro = getReadonlyQueryClient(openOrdinaryDatabase())!;

    expect(regexpQuery(ro)).toThrow(/no such function: REGEXP/i);
  });

  it('gives the mount index none, as on its own connection', () => {
    const config = loadMountIndexConfig();
    // It is not made by opening it (S15.P22).
    fs.mkdirSync(path.dirname(config.path), { recursive: true });
    fs.writeFileSync(config.path, '');
    const rw = getMountIndexSQLiteClient(config)!;

    const ro = getReadonlyQueryClient(rw)!;

    expect(regexpQuery(rw)).toThrow(/no such function: REGEXP/i);
    expect(regexpQuery(ro)).toThrow(/no such function: REGEXP/i);
  });

  describe('regression: REGEXP on the LLM logs database', () => {
    it('evaluates REGEXP on the read-only connection to a file-backed logs database', () => {
      const rw = openLLMLogs();

      const ro = getReadonlyQueryClient(rw)!;

      expect(ro).not.toBe(rw);
      expect(ro.readonly).toBe(true);
      expect(regexpQuery(ro)()).toEqual({ hit: 1 });
      expect(
        ro.prepare(`SELECT id FROM log_entries WHERE "message" REGEXP 'lock(pick|smith)' ORDER BY id`).all(),
      ).toEqual([{ id: 'e1' }, { id: 'e2' }]);
      expect(ro.prepare(`SELECT id FROM log_entries WHERE regexp('^THE', "message", 'i')`).all()).toEqual([
        { id: 'e1' },
      ]);
    });

    it('still has it after the read-only connection is closed and reopened', () => {
      const rw = openLLMLogs();
      getReadonlyQueryClient(rw);
      closeReadonlyQueryClients();

      const ro = getReadonlyQueryClient(rw)!;

      expect(regexpQuery(ro)()).toEqual({ hit: 1 });
    });

    it('keeps the promise run_sql makes to the model', async () => {
      openLLMLogs();
      expect(getRawLLMLogsDatabase()).not.toBeNull();

      const result = await executeRunSqlTool(
        {
          sql: `SELECT id FROM log_entries WHERE "message" REGEXP 'lock(pick|smith)' ORDER BY id`,
          database: 'llm-logs',
        },
        { userId: 'user-1' },
      );

      expect(result).toMatchObject({ success: true, rows: [{ id: 'e1' }, { id: 'e2' }] });
    });
  });
});
