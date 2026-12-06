/**
 * @jest-environment node
 *
 * The main database's connection on the real driver, opened the way the
 * server opens it: `getSQLiteClient(loadSQLiteConfig())`.
 *
 * Foreign keys (#406). `SQLITE_FOREIGN_KEYS=false` is documented as turning
 * enforcement off, for diagnostics. The client used to issue `foreign_keys =
 * ON` when the flag was true and nothing when it was false; the driver is
 * built with `SQLITE_DEFAULT_FOREIGN_KEYS=1`, so "nothing" left enforcement on
 * and the switch did nothing. Asking the driver, not counting pragma calls, is
 * the only test that can tell the two apart. (The CLI opens its own
 * connection, so `quilltap db` cannot show the server's setting.)
 *
 * Closing (#411). `closeSQLiteClient` now never throws, like the sibling
 * databases' close, so whatever a shutdown runs after it — releasing the
 * instance lock — still runs. It reports a failed close as `false` instead.
 */

import path from 'path';
import os from 'os';
import fs from 'fs';
import type { Database as DatabaseType } from 'better-sqlite3';

import { getSQLiteClient, closeSQLiteClient, getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { loadSQLiteConfig } from '@/lib/database/config';
import { applyJournalMode } from '@/lib/database/backends/sqlite/journal-mode';
import { logger } from '@/lib/logger';

// The client imports the bare driver name, which the unit config maps to a
// stub; hand it the real binding by absolute path (TESTING_GUIDE.md).
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')),
}));

// The real door, wrapped so one test can make it throw as SQLITE_BUSY would.
jest.mock('@/lib/database/backends/sqlite/journal-mode', () => {
  const actual = jest.requireActual('@/lib/database/backends/sqlite/journal-mode');
  return { ...actual, applyJournalMode: jest.fn(actual.applyJournalMode) };
});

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

const globals = globalThis as unknown as Record<string, unknown>;
const MAIN_GLOBALS = ['__quilltapMainDatabase', '__quilltapMainDatabaseInitialized'];

let tmpDir: string;
let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
  savedEnv = {};
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-main-client-real-'));
  // The instance's base directory: the main database is <base>/data/quilltap.db.
  process.env.QUILLTAP_DATA_DIR = tmpDir;
  process.env.ENCRYPTION_MASTER_PEPPER = Buffer.alloc(32, 5).toString('base64');
  for (const key of MAIN_GLOBALS) globals[key] = undefined;
  jest.clearAllMocks();
});

afterEach(() => {
  closeSQLiteClient();
  for (const key of MAIN_GLOBALS) globals[key] = undefined;
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

/** A parent and a child table, and an insert that breaks the reference. */
function breakAForeignKey(db: DatabaseType): () => unknown {
  db.exec(`
    CREATE TABLE parent (id INTEGER PRIMARY KEY);
    CREATE TABLE child (id INTEGER PRIMARY KEY, parentId INTEGER REFERENCES parent(id));
  `);
  return () => db.prepare('INSERT INTO child (id, parentId) VALUES (1, 99)').run();
}

/**
 * Open the main database as the job child does, from a fresh copy of the
 * client modules (the child client keeps its handle in a module-local).
 */
function openAsJobChild(): DatabaseType {
  process.env.QUILLTAP_JOB_CHILD = '1';
  let db: DatabaseType | undefined;
  jest.isolateModules(() => {
    const client = require('@/lib/database/backends/sqlite/client') as typeof import('@/lib/database/backends/sqlite/client');
    const config = require('@/lib/database/config') as typeof import('@/lib/database/config');
    db = client.getSQLiteClient(config.loadSQLiteConfig());
  });
  if (!db) throw new Error('child client did not open');
  return db;
}

/** Create the file as the parent would, then let go of it. */
function createAsParent(): void {
  getSQLiteClient(loadSQLiteConfig()).exec('CREATE TABLE seeded (id INTEGER)');
  closeSQLiteClient();
}

describe('main database foreign keys on the real driver (#406)', () => {
  it('enforces foreign keys by default', () => {
    const db = getSQLiteClient(loadSQLiteConfig());

    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(breakAForeignKey(db)).toThrow(/FOREIGN KEY constraint failed/);
  });

  it('enforces foreign keys when SQLITE_FOREIGN_KEYS is anything but "false"', () => {
    process.env.SQLITE_FOREIGN_KEYS = 'true';

    const db = getSQLiteClient(loadSQLiteConfig());

    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
  });

  it('turns enforcement off when SQLITE_FOREIGN_KEYS=false, as documented', () => {
    process.env.SQLITE_FOREIGN_KEYS = 'false';

    const db = getSQLiteClient(loadSQLiteConfig());

    expect(db.pragma('foreign_keys', { simple: true })).toBe(0);
    expect(breakAForeignKey(db)).not.toThrow();
    expect(jest.mocked(logger.warn)).toHaveBeenCalledWith(
      'Foreign-key enforcement is OFF for the main database (SQLITE_FOREIGN_KEYS=false); use for diagnostics only',
      { path: path.join(tmpDir, 'data', 'quilltap.db') },
    );
  });

  it('gives the job child’s read-only connection the same setting: off', () => {
    createAsParent();
    process.env.SQLITE_FOREIGN_KEYS = 'false';

    const db = openAsJobChild();

    expect(db.readonly).toBe(true);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(0);
  });

  it('gives the job child’s read-only connection the same setting: on', () => {
    createAsParent();

    const db = openAsJobChild();

    expect(db.readonly).toBe(true);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
  });
});

describe('closing the main database (#411)', () => {
  it('closes the handle and lets go of it', () => {
    const db = getSQLiteClient(loadSQLiteConfig());

    expect(closeSQLiteClient()).toBe(true);

    expect(db.open).toBe(false);
    expect(getRawDatabase()).toBeNull();
  });

  it('never throws, lets go of the handle, and reports false when the close itself fails', () => {
    const db = getSQLiteClient(loadSQLiteConfig());
    const realClose = db.close.bind(db);
    db.close = () => {
      throw new Error('close trouble');
    };

    try {
      let closed: boolean | undefined;
      expect(() => { closed = closeSQLiteClient(); }).not.toThrow();

      // The handle may still be open on the file: suspendDatabase() hears
      // about it through this, and encryption conversion leaves the file be.
      expect(closed).toBe(false);
      expect(getRawDatabase()).toBeNull();
      expect(jest.mocked(logger.error)).toHaveBeenCalledWith('Error closing SQLite connection', {
        error: 'close trouble',
      });
    } finally {
      realClose();
    }
  });

  it('does nothing, and reports success, when nothing is open', () => {
    expect(closeSQLiteClient()).toBe(true);
    expect(jest.mocked(logger.info)).not.toHaveBeenCalledWith('Closing SQLite database connection');
  });
});

describe('a failed set-up closes the handle it opened', () => {
  /** Count closes on every handle the real driver opens from here on. */
  function spyOnClose(): jest.SpyInstance {
    const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));
    return jest.spyOn(Database.prototype, 'close');
  }

  it('closes the handle when the journal-mode step throws, and rethrows', () => {
    jest.mocked(applyJournalMode).mockImplementationOnce(() => {
      throw new Error('database is locked');
    });
    const close = spyOnClose();

    try {
      expect(() => getSQLiteClient(loadSQLiteConfig())).toThrow('database is locked');

      expect(close).toHaveBeenCalledTimes(1);
      const handle = close.mock.contexts[0] as DatabaseType;
      expect(handle.open).toBe(false);
      expect(getRawDatabase()).toBeNull();
    } finally {
      close.mockRestore();
    }
  });

  it('fails a wrong key as "file is not a database" and closes the handle', () => {
    createAsParent();
    process.env.ENCRYPTION_MASTER_PEPPER = Buffer.alloc(32, 9).toString('base64');
    const close = spyOnClose();

    try {
      expect(() => getSQLiteClient(loadSQLiteConfig())).toThrow(/file is not a database/);

      expect(close).toHaveBeenCalledTimes(1);
      expect((close.mock.contexts[0] as DatabaseType).open).toBe(false);
      expect(getRawDatabase()).toBeNull();
    } finally {
      close.mockRestore();
    }
  });

  it('closes the job child’s read-only handle on a wrong key, and rethrows', () => {
    createAsParent();
    process.env.ENCRYPTION_MASTER_PEPPER = Buffer.alloc(32, 9).toString('base64');
    const close = spyOnClose();

    try {
      expect(() => openAsJobChild()).toThrow(/file is not a database/);

      expect(close).toHaveBeenCalledTimes(1);
      expect((close.mock.contexts[0] as DatabaseType).open).toBe(false);
    } finally {
      close.mockRestore();
    }
  });
});
