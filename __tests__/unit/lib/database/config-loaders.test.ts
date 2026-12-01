/**
 * The three per-database config loaders — main, LLM logs, mount index — are
 * one loader with three sets of particulars. This suite pins the particulars
 * (which path variable each honours, its default file, its foreign-keys
 * setting) and everything the three share, value for value, so the loader can
 * be one function without any database's config moving.
 *
 * `config.test.ts` covers the rest of the module and the main loader's
 * individual settings; this file is the side-by-side.
 */

import path from 'path';
import os from 'os';
import fs from 'fs';

import {
  loadSQLiteConfig,
  loadLLMLogsConfig,
  loadMountIndexConfig,
  type SQLiteConfig,
} from '@/lib/database/config';
import {
  getSQLiteDatabasePath,
  getLLMLogsDatabasePath,
  getMountIndexDatabasePath,
} from '@/lib/paths';
import { logger } from '@/lib/logger';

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

const PATH_ENVS = ['SQLITE_PATH', 'SQLITE_LLM_LOGS_PATH', 'SQLITE_MOUNT_INDEX_PATH'] as const;
const SHARED_ENVS = [
  'SQLITE_WAL_MODE',
  'SQLITE_BUSY_TIMEOUT',
  'SQLITE_SYNCHRONOUS',
  'SQLITE_CACHE_SIZE',
  'SQLITE_FOREIGN_KEYS',
] as const;
const ALL_ENVS = [...PATH_ENVS, ...SHARED_ENVS, 'QUILLTAP_DATA_DIR'] as const;

interface LoaderCase {
  name: string;
  load: () => SQLiteConfig;
  pathEnv: (typeof PATH_ENVS)[number];
  defaultPath: () => string;
  defaultFile: string;
  /** What `foreignKeys` is with nothing set. */
  foreignKeys: boolean;
  /** Whether SQLITE_FOREIGN_KEYS can change it. */
  foreignKeysFromEnv: boolean;
}

const CASES: LoaderCase[] = [
  {
    name: 'loadSQLiteConfig (main)',
    load: loadSQLiteConfig,
    pathEnv: 'SQLITE_PATH',
    defaultPath: getSQLiteDatabasePath,
    defaultFile: 'quilltap.db',
    foreignKeys: true,
    foreignKeysFromEnv: true,
  },
  {
    name: 'loadLLMLogsConfig',
    load: loadLLMLogsConfig,
    pathEnv: 'SQLITE_LLM_LOGS_PATH',
    defaultPath: getLLMLogsDatabasePath,
    defaultFile: 'quilltap-llm-logs.db',
    foreignKeys: false,
    foreignKeysFromEnv: false,
  },
  {
    name: 'loadMountIndexConfig',
    load: loadMountIndexConfig,
    pathEnv: 'SQLITE_MOUNT_INDEX_PATH',
    defaultPath: getMountIndexDatabasePath,
    defaultFile: 'quilltap-mount-index.db',
    foreignKeys: true,
    foreignKeysFromEnv: false,
  },
];

describe.each(CASES)('$name', (c) => {
  let tmpDir: string;
  let savedEnv: Record<string, string | undefined>;

  beforeEach(() => {
    savedEnv = {};
    for (const key of ALL_ENVS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-config-loaders-'));
    // Keeps the default paths inside the sandbox.
    process.env.QUILLTAP_DATA_DIR = tmpDir;
    jest.clearAllMocks();
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('produces exactly this config with nothing set', () => {
    expect(c.load()).toEqual({
      path: c.defaultPath(),
      walMode: false,
      busyTimeout: 5000,
      foreignKeys: c.foreignKeys,
      journalMode: 'truncate',
      synchronous: 'full',
      cacheSize: -64000,
    });
    expect(path.basename(c.load().path)).toBe(c.defaultFile);
  });

  it('honours its own path variable', () => {
    const custom = path.join(tmpDir, 'elsewhere', 'custom.db');
    process.env[c.pathEnv] = custom;

    expect(c.load().path).toBe(custom);
  });

  it('ignores the other databases’ path variables', () => {
    for (const other of PATH_ENVS) {
      if (other !== c.pathEnv) process.env[other] = path.join(tmpDir, `${other}.db`);
    }

    expect(c.load().path).toBe(c.defaultPath());
  });

  it('falls back to the default when its path variable is empty', () => {
    process.env[c.pathEnv] = '';

    expect(c.load().path).toBe(c.defaultPath());
  });

  it('creates the database’s directory when it is missing, and says so', () => {
    const dir = path.join(tmpDir, 'not', 'yet', 'there');
    process.env[c.pathEnv] = path.join(dir, 'db.sqlite');

    c.load();

    expect(fs.statSync(dir).isDirectory()).toBe(true);
    expect(jest.mocked(logger.info).mock.calls).toEqual([['Creating data directory', { path: dir }]]);
  });

  it('says nothing when the directory is already there', () => {
    process.env[c.pathEnv] = path.join(tmpDir, 'db.sqlite');

    c.load();

    expect(logger.info).not.toHaveBeenCalled();
  });

  describe('shared settings', () => {
    it('turns WAL on only for exactly "true"', () => {
      process.env.SQLITE_WAL_MODE = 'true';
      expect(c.load().walMode).toBe(true);

      for (const other of ['TRUE', '1', 'yes', 'false', '']) {
        process.env.SQLITE_WAL_MODE = other;
        expect(c.load().walMode).toBe(false);
      }
    });

    it('reads busy timeout, synchronous and cache size', () => {
      process.env.SQLITE_BUSY_TIMEOUT = '1234';
      process.env.SQLITE_SYNCHRONOUS = 'normal';
      process.env.SQLITE_CACHE_SIZE = '-2000';

      expect(c.load()).toMatchObject({ busyTimeout: 1234, synchronous: 'normal', cacheSize: -2000 });
    });

    it('treats empty values as unset', () => {
      process.env.SQLITE_BUSY_TIMEOUT = '';
      process.env.SQLITE_SYNCHRONOUS = '';
      process.env.SQLITE_CACHE_SIZE = '';

      expect(c.load()).toMatchObject({ busyTimeout: 5000, synchronous: 'full', cacheSize: -64000 });
    });

    it('accepts a cache size of zero', () => {
      process.env.SQLITE_CACHE_SIZE = '0';

      expect(c.load().cacheSize).toBe(0);
    });

    it.each([
      ['SQLITE_BUSY_TIMEOUT', 'abc'],
      ['SQLITE_BUSY_TIMEOUT', '0'],
      ['SQLITE_BUSY_TIMEOUT', '-5'],
      ['SQLITE_SYNCHRONOUS', 'FULL'],
      ['SQLITE_SYNCHRONOUS', 'bogus'],
      ['SQLITE_CACHE_SIZE', 'abc'],
    ])('rejects %s=%s', (key, value) => {
      process.env[key] = value;

      expect(() => c.load()).toThrow();
    });

    it('always uses the truncate journal when WAL is off: no variable changes it', () => {
      process.env.SQLITE_JOURNAL_MODE = 'delete';
      try {
        expect(c.load().journalMode).toBe('truncate');
      } finally {
        delete process.env.SQLITE_JOURNAL_MODE;
      }
    });
  });

  describe('foreign keys', () => {
    it(c.foreignKeysFromEnv ? 'follows SQLITE_FOREIGN_KEYS' : 'is fixed; SQLITE_FOREIGN_KEYS does not move it', () => {
      process.env.SQLITE_FOREIGN_KEYS = 'false';
      expect(c.load().foreignKeys).toBe(c.foreignKeysFromEnv ? false : c.foreignKeys);

      process.env.SQLITE_FOREIGN_KEYS = 'true';
      expect(c.load().foreignKeys).toBe(c.foreignKeysFromEnv ? true : c.foreignKeys);

      // Only the exact word "false" turns the main database's setting off.
      process.env.SQLITE_FOREIGN_KEYS = '0';
      expect(c.load().foreignKeys).toBe(c.foreignKeys);
    });
  });
});
