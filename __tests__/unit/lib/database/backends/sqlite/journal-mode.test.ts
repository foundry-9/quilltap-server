/**
 * @jest-environment node
 *
 * The journal-mode door (#419), against the real driver.
 *
 * Journal mode is stored in the file once it is WAL, so a connection that asks
 * for it changes the database for everyone after. The migration layer used to
 * ask for WAL on every connection while the server defaulted to `truncate`,
 * which put all three databases into WAL at each boot until the server's own
 * connections switched them back. These tests pin what a connection opened
 * through `applyJournalMode` — directly or by `openEncryptedSqlite` — leaves
 * in the file: header bytes 18–19 are 1/1 for a rollback journal and 2/2 for
 * WAL, and no `-wal` file is left behind in the default mode.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Database as DatabaseType } from 'better-sqlite3';

import { applyJournalMode, journalModeFor } from '@/lib/database/backends/sqlite/journal-mode';
import { openEncryptedSqlite } from '@/migrations/lib/database-utils';
import { logger } from '@/lib/logger';

// The bare driver name maps to a stub in the unit config; use the real
// binding by absolute path (TESTING_GUIDE.md).
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')),
}));

// One logger whose child is itself, so a warning from the door's child logger
// is visible as `logger.warn`.
jest.mock('@/lib/logger', () => {
  const log: Record<string, unknown> = {
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
  log.child = jest.fn(() => log);
  return { logger: log };
});

const RealDatabase = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3')) as new (
  file: string,
  options?: { readonly?: boolean },
) => DatabaseType;

const ENV_KEYS = ['SQLITE_WAL_MODE', 'ENCRYPTION_MASTER_PEPPER'] as const;

let dir: string;
let saved: Record<string, string | undefined>;

/** Header bytes 18 and 19: the file-format write and read versions. */
function headerVersions(file: string): [number, number] {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(2);
    fs.readSync(fd, buf, 0, 2, 18);
    return [buf[0], buf[1]];
  } finally {
    fs.closeSync(fd);
  }
}

/** A database file with a table in it, created in the default (rollback) mode. */
function makeDatabase(name: string): string {
  const file = path.join(dir, name);
  const db = new RealDatabase(file);
  db.exec('CREATE TABLE t (x INTEGER)');
  db.close();
  return file;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-journal-mode-'));
  saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  for (const key of ENV_KEYS) delete process.env[key];
  jest.clearAllMocks();
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('journalModeFor', () => {
  it('asks for WAL only when walMode is on', () => {
    expect(journalModeFor({ walMode: true, journalMode: 'truncate' })).toBe('wal');
    expect(journalModeFor({ walMode: false, journalMode: 'truncate' })).toBe('truncate');
  });

  it('lower-cases the rollback mode, as SQLite reports it', () => {
    expect(journalModeFor({ walMode: false, journalMode: 'TRUNCATE' as 'truncate' })).toBe('truncate');
  });
});

describe('applyJournalMode', () => {
  it('uses truncate by default and leaves no WAL file', () => {
    const file = makeDatabase('default.db');
    const db = new RealDatabase(file);

    expect(applyJournalMode(db)).toBe('truncate');
    db.exec('INSERT INTO t VALUES (1)');
    db.close();

    expect(headerVersions(file)).toEqual([1, 1]);
    expect(fs.existsSync(`${file}-wal`)).toBe(false);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('uses WAL when SQLITE_WAL_MODE is "true"', () => {
    process.env.SQLITE_WAL_MODE = 'true';
    const file = makeDatabase('wal.db');
    const db = new RealDatabase(file);

    expect(applyJournalMode(db)).toBe('wal');
    db.close();

    expect(headerVersions(file)).toEqual([2, 2]);
  });

  it('takes a WAL file back to truncate when WAL is not configured', () => {
    const file = makeDatabase('was-wal.db');
    const walDb = new RealDatabase(file);
    walDb.pragma('journal_mode = WAL');
    walDb.close();
    expect(headerVersions(file)).toEqual([2, 2]);

    const db = new RealDatabase(file);
    expect(applyJournalMode(db)).toBe('truncate');
    db.close();

    expect(headerVersions(file)).toEqual([1, 1]);
  });

  it('follows explicit settings over the environment', () => {
    process.env.SQLITE_WAL_MODE = 'true';
    const file = makeDatabase('explicit.db');
    const db = new RealDatabase(file);

    expect(applyJournalMode(db, { walMode: false, journalMode: 'delete' })).toBe('delete');
    db.close();
  });

  it('issues nothing on a read-only connection', () => {
    const file = makeDatabase('readonly.db');
    const db = new RealDatabase(file, { readonly: true });
    const pragma = jest.spyOn(db, 'pragma');

    expect(applyJournalMode(db)).toBeNull();
    expect(pragma).not.toHaveBeenCalled();
    db.close();
  });

  it('warns when SQLite keeps a different mode from the one asked for', () => {
    // SQLite answers a WAL request it cannot honour (no shared memory on the
    // filesystem) with the old mode instead of an error.
    const fake = {
      name: '/data/quilltap.db',
      readonly: false,
      memory: false,
      pragma: jest.fn(() => 'delete'),
    } as unknown as DatabaseType;

    expect(applyJournalMode(fake, { walMode: true, journalMode: 'truncate' })).toBe('delete');
    expect(logger.warn).toHaveBeenCalledWith(
      'SQLite kept a different journal mode from the one configured',
      expect.objectContaining({ database: 'quilltap.db', wanted: 'wal', actual: 'delete' }),
    );
  });

  it('does not warn about an in-memory database, which is always in memory mode', () => {
    const db = new RealDatabase(':memory:');

    expect(applyJournalMode(db)).toBe('memory');
    expect(logger.warn).not.toHaveBeenCalled();
    db.close();
  });
});

describe('openEncryptedSqlite (the migration layer)', () => {
  it('leaves the file in truncate mode by default, not WAL', () => {
    const file = makeDatabase('migration.db');

    const db = openEncryptedSqlite(file);
    expect(db.pragma('journal_mode', { simple: true })).toBe('truncate');
    db.exec('INSERT INTO t VALUES (1)');
    db.close();

    expect(headerVersions(file)).toEqual([1, 1]);
    expect(fs.existsSync(`${file}-wal`)).toBe(false);
  });

  it('uses WAL when SQLITE_WAL_MODE is "true"', () => {
    process.env.SQLITE_WAL_MODE = 'true';
    const file = makeDatabase('migration-wal.db');

    const db = openEncryptedSqlite(file);
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
    db.close();
  });
});
