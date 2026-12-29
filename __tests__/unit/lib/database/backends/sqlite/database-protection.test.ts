/**
 * The three protection modules (main, mount index, LLM logs) are one
 * implementation with three sets of words. This suite pins what must not
 * drift between them and what must stay different:
 *
 *   - every log line, level and `module` context, word for word — an operator
 *     greps for these;
 *   - each database's own `globalThis` interval slot;
 *   - a failed integrity check degrades a sibling database and only that one;
 *     the main database has no degraded flag and sets none;
 *   - the checkpoints run only in WAL mode; outside it (the default
 *     single-file journal) each is skipped and says so at debug, never
 *     "completed" (#411).
 */

import * as mainProtection from '@/lib/database/backends/sqlite/protection';
import * as mountIndexProtection from '@/lib/database/backends/sqlite/mount-index-protection';
import * as llmLogsProtection from '@/lib/database/backends/sqlite/llm-logs-protection';
import { logger } from '@/lib/logger';
import { operationsOpenSince } from '@/lib/process/open-operations';

jest.mock('@/lib/logger', () => {
  const mockChildren: Record<string, Record<string, jest.Mock>> = {};
  const child = jest.fn((context: { module?: string }) => {
    const key = context?.module ?? '';
    mockChildren[key] ??= { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    return mockChildren[key];
  });
  return { logger: { child, debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() } };
});

type Level = 'debug' | 'info' | 'warn' | 'error';
type ModuleLog = Record<Level, jest.Mock>;

/** The memoised child logger a module asked for with `{ module }`. */
function logFor(module: string): ModuleLog {
  return (logger.child as unknown as (context: { module: string }) => ModuleLog)({ module });
}

const FIVE_MINUTES_MS = 5 * 60 * 1000;
const DEGRADED_KEYS = ['__quilltapMountIndexDegraded', '__quilltapLLMLogsDegraded'] as const;
const INTERVAL_KEYS = [
  '__quilltapCheckpointInterval',
  '__quilltapMountIndexCheckpointInterval',
  '__quilltapLLMLogsCheckpointInterval',
] as const;

const globals = globalThis as unknown as Record<string, unknown>;

/**
 * A connection in `journalMode` (WAL unless told otherwise). Its `pragma`
 * answers the journal-mode query itself and hands every other pragma to
 * `checkpoint`, the mock the checkpoint tests read and steer.
 */
function mockDb(journalMode = 'wal') {
  const checkpoint = jest.fn();
  const pragma = jest.fn((text: string, ...rest: unknown[]) =>
    text === 'journal_mode' ? journalMode : checkpoint(text, ...rest),
  );
  return { pragma, checkpoint };
}

interface ProtectionCase {
  name: string;
  logModule: string;
  intervalKey: (typeof INTERVAL_KEYS)[number];
  /** The flag a failed integrity check sets, or null where there is none. */
  degradedKey: (typeof DEGRADED_KEYS)[number] | null;
  runIntegrityCheck: (db: never) => boolean;
  startPeriodicCheckpoints: (db: never) => void;
  stopPeriodicCheckpoints: () => void;
  runShutdownCheckpoint: (db: never) => void;
  runBackupCheckpoint: (db: never) => void;
  words: {
    integrityPassed: string;
    integrityFailed: string;
    integrityThrew: string;
    starting: string;
    tickRunning: string;
    tickCompleted: string;
    tickFailed: string;
    stopped: string;
    shutdownRunning: string;
    shutdownCompleted: string;
    shutdownFailed: string;
    backupRunning: string;
    backupCompleted: string;
    backupFailed: string;
    periodicSkipped: string;
    shutdownSkipped: string;
    backupSkipped: string;
  };
}

const CASES: ProtectionCase[] = [
  {
    name: 'main database',
    logModule: 'database:protection',
    intervalKey: '__quilltapCheckpointInterval',
    degradedKey: null,
    runIntegrityCheck: mainProtection.runIntegrityCheck,
    startPeriodicCheckpoints: mainProtection.startPeriodicCheckpoints,
    stopPeriodicCheckpoints: mainProtection.stopPeriodicCheckpoints,
    runShutdownCheckpoint: mainProtection.runShutdownCheckpoint,
    runBackupCheckpoint: mainProtection.runBackupCheckpoint,
    words: {
      integrityPassed: 'Database integrity check passed',
      integrityFailed: 'Database integrity check FAILED',
      integrityThrew: 'Database integrity check threw an error',
      starting: 'Starting periodic WAL checkpoints',
      tickRunning: 'Running periodic WAL checkpoint (PASSIVE)',
      tickCompleted: 'Periodic WAL checkpoint completed',
      tickFailed: 'Periodic WAL checkpoint failed',
      stopped: 'Stopped periodic WAL checkpoints',
      shutdownRunning: 'Running shutdown WAL checkpoint (TRUNCATE)',
      shutdownCompleted: 'Shutdown WAL checkpoint completed',
      shutdownFailed: 'Shutdown WAL checkpoint failed',
      backupRunning: 'Running pre-backup WAL checkpoint (PASSIVE)',
      backupCompleted: 'Pre-backup WAL checkpoint completed',
      backupFailed: 'Pre-backup WAL checkpoint failed',
      periodicSkipped: 'Not starting periodic WAL checkpoints: not in WAL mode',
      shutdownSkipped: 'Shutdown WAL checkpoint skipped: not in WAL mode',
      backupSkipped: 'Pre-backup WAL checkpoint skipped: not in WAL mode',
    },
  },
  {
    name: 'mount index',
    logModule: 'database:mount-index-protection',
    intervalKey: '__quilltapMountIndexCheckpointInterval',
    degradedKey: '__quilltapMountIndexDegraded',
    runIntegrityCheck: mountIndexProtection.runMountIndexIntegrityCheck,
    startPeriodicCheckpoints: mountIndexProtection.startMountIndexPeriodicCheckpoints,
    stopPeriodicCheckpoints: mountIndexProtection.stopMountIndexPeriodicCheckpoints,
    runShutdownCheckpoint: mountIndexProtection.runMountIndexShutdownCheckpoint,
    runBackupCheckpoint: mountIndexProtection.runMountIndexBackupCheckpoint,
    words: {
      integrityPassed: 'Mount index database integrity check passed',
      integrityFailed: 'Mount index database integrity check FAILED — entering degraded mode',
      integrityThrew: 'Mount index database integrity check threw an error — entering degraded mode',
      starting: 'Starting mount index periodic WAL checkpoints',
      tickRunning: 'Running mount index periodic WAL checkpoint (PASSIVE)',
      tickCompleted: 'Mount index periodic WAL checkpoint completed',
      tickFailed: 'Mount index periodic WAL checkpoint failed',
      stopped: 'Stopped mount index periodic WAL checkpoints',
      shutdownRunning: 'Running mount index shutdown WAL checkpoint (TRUNCATE)',
      shutdownCompleted: 'Mount index shutdown WAL checkpoint completed',
      shutdownFailed: 'Mount index shutdown WAL checkpoint failed',
      backupRunning: 'Running mount index pre-backup WAL checkpoint (PASSIVE)',
      backupCompleted: 'Mount index pre-backup WAL checkpoint completed',
      backupFailed: 'Mount index pre-backup WAL checkpoint failed',
      periodicSkipped: 'Not starting mount index periodic WAL checkpoints: not in WAL mode',
      shutdownSkipped: 'Mount index shutdown WAL checkpoint skipped: not in WAL mode',
      backupSkipped: 'Mount index pre-backup WAL checkpoint skipped: not in WAL mode',
    },
  },
  {
    name: 'LLM logs',
    logModule: 'database:llm-logs-protection',
    intervalKey: '__quilltapLLMLogsCheckpointInterval',
    degradedKey: '__quilltapLLMLogsDegraded',
    runIntegrityCheck: llmLogsProtection.runLLMLogsIntegrityCheck,
    startPeriodicCheckpoints: llmLogsProtection.startLLMLogsPeriodicCheckpoints,
    stopPeriodicCheckpoints: llmLogsProtection.stopLLMLogsPeriodicCheckpoints,
    runShutdownCheckpoint: llmLogsProtection.runLLMLogsShutdownCheckpoint,
    runBackupCheckpoint: llmLogsProtection.runLLMLogsBackupCheckpoint,
    words: {
      integrityPassed: 'LLM logs database integrity check passed',
      integrityFailed: 'LLM logs database integrity check FAILED — entering degraded mode',
      integrityThrew: 'LLM logs database integrity check threw an error — entering degraded mode',
      starting: 'Starting LLM logs periodic WAL checkpoints',
      tickRunning: 'Running LLM logs periodic WAL checkpoint (PASSIVE)',
      tickCompleted: 'LLM logs periodic WAL checkpoint completed',
      tickFailed: 'LLM logs periodic WAL checkpoint failed',
      stopped: 'Stopped LLM logs periodic WAL checkpoints',
      shutdownRunning: 'Running LLM logs shutdown WAL checkpoint (TRUNCATE)',
      shutdownCompleted: 'LLM logs shutdown WAL checkpoint completed',
      shutdownFailed: 'LLM logs shutdown WAL checkpoint failed',
      backupRunning: 'Running LLM logs pre-backup WAL checkpoint (PASSIVE)',
      backupCompleted: 'LLM logs pre-backup WAL checkpoint completed',
      backupFailed: 'LLM logs pre-backup WAL checkpoint failed',
      periodicSkipped: 'Not starting LLM logs periodic WAL checkpoints: not in WAL mode',
      shutdownSkipped: 'LLM logs shutdown WAL checkpoint skipped: not in WAL mode',
      backupSkipped: 'LLM logs pre-backup WAL checkpoint skipped: not in WAL mode',
    },
  },
];

function clearGlobals() {
  for (const key of INTERVAL_KEYS) {
    if (globals[key]) clearInterval(globals[key] as ReturnType<typeof setInterval>);
    globals[key] = undefined;
  }
  for (const key of DEGRADED_KEYS) globals[key] = undefined;
}

describe.each(CASES)('database protection — $name', (c) => {
  let log: ModuleLog;

  beforeEach(() => {
    jest.useFakeTimers();
    clearGlobals();
    jest.clearAllMocks();
    log = logFor(c.logModule);
    jest.clearAllMocks();
  });

  afterEach(() => {
    clearGlobals();
    jest.useRealTimers();
  });

  /** Every degraded flag that is set, by key. */
  const degradedFlags = () => DEGRADED_KEYS.filter((key) => globals[key] !== undefined);

  describe('integrity check', () => {
    it('passes on "ok" and sets no flag', () => {
      const db = mockDb();
      db.pragma.mockReturnValue('ok');

      expect(c.runIntegrityCheck(db as never)).toBe(true);

      expect(db.pragma.mock.calls).toEqual([['quick_check', { simple: true }]]);
      expect(log.info.mock.calls).toEqual([[c.words.integrityPassed]]);
      expect(log.error).not.toHaveBeenCalled();
      expect(degradedFlags()).toEqual([]);
    });

    it('reports a failed check and degrades only its own database', () => {
      const db = mockDb();
      db.pragma.mockReturnValue('*** in database main ***\nPage 3: btreeInitPage() returns error code 11');

      expect(c.runIntegrityCheck(db as never)).toBe(false);

      expect(log.error.mock.calls).toEqual([
        [c.words.integrityFailed, { result: '*** in database main ***\nPage 3: btreeInitPage() returns error code 11' }],
      ]);
      expect(log.info).not.toHaveBeenCalled();
      expect(degradedFlags()).toEqual(c.degradedKey ? [c.degradedKey] : []);
      if (c.degradedKey) expect(globals[c.degradedKey]).toBe(true);
    });

    it('reports a check that throws and degrades only its own database', () => {
      const db = mockDb();
      db.pragma.mockImplementation(() => {
        throw new Error('database disk image is malformed');
      });

      expect(c.runIntegrityCheck(db as never)).toBe(false);

      expect(log.error.mock.calls).toEqual([
        [c.words.integrityThrew, { error: 'database disk image is malformed' }],
      ]);
      expect(degradedFlags()).toEqual(c.degradedKey ? [c.degradedKey] : []);
      if (c.degradedKey) expect(globals[c.degradedKey]).toBe(true);
    });

    it('stringifies a thrown non-Error', () => {
      const db = mockDb();
      db.pragma.mockImplementation(() => {
        throw 'not an error object';
      });

      expect(c.runIntegrityCheck(db as never)).toBe(false);
      expect(log.error.mock.calls).toEqual([[c.words.integrityThrew, { error: 'not an error object' }]]);
    });
  });

  describe('periodic checkpoints', () => {
    it('starts an interval in its own global slot and no other', () => {
      c.startPeriodicCheckpoints(mockDb() as never);

      expect(INTERVAL_KEYS.filter((key) => globals[key] !== undefined)).toEqual([c.intervalKey]);
      expect(log.info.mock.calls).toEqual([[c.words.starting, { intervalMs: FIVE_MINUTES_MS }]]);
      // Nothing was running, so the stop that precedes a start logs nothing.
      expect(log.debug).not.toHaveBeenCalled();
    });

    it('runs a PASSIVE checkpoint every five minutes', () => {
      const db = mockDb();
      db.checkpoint.mockReturnValue([{ busy: 0, log: 0, checkpointed: 0 }]);
      c.startPeriodicCheckpoints(db as never);

      jest.advanceTimersByTime(FIVE_MINUTES_MS - 1);
      expect(db.checkpoint).not.toHaveBeenCalled();

      jest.advanceTimersByTime(1);
      expect(db.checkpoint.mock.calls).toEqual([['wal_checkpoint(PASSIVE)']]);
      expect(log.debug.mock.calls).toEqual([
        [c.words.tickRunning],
        [c.words.tickCompleted, { result: [{ busy: 0, log: 0, checkpointed: 0 }] }],
      ]);

      jest.advanceTimersByTime(FIVE_MINUTES_MS);
      expect(db.checkpoint).toHaveBeenCalledTimes(2);
    });

    it('is marked open under its database\'s name while it runs, and not after, a failure included (S13.P29)', () => {
      const open = () => operationsOpenSince(performance.now());
      const seen: string[][] = [];
      const db = mockDb();
      db.checkpoint
        .mockImplementationOnce(() => { seen.push(open()); return []; })
        .mockImplementationOnce(() => { seen.push(open()); throw new Error('database is locked'); });
      c.startPeriodicCheckpoints(db as never);

      for (let tick = 0; tick < 2; tick++) {
        jest.advanceTimersByTime(FIVE_MINUTES_MS);
        expect(open()).toEqual([]);
      }
      const label = { 'main database': '', 'mount index': 'mount index ', 'LLM logs': 'LLM logs ' }[c.name];
      expect(seen).toEqual([[`${label}WAL checkpoint`], [`${label}WAL checkpoint`]]);
    });

    it('logs a failed tick and keeps ticking', () => {
      const db = mockDb();
      db.checkpoint.mockImplementation(() => {
        throw new Error('database is locked');
      });
      c.startPeriodicCheckpoints(db as never);

      expect(() => jest.advanceTimersByTime(FIVE_MINUTES_MS)).not.toThrow();
      expect(log.error.mock.calls).toEqual([[c.words.tickFailed, { error: 'database is locked' }]]);

      jest.advanceTimersByTime(FIVE_MINUTES_MS);
      expect(db.checkpoint).toHaveBeenCalledTimes(2);
    });

    it('replaces a running interval when started again', () => {
      const first = mockDb();
      const second = mockDb();

      c.startPeriodicCheckpoints(first as never);
      const firstInterval = globals[c.intervalKey];
      c.startPeriodicCheckpoints(second as never);

      expect(globals[c.intervalKey]).not.toBe(firstInterval);
      // The replaced interval is announced as stopped, then the new one starts.
      expect(log.debug.mock.calls).toEqual([[c.words.stopped]]);

      jest.advanceTimersByTime(FIVE_MINUTES_MS);
      expect(first.checkpoint).not.toHaveBeenCalled();
      expect(second.checkpoint).toHaveBeenCalledWith('wal_checkpoint(PASSIVE)');
    });

    it('stops its interval and says so once', () => {
      const db = mockDb();
      c.startPeriodicCheckpoints(db as never);

      c.stopPeriodicCheckpoints();

      expect(globals[c.intervalKey]).toBeUndefined();
      expect(log.debug.mock.calls).toEqual([[c.words.stopped]]);

      c.stopPeriodicCheckpoints();
      expect(log.debug).toHaveBeenCalledTimes(1);

      jest.advanceTimersByTime(FIVE_MINUTES_MS);
      expect(db.checkpoint).not.toHaveBeenCalled();
    });

    it('leaves the other databases’ intervals alone when stopping', () => {
      for (const other of CASES) other.startPeriodicCheckpoints(mockDb() as never);

      c.stopPeriodicCheckpoints();

      expect(INTERVAL_KEYS.filter((key) => globals[key] === undefined)).toEqual([c.intervalKey]);
    });
  });

  describe('shutdown checkpoint', () => {
    it('runs TRUNCATE', () => {
      const db = mockDb();
      db.checkpoint.mockReturnValue([{ busy: 0, log: 0, checkpointed: 0 }]);

      c.runShutdownCheckpoint(db as never);

      expect(db.checkpoint.mock.calls).toEqual([['wal_checkpoint(TRUNCATE)']]);
      expect(log.info.mock.calls).toEqual([
        [c.words.shutdownRunning],
        [c.words.shutdownCompleted, { result: [{ busy: 0, log: 0, checkpointed: 0 }] }],
      ]);
    });

    it('never throws', () => {
      const db = mockDb();
      db.checkpoint.mockImplementation(() => {
        throw new Error('database is locked');
      });

      expect(() => c.runShutdownCheckpoint(db as never)).not.toThrow();
      expect(log.error.mock.calls).toEqual([[c.words.shutdownFailed, { error: 'database is locked' }]]);
    });
  });

  describe('pre-backup checkpoint', () => {
    it('runs PASSIVE', () => {
      const db = mockDb();
      db.checkpoint.mockReturnValue([{ busy: 0, log: 0, checkpointed: 0 }]);

      c.runBackupCheckpoint(db as never);

      expect(db.checkpoint.mock.calls).toEqual([['wal_checkpoint(PASSIVE)']]);
      expect(log.info.mock.calls).toEqual([
        [c.words.backupRunning],
        [c.words.backupCompleted, { result: [{ busy: 0, log: 0, checkpointed: 0 }] }],
      ]);
    });

    it('never throws', () => {
      const db = mockDb();
      db.checkpoint.mockImplementation(() => {
        throw new Error('database is locked');
      });

      expect(() => c.runBackupCheckpoint(db as never)).not.toThrow();
      expect(log.error.mock.calls).toEqual([[c.words.backupFailed, { error: 'database is locked' }]]);
    });
  });

  describe('outside WAL mode (the default truncate journal)', () => {
    it('starts no periodic checkpoints, and says so at debug', () => {
      const db = mockDb('truncate');

      c.startPeriodicCheckpoints(db as never);

      expect(globals[c.intervalKey]).toBeUndefined();
      expect(log.info).not.toHaveBeenCalled();
      expect(log.debug.mock.calls).toEqual([[c.words.periodicSkipped, { journalMode: 'truncate' }]]);

      jest.advanceTimersByTime(FIVE_MINUTES_MS * 2);
      expect(db.checkpoint).not.toHaveBeenCalled();
    });

    it('stops a periodic interval left from before, all the same', () => {
      c.startPeriodicCheckpoints(mockDb() as never);
      jest.clearAllMocks();

      c.startPeriodicCheckpoints(mockDb('delete') as never);

      expect(globals[c.intervalKey]).toBeUndefined();
      expect(log.debug.mock.calls).toEqual([
        [c.words.stopped],
        [c.words.periodicSkipped, { journalMode: 'delete' }],
      ]);
    });

    it('skips the shutdown checkpoint and never logs it as completed', () => {
      const db = mockDb('truncate');

      c.runShutdownCheckpoint(db as never);

      expect(db.checkpoint).not.toHaveBeenCalled();
      expect(log.info).not.toHaveBeenCalled();
      expect(log.debug.mock.calls).toEqual([[c.words.shutdownSkipped, { journalMode: 'truncate' }]]);
    });

    it('skips the pre-backup checkpoint and never logs it as completed', () => {
      const db = mockDb('truncate');

      c.runBackupCheckpoint(db as never);

      expect(db.checkpoint).not.toHaveBeenCalled();
      expect(log.info).not.toHaveBeenCalled();
      expect(log.debug.mock.calls).toEqual([[c.words.backupSkipped, { journalMode: 'truncate' }]]);
    });

    it('checkpoints as before when the journal mode cannot be read', () => {
      const db = mockDb();
      db.pragma.mockImplementation((text: string) => {
        if (text === 'journal_mode') throw new Error('database is locked');
        return [{ busy: 0, log: 0, checkpointed: 0 }];
      });

      c.runShutdownCheckpoint(db as never);

      expect(db.pragma).toHaveBeenCalledWith('wal_checkpoint(TRUNCATE)');
      expect(log.info).toHaveBeenLastCalledWith(c.words.shutdownCompleted, {
        result: [{ busy: 0, log: 0, checkpointed: 0 }],
      });
    });
  });
});
