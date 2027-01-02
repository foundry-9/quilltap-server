/**
 * What the real driver reports for the two sibling connections — the mount
 * index and the LLM logs — opened the way the server opens them: through
 * their client modules, with the config their loaders produce, keyed.
 *
 * The point of asking the driver rather than counting pragma calls: the
 * values a connection ends up with are not always the ones the code names.
 * The LLM logs connection issues no `foreign_keys` pragma, and its loader says
 * `foreignKeys: false`, yet the driver is built with foreign keys ON by
 * default — so the logs connection enforces them too. Both effective values
 * are pinned here so that neither a refactor nor a "fix" moves one unnoticed.
 */

import path from 'path';
import os from 'os';
import fs from 'fs';
import type { Database as DatabaseType } from 'better-sqlite3';

import {
  getMountIndexSQLiteClient,
  closeMountIndexSQLiteClient,
  getRawMountIndexDatabase,
  isMountIndexDegraded,
} from '@/lib/database/backends/sqlite/mount-index-client';
import {
  getLLMLogsSQLiteClient,
  closeLLMLogsSQLiteClient,
  getRawLLMLogsDatabase,
  isLLMLogsDegraded,
} from '@/lib/database/backends/sqlite/llm-logs-client';
import { runMountIndexIntegrityCheck } from '@/lib/database/backends/sqlite/mount-index-protection';
import { runLLMLogsIntegrityCheck } from '@/lib/database/backends/sqlite/llm-logs-protection';
import { loadMountIndexConfig, loadLLMLogsConfig, type SQLiteConfig } from '@/lib/database/config';
import { getMountIndexDatabasePath, getLLMLogsDatabasePath } from '@/lib/paths';

// The client modules import the bare driver name, which the unit config maps
// to a stub; hand them the real binding by absolute path (TESTING_GUIDE.md).
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')),
}));

jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});

// The cold-open ladder backs off between attempts; the garbage-file case
// would otherwise sleep for 2.3 s.
jest.mock('@/lib/utils/sleep', () => ({ sleepSync: jest.fn() }));

const ENV_KEYS = [
  'QUILLTAP_DATA_DIR',
  'SQLITE_WAL_MODE',
  'SQLITE_BUSY_TIMEOUT',
  'SQLITE_SYNCHRONOUS',
  'SQLITE_CACHE_SIZE',
  'SQLITE_FOREIGN_KEYS',
  'ENCRYPTION_MASTER_PEPPER',
  'QUILLTAP_JOB_CHILD',
] as const;

interface ConnectionCase {
  name: string;
  /** The database's file in the data directory. */
  dbPath: () => string;
  loadConfig: () => SQLiteConfig;
  open: (config: SQLiteConfig) => DatabaseType | null;
  close: () => void;
  getRaw: () => DatabaseType | null;
  isDegraded: () => boolean;
  runIntegrityCheck: (db: DatabaseType) => boolean;
  hasRegexp: boolean;
}

const CASES: ConnectionCase[] = [
  {
    name: 'mount index',
    dbPath: getMountIndexDatabasePath,
    loadConfig: loadMountIndexConfig,
    open: getMountIndexSQLiteClient,
    close: closeMountIndexSQLiteClient,
    getRaw: getRawMountIndexDatabase,
    isDegraded: isMountIndexDegraded,
    runIntegrityCheck: runMountIndexIntegrityCheck,
    hasRegexp: false,
  },
  {
    name: 'LLM logs',
    dbPath: getLLMLogsDatabasePath,
    loadConfig: loadLLMLogsConfig,
    open: getLLMLogsSQLiteClient,
    close: closeLLMLogsSQLiteClient,
    getRaw: getRawLLMLogsDatabase,
    isDegraded: isLLMLogsDegraded,
    runIntegrityCheck: runLLMLogsIntegrityCheck,
    hasRegexp: true,
  },
];

const globals = globalThis as unknown as Record<string, unknown>;
const GLOBAL_KEYS = [
  '__quilltapMountIndexDatabase',
  '__quilltapMountIndexDegraded',
  '__quilltapLLMLogsDatabase',
  '__quilltapLLMLogsDegraded',
];

describe.each(CASES)('sibling connection on the real driver — $name', (c) => {
  let tmpDir: string;
  let savedEnv: Record<string, string | undefined>;

  beforeEach(() => {
    savedEnv = {};
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-sibling-real-'));
    // The instance's base directory; the database lives in its data/.
    process.env.QUILLTAP_DATA_DIR = tmpDir;
    fs.mkdirSync(path.join(tmpDir, 'data'));
    // The mount index is not made by opening it (S15.P22).
    fs.writeFileSync(getMountIndexDatabasePath(), '');
    process.env.ENCRYPTION_MASTER_PEPPER = Buffer.alloc(32, 9).toString('base64');
    for (const key of GLOBAL_KEYS) globals[key] = undefined;
  });

  afterEach(() => {
    closeMountIndexSQLiteClient();
    closeLLMLogsSQLiteClient();
    for (const key of GLOBAL_KEYS) globals[key] = undefined;
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function open(): DatabaseType {
    const db = c.open(c.loadConfig());
    if (!db) throw new Error(`${c.name} failed to open`);
    return db;
  }

  it('is read-write, keyed, and configured from its loader’s config', () => {
    const db = open();

    expect(db.readonly).toBe(false);
    expect(db.pragma('journal_mode', { simple: true })).toBe('truncate');
    expect(db.pragma('synchronous', { simple: true })).toBe(2); // FULL
    expect(db.pragma('busy_timeout', { simple: true })).toBe(5000);
    expect(db.pragma('cache_size', { simple: true })).toBe(-64000);
    expect(db.pragma('temp_store', { simple: true })).toBe(2); // MEMORY

    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, body TEXT)');
    const header = fs.readFileSync(c.dbPath()).subarray(0, 15).toString('latin1');
    expect(header).not.toBe('SQLite format 3');
  });

  it('enforces foreign keys', () => {
    const db = open();

    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);

    db.exec(`
      CREATE TABLE parent (id INTEGER PRIMARY KEY);
      CREATE TABLE child (id INTEGER PRIMARY KEY, parentId INTEGER REFERENCES parent(id));
    `);
    expect(() => db.prepare('INSERT INTO child (id, parentId) VALUES (1, 99)').run()).toThrow(
      /FOREIGN KEY constraint failed/,
    );
  });

  it('has the text codec function', () => {
    const db = open();

    expect(db.prepare("SELECT qt_text('plain words') AS text").get()).toEqual({ text: 'plain words' });
  });

  it(c.hasRegexp ? 'has the regexp function' : 'has no regexp function', () => {
    const db = open();
    const query = () => db.prepare("SELECT 'abc' REGEXP 'b' AS hit").get();

    if (c.hasRegexp) {
      expect(query()).toEqual({ hit: 1 });
      expect(db.prepare("SELECT regexp('^THE', 'the vault', 'i') AS hit").get()).toEqual({ hit: 1 });
    } else {
      expect(query).toThrow(/no such function: REGEXP/i);
    }
  });

  it('is read-only in the job child, reading what the parent wrote (#404)', () => {
    // The parent opens (and creates) the file first, as it does at start-up.
    const parent = open();
    parent.exec("CREATE TABLE t (body TEXT); INSERT INTO t VALUES ('from the parent')");
    c.close();

    process.env.QUILLTAP_JOB_CHILD = '1';
    const db = open();

    expect(db.readonly).toBe(true);
    expect(db.prepare('SELECT body FROM t').get()).toEqual({ body: 'from the parent' });
    expect(db.prepare("SELECT qt_text('plain words') AS text").get()).toEqual({ text: 'plain words' });
    expect(() => db.exec('CREATE TABLE written_in_child (id INTEGER)')).toThrow(/readonly/i);
    expect(() => db.prepare("INSERT INTO t VALUES ('from the child')").run()).toThrow(/readonly/i);
  });

  it('closes a read-only job-child handle without a checkpoint failure', () => {
    open();
    c.close();
    process.env.QUILLTAP_JOB_CHILD = '1';
    const db = open();

    c.close();

    expect(db.open).toBe(false);
    expect(c.getRaw()).toBeNull();
  });

  it('passes its integrity check without degrading', () => {
    const db = open();

    expect(c.runIntegrityCheck(db)).toBe(true);
    expect(c.isDegraded()).toBe(false);
  });

  it('closes the handle and reopens onto the same data', () => {
    const first = open();
    first.exec("CREATE TABLE t (body TEXT); INSERT INTO t VALUES ('kept')");

    c.close();

    expect(first.open).toBe(false);
    expect(c.getRaw()).toBeNull();

    const second = open();
    expect(second).not.toBe(first);
    expect(second.prepare('SELECT body FROM t').get()).toEqual({ body: 'kept' });
  });

  it('degrades, rather than throwing, on a file it cannot read', () => {
    fs.writeFileSync(c.dbPath(), Buffer.alloc(8192, 0x58));

    expect(c.open(c.loadConfig())).toBeNull();

    expect(c.isDegraded()).toBe(true);
    expect(c.getRaw()).toBeNull();
  });
});
