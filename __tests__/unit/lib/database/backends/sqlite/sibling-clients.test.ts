/**
 * The mount index and the LLM logs open, degrade and close through one
 * implementation. This suite pins, for each of the two client modules, what a
 * connection is given before first use and in what order, every log line, the
 * `globalThis` slots, and the three things that differ between them:
 *
 *   - the LLM logs connection registers `regexp`; the mount index does not;
 *   - the mount index turns foreign keys on, because its loader's config says
 *     so; the LLM logs connection issues no `foreign_keys` pragma at all;
 *   - the words in the log lines.
 *
 * In the forked job child both open read-only and leave the journal mode to
 * the parent, which is the only writer of either database (#404).
 *
 * The driver is a recording fake here. What the real driver then reports for
 * those connections is in `sibling-connections-real-sqlite.test.ts`.
 */

import path from 'path';
import os from 'os';
import fs from 'fs';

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
import {
  stopMountIndexPeriodicCheckpoints,
  runMountIndexShutdownCheckpoint,
} from '@/lib/database/backends/sqlite/mount-index-protection';
import {
  stopLLMLogsPeriodicCheckpoints,
  runLLMLogsShutdownCheckpoint,
} from '@/lib/database/backends/sqlite/llm-logs-protection';
import { loadMountIndexConfig, loadLLMLogsConfig, type SQLiteConfig } from '@/lib/database/config';
import { logger } from '@/lib/logger';
import { sleepSync } from '@/lib/utils/sleep';

jest.mock('@/lib/logger', () => {
  const mockChildren: Record<string, Record<string, jest.Mock>> = {};
  const child = jest.fn((context: { module?: string }) => {
    const key = context?.module ?? '';
    mockChildren[key] ??= { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    return mockChildren[key];
  });
  return { logger: { child, debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() } };
});

jest.mock('@/lib/utils/sleep', () => ({ sleepSync: jest.fn() }));

/** Everything done to a connection, in the order it happened. */
const mockEvents: string[] = [];

jest.mock('@/lib/database/backends/sqlite/text-codec-function', () => ({
  registerTextCodecFunction: jest.fn(() => {
    mockEvents.push('function:qt_text');
  }),
}));
jest.mock('@/lib/database/backends/sqlite/regexp-function', () => ({
  registerRegexpFunction: jest.fn(() => {
    mockEvents.push('function:regexp');
  }),
}));
jest.mock('@/lib/database/backends/sqlite/mount-index-protection', () => ({
  stopMountIndexPeriodicCheckpoints: jest.fn(() => {
    mockEvents.push('stop-checkpoints');
  }),
  runMountIndexShutdownCheckpoint: jest.fn(() => {
    mockEvents.push('shutdown-checkpoint');
  }),
}));
jest.mock('@/lib/database/backends/sqlite/llm-logs-protection', () => ({
  stopLLMLogsPeriodicCheckpoints: jest.fn(() => {
    mockEvents.push('stop-checkpoints');
  }),
  runLLMLogsShutdownCheckpoint: jest.fn(() => {
    mockEvents.push('shutdown-checkpoint');
  }),
}));

const mockDatabaseCtor = jest.fn();
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: function MockDatabase(...args: unknown[]) {
    return mockDatabaseCtor(...args);
  },
}));

type Level = 'debug' | 'info' | 'warn' | 'error';
type ModuleLog = Record<Level, jest.Mock>;

function logFor(module: string): ModuleLog {
  return (logger.child as unknown as (context: { module: string }) => ModuleLog)({ module });
}

interface FakeDbOptions {
  probeThrows?: boolean;
  /** Throw from the pragma whose text starts with this. */
  pragmaThrows?: string;
  closeThrows?: boolean;
  /** better-sqlite3's flag for a connection opened `{ readonly: true }`. */
  readonly?: boolean;
}

function fakeDb(options: FakeDbOptions = {}) {
  return {
    readonly: options.readonly ?? false,
    pragma: jest.fn((text: string) => {
      mockEvents.push(`pragma:${text}`);
      if (options.pragmaThrows && text.startsWith(options.pragmaThrows)) {
        throw new Error(`${options.pragmaThrows} failed`);
      }
    }),
    prepare: jest.fn((sql: string) => ({
      get: jest.fn(() => {
        mockEvents.push(`probe:${sql}`);
        if (options.probeThrows) throw new Error('file is not a database');
        return { cnt: 0 };
      }),
    })),
    close: jest.fn(() => {
      mockEvents.push('close');
      if (options.closeThrows) throw new Error('close failed');
    }),
  };
}

const PEPPER = Buffer.alloc(32, 7).toString('base64');
const KEY_PRAGMA = `pragma:key = "x'${'07'.repeat(32)}'"`;
const PROBE = 'probe:SELECT count(*) AS cnt FROM sqlite_master';
const DEFAULT_PRAGMAS = [
  'pragma:journal_mode = truncate',
  'pragma:synchronous = full',
  'pragma:busy_timeout = 5000',
  'pragma:cache_size = -64000',
  'pragma:mmap_size = 268435456',
  'pragma:temp_store = MEMORY',
];

const TUNING_ENV = [
  'SQLITE_WAL_MODE',
  'SQLITE_BUSY_TIMEOUT',
  'SQLITE_SYNCHRONOUS',
  'SQLITE_CACHE_SIZE',
  'SQLITE_FOREIGN_KEYS',
  'ENCRYPTION_MASTER_PEPPER',
  'QUILLTAP_JOB_CHILD',
] as const;

const globals = globalThis as unknown as Record<string, unknown>;

interface ClientCase {
  name: string;
  logModule: string;
  databaseKey: string;
  degradedKey: string;
  loadConfig: () => SQLiteConfig;
  /** What the driver is given beside the path, in the parent. */
  openOptions: unknown[];
  open: (config: SQLiteConfig) => unknown;
  close: () => boolean;
  getRaw: () => unknown;
  isDegraded: () => boolean;
  stopCheckpoints: jest.Mock;
  shutdownCheckpoint: jest.Mock;
  /** Registered after `qt_text`, before the verify probe. */
  extraFunctions: string[];
  /** Issued after the pragmas every connection gets. */
  trailingPragmas: string[];
  words: {
    title: string;
    initializing: string;
    established: string;
    retrying: string;
    failed: string;
    closing: string;
    closed: string;
    closeError: string;
  };
}

const CASES: ClientCase[] = [
  {
    name: 'mount index',
    logModule: 'database:mount-index-client',
    databaseKey: '__quilltapMountIndexDatabase',
    degradedKey: '__quilltapMountIndexDegraded',
    loadConfig: loadMountIndexConfig,
    openOptions: [{ fileMustExist: true }],
    open: getMountIndexSQLiteClient,
    close: closeMountIndexSQLiteClient,
    getRaw: getRawMountIndexDatabase,
    isDegraded: isMountIndexDegraded,
    stopCheckpoints: jest.mocked(stopMountIndexPeriodicCheckpoints),
    shutdownCheckpoint: jest.mocked(runMountIndexShutdownCheckpoint),
    extraFunctions: [],
    trailingPragmas: ['pragma:foreign_keys = ON'],
    words: {
      title: 'Mount index',
      initializing: 'Initializing mount index database connection',
      established: 'Mount index database connection established',
      retrying: 'Mount index cold-open failed — retrying',
      failed: 'Failed to initialize mount index database — entering degraded mode',
      closing: 'Closing mount index database connection',
      closed: 'Mount index database connection closed',
      closeError: 'Error closing mount index database connection',
    },
  },
  {
    name: 'LLM logs',
    logModule: 'database:llm-logs-client',
    databaseKey: '__quilltapLLMLogsDatabase',
    degradedKey: '__quilltapLLMLogsDegraded',
    loadConfig: loadLLMLogsConfig,
    openOptions: [],
    open: getLLMLogsSQLiteClient,
    close: closeLLMLogsSQLiteClient,
    getRaw: getRawLLMLogsDatabase,
    isDegraded: isLLMLogsDegraded,
    stopCheckpoints: jest.mocked(stopLLMLogsPeriodicCheckpoints),
    shutdownCheckpoint: jest.mocked(runLLMLogsShutdownCheckpoint),
    extraFunctions: ['function:regexp'],
    trailingPragmas: [],
    words: {
      title: 'LLM logs',
      initializing: 'Initializing LLM logs database connection',
      established: 'LLM logs database connection established',
      retrying: 'LLM logs cold-open failed — retrying',
      failed: 'Failed to initialize LLM logs database — entering degraded mode',
      closing: 'Closing LLM logs database connection',
      closed: 'LLM logs database connection closed',
      closeError: 'Error closing LLM logs database connection',
    },
  },
];

const ALL_GLOBAL_KEYS = CASES.flatMap((c) => [c.databaseKey, c.degradedKey]);

let tmpDir: string;
let savedEnv: Record<string, string | undefined>;

beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-sibling-clients-'));
});

afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe.each(CASES)('sibling database client — $name', (c) => {
  let log: ModuleLog;
  let config: SQLiteConfig;

  beforeEach(() => {
    savedEnv = {};
    for (const key of [...TUNING_ENV, 'QUILLTAP_DATA_DIR']) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    // The databases live in <base>/data; keep the base in the sandbox.
    process.env.QUILLTAP_DATA_DIR = tmpDir;
    for (const key of ALL_GLOBAL_KEYS) globals[key] = undefined;

    mockDatabaseCtor.mockReset();
    jest.clearAllMocks();
    mockEvents.length = 0;
    log = logFor(c.logModule);
    jest.clearAllMocks();

    config = c.loadConfig();
  });

  afterEach(() => {
    for (const key of ALL_GLOBAL_KEYS) globals[key] = undefined;
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  describe('opening', () => {
    it('keys, registers functions, probes, then configures — in that order', () => {
      process.env.ENCRYPTION_MASTER_PEPPER = PEPPER;
      const db = fakeDb();
      mockDatabaseCtor.mockReturnValue(db);

      expect(c.open(config)).toBe(db);

      expect(mockEvents).toEqual([
        KEY_PRAGMA,
        'function:qt_text',
        ...c.extraFunctions,
        PROBE,
        ...DEFAULT_PRAGMAS,
        ...c.trailingPragmas,
      ]);
    });

    it('opens the file read-write, and makes a missing one for the LLM logs alone', () => {
      mockDatabaseCtor.mockReturnValue(fakeDb());

      c.open(config);

      expect(mockDatabaseCtor.mock.calls).toEqual([[config.path, ...c.openOptions]]);
    });

    it('opens read-only in the job child, and leaves the journal mode to the parent', () => {
      process.env.QUILLTAP_JOB_CHILD = '1';
      mockDatabaseCtor.mockReturnValue(fakeDb({ readonly: true }));

      c.open(config);

      expect(mockDatabaseCtor.mock.calls).toEqual([[config.path, { readonly: true }]]);
      expect(mockEvents).toEqual([
        'function:qt_text',
        ...c.extraFunctions,
        PROBE,
        ...DEFAULT_PRAGMAS.slice(1),
        ...c.trailingPragmas,
      ]);
      expect(log.debug).toHaveBeenCalledWith(
        `${c.words.title} database opened read-only in the job child; journal mode left to the parent`,
      );
    });

    it('leaves WAL to the parent in the job child too', () => {
      process.env.QUILLTAP_JOB_CHILD = '1';
      process.env.SQLITE_WAL_MODE = 'true';
      mockDatabaseCtor.mockReturnValue(fakeDb({ readonly: true }));

      c.open(c.loadConfig());

      expect(mockEvents.filter((event) => event.startsWith('pragma:journal_mode'))).toEqual([]);
    });

    it('applies no key when there is no pepper', () => {
      mockDatabaseCtor.mockReturnValue(fakeDb());

      c.open(config);

      expect(mockEvents).toEqual([
        'function:qt_text',
        ...c.extraFunctions,
        PROBE,
        ...DEFAULT_PRAGMAS,
        ...c.trailingPragmas,
      ]);
      expect(log.debug).not.toHaveBeenCalledWith(expect.stringContaining('SQLCipher key set'));
    });

    it('uses WAL when the config asks for it', () => {
      process.env.SQLITE_WAL_MODE = 'true';
      mockDatabaseCtor.mockReturnValue(fakeDb());

      c.open(c.loadConfig());

      expect(mockEvents).toEqual([
        'function:qt_text',
        ...c.extraFunctions,
        PROBE,
        'pragma:journal_mode = wal',
        ...DEFAULT_PRAGMAS.slice(1),
        ...c.trailingPragmas,
      ]);
    });

    it('takes busy timeout, synchronous and cache size from the config', () => {
      process.env.SQLITE_BUSY_TIMEOUT = '1234';
      process.env.SQLITE_SYNCHRONOUS = 'normal';
      process.env.SQLITE_CACHE_SIZE = '-2000';
      mockDatabaseCtor.mockReturnValue(fakeDb());

      c.open(c.loadConfig());

      expect(mockEvents).toEqual([
        'function:qt_text',
        ...c.extraFunctions,
        PROBE,
        'pragma:journal_mode = truncate',
        'pragma:synchronous = normal',
        'pragma:busy_timeout = 1234',
        'pragma:cache_size = -2000',
        'pragma:mmap_size = 268435456',
        'pragma:temp_store = MEMORY',
        ...c.trailingPragmas,
      ]);
    });

    it('is not swayed by SQLITE_FOREIGN_KEYS, which belongs to the main database', () => {
      process.env.SQLITE_FOREIGN_KEYS = 'false';
      mockDatabaseCtor.mockReturnValue(fakeDb());

      c.open(c.loadConfig());

      expect(mockEvents.filter((event) => event.startsWith('pragma:foreign_keys'))).toEqual(c.trailingPragmas);
    });

    it('records the handle, clears the degraded flag and logs both ends', () => {
      const db = fakeDb();
      mockDatabaseCtor.mockReturnValue(db);
      globals[c.degradedKey] = true;

      c.open(config);

      expect(globals[c.databaseKey]).toBe(db);
      expect(c.getRaw()).toBe(db);
      expect(globals[c.degradedKey]).toBe(false);
      expect(c.isDegraded()).toBe(false);
      expect(log.info.mock.calls).toEqual([
        [c.words.initializing, { path: config.path, walMode: false }],
        [c.words.established, { path: config.path, attempts: 1 }],
      ]);
      expect(log.warn).not.toHaveBeenCalled();
      expect(log.error).not.toHaveBeenCalled();
    });

    it('hands back the open handle without reopening or logging', () => {
      const db = fakeDb();
      mockDatabaseCtor.mockReturnValue(db);
      c.open(config);
      jest.clearAllMocks();
      mockEvents.length = 0;

      expect(c.open(config)).toBe(db);

      expect(mockDatabaseCtor).not.toHaveBeenCalled();
      expect(mockEvents).toEqual([]);
      expect(log.info).not.toHaveBeenCalled();
    });

    it('leaves the other sibling’s globals alone', () => {
      mockDatabaseCtor.mockReturnValue(fakeDb());

      c.open(config);

      expect(ALL_GLOBAL_KEYS.filter((key) => globals[key] !== undefined).sort()).toEqual(
        [c.databaseKey, c.degradedKey].sort(),
      );
    });
  });

  describe('cold-open retry and degraded mode', () => {
    it('closes a connection whose probe failed and tries again', () => {
      const bad = fakeDb({ probeThrows: true });
      const good = fakeDb();
      mockDatabaseCtor.mockReturnValueOnce(bad).mockReturnValueOnce(good);

      expect(c.open(config)).toBe(good);

      expect(bad.close).toHaveBeenCalledTimes(1);
      expect(good.close).not.toHaveBeenCalled();
      expect(jest.mocked(sleepSync).mock.calls).toEqual([[200]]);
      expect(log.warn.mock.calls).toEqual([
        [
          c.words.retrying,
          { path: config.path, attempt: 1, maxAttempts: 4, backoffMs: 200, error: 'file is not a database' },
        ],
      ]);
      expect(log.info).toHaveBeenLastCalledWith(c.words.established, { path: config.path, attempts: 2 });
      expect(c.isDegraded()).toBe(false);
    });

    it('closes a connection that failed while being configured and tries again', () => {
      const bad = fakeDb({ pragmaThrows: 'journal_mode' });
      const good = fakeDb();
      mockDatabaseCtor.mockReturnValueOnce(bad).mockReturnValueOnce(good);

      expect(c.open(config)).toBe(good);

      expect(bad.close).toHaveBeenCalledTimes(1);
      expect(log.warn).toHaveBeenCalledTimes(1);
    });

    it('degrades after four failed attempts, with one ERROR', () => {
      const attempts: Array<ReturnType<typeof fakeDb>> = [];
      mockDatabaseCtor.mockImplementation(() => {
        const db = fakeDb({ probeThrows: true });
        attempts.push(db);
        return db;
      });

      expect(c.open(config)).toBeNull();

      expect(attempts).toHaveLength(4);
      for (const db of attempts) expect(db.close).toHaveBeenCalledTimes(1);
      expect(jest.mocked(sleepSync).mock.calls).toEqual([[200], [600], [1500]]);
      expect(log.warn).toHaveBeenCalledTimes(3);
      expect(log.error.mock.calls).toEqual([
        [c.words.failed, { path: config.path, attempts: 4, error: 'file is not a database' }],
      ]);
      expect(globals[c.degradedKey]).toBe(true);
      expect(c.isDegraded()).toBe(true);
      expect(globals[c.databaseKey]).toBeUndefined();
      expect(c.getRaw()).toBeNull();
    });

    it('recovers from degraded mode on a later successful open', () => {
      mockDatabaseCtor.mockImplementation(() => fakeDb({ probeThrows: true }));
      expect(c.open(config)).toBeNull();
      expect(c.isDegraded()).toBe(true);

      const good = fakeDb();
      mockDatabaseCtor.mockReset();
      mockDatabaseCtor.mockReturnValue(good);

      expect(c.open(config)).toBe(good);
      expect(c.isDegraded()).toBe(false);
    });

    it('reports not degraded and no handle before anything was opened', () => {
      expect(c.isDegraded()).toBe(false);
      expect(c.getRaw()).toBeNull();
    });
  });

  describe('closing', () => {
    it('stops checkpoints, checkpoints, optimizes, closes — in that order', () => {
      const db = fakeDb();
      mockDatabaseCtor.mockReturnValue(db);
      c.open(config);
      jest.clearAllMocks();
      mockEvents.length = 0;

      expect(c.close()).toBe(true);

      expect(mockEvents).toEqual(['stop-checkpoints', 'shutdown-checkpoint', 'pragma:optimize', 'close']);
      expect(c.stopCheckpoints.mock.calls).toEqual([[]]);
      expect(c.shutdownCheckpoint.mock.calls).toEqual([[db]]);
      expect(log.info.mock.calls).toEqual([[c.words.closing], [c.words.closed]]);
      expect(globals[c.databaseKey]).toBeUndefined();
      expect(c.getRaw()).toBeNull();
    });

    it('does nothing, and reports success, when nothing is open', () => {
      expect(c.close()).toBe(true);

      expect(mockEvents).toEqual([]);
      expect(log.info).not.toHaveBeenCalled();
      expect(log.error).not.toHaveBeenCalled();
    });

    it('leaves the degraded flag as it was', () => {
      mockDatabaseCtor.mockReturnValue(fakeDb());
      c.open(config);
      globals[c.degradedKey] = true;

      c.close();

      expect(c.isDegraded()).toBe(true);
    });

    it('skips the shutdown checkpoint and optimize on a read-only connection (the job child)', () => {
      process.env.QUILLTAP_JOB_CHILD = '1';
      const db = fakeDb({ readonly: true });
      mockDatabaseCtor.mockReturnValue(db);
      c.open(config);
      jest.clearAllMocks();
      mockEvents.length = 0;

      c.close();

      expect(mockEvents).toEqual(['stop-checkpoints', 'close']);
      expect(c.shutdownCheckpoint).not.toHaveBeenCalled();
      expect(log.info.mock.calls).toEqual([[c.words.closing], [c.words.closed]]);
      expect(c.getRaw()).toBeNull();
    });

    it('closes even when optimize fails', () => {
      const db = fakeDb({ pragmaThrows: 'optimize' });
      mockDatabaseCtor.mockReturnValue(db);
      c.open(config);
      jest.clearAllMocks();

      expect(() => c.close()).not.toThrow();

      expect(db.close).toHaveBeenCalledTimes(1);
      expect(log.info.mock.calls).toEqual([[c.words.closing], [c.words.closed]]);
      expect(log.error).not.toHaveBeenCalled();
    });

    it('never throws, lets go of the handle, and reports false when close fails', () => {
      mockDatabaseCtor.mockReturnValue(fakeDb({ closeThrows: true }));
      c.open(config);
      jest.clearAllMocks();

      let closed: boolean | undefined;
      expect(() => { closed = c.close(); }).not.toThrow();

      expect(closed).toBe(false);
      expect(log.info.mock.calls).toEqual([[c.words.closing]]);
      expect(log.error.mock.calls).toEqual([[c.words.closeError, { error: 'close failed' }]]);
      expect(globals[c.databaseKey]).toBeUndefined();
    });

    it('lets go of the handle when the shutdown checkpoint itself throws', () => {
      const db = fakeDb();
      mockDatabaseCtor.mockReturnValue(db);
      c.open(config);
      jest.clearAllMocks();
      c.shutdownCheckpoint.mockImplementationOnce(() => {
        throw new Error('checkpoint exploded');
      });

      expect(() => c.close()).not.toThrow();

      expect(log.error.mock.calls).toEqual([[c.words.closeError, { error: 'checkpoint exploded' }]]);
      expect(db.close).not.toHaveBeenCalled();
      expect(globals[c.databaseKey]).toBeUndefined();
    });
  });
});

describe('sibling database clients — the LLM logs keying line', () => {
  it('logs at debug that the key was set', () => {
    const saved = {
      pepper: process.env.ENCRYPTION_MASTER_PEPPER,
      dataDir: process.env.QUILLTAP_DATA_DIR,
    };
    process.env.ENCRYPTION_MASTER_PEPPER = PEPPER;
    process.env.QUILLTAP_DATA_DIR = path.join(tmpDir, 'keyed');
    globals.__quilltapLLMLogsDatabase = undefined;
    mockDatabaseCtor.mockReset();
    mockDatabaseCtor.mockReturnValue(fakeDb());
    const log = logFor('database:llm-logs-client');
    jest.clearAllMocks();

    try {
      getLLMLogsSQLiteClient(loadLLMLogsConfig());
      expect(log.debug).toHaveBeenCalledWith('SQLCipher key set on LLM logs database');
    } finally {
      globals.__quilltapLLMLogsDatabase = undefined;
      globals.__quilltapLLMLogsDegraded = undefined;
      if (saved.pepper === undefined) delete process.env.ENCRYPTION_MASTER_PEPPER;
      else process.env.ENCRYPTION_MASTER_PEPPER = saved.pepper;
      if (saved.dataDir === undefined) delete process.env.QUILLTAP_DATA_DIR;
      else process.env.QUILLTAP_DATA_DIR = saved.dataDir;
    }
  });
});
