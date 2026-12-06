/**
 * Physical backups of the three databases are one routine with three sets of
 * particulars. This suite pins the particulars side by side:
 *
 *   - the file name each database's backup gets, to the character — instances
 *     in the field hold years of these, and retention finds them by name;
 *   - which names each parser accepts, and that none accepts another's;
 *   - the exact `VACUUM INTO` statement;
 *   - every INFO / WARN / ERROR line and the label each database carries in
 *     the "backup needed" and retention lines.
 *
 * `physical-backup.test.ts` covers the retention buckets and the happy paths.
 */

import {
  createPhysicalBackup,
  createLLMLogsPhysicalBackup,
  createMountIndexPhysicalBackup,
  parseBackupFilename,
  parseLLMLogsBackupFilename,
  parseMountIndexBackupFilename,
  applyRetentionPolicy,
} from '@/lib/database/backends/sqlite/physical-backup';
import fs from 'fs';
import { getBackupsDir } from '@/lib/paths';
import { logger } from '@/lib/logger';

jest.mock('@/lib/logger', () => {
  const mockChildren: Record<string, Record<string, jest.Mock>> = {};
  const child = jest.fn((context: { module?: string }) => {
    const key = context?.module ?? '';
    mockChildren[key] ??= { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    return mockChildren[key];
  });
  return { logger: { child, debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() } };
});

jest.mock('fs', () => ({
  existsSync: jest.fn(),
  mkdirSync: jest.fn(),
  statSync: jest.fn(),
  unlinkSync: jest.fn(),
  readdirSync: jest.fn(),
}));

jest.mock('@/lib/paths', () => ({
  getBackupsDir: jest.fn(),
}));

type ModuleLog = Record<'debug' | 'info' | 'warn' | 'error', jest.Mock>;
const log = (logger.child as unknown as (context: { module: string }) => ModuleLog)({
  module: 'database:physical-backup',
});

const mockFs = jest.mocked(fs);
const BACKUPS_DIR = '/mock/data/backups';

/** 2026-02-19 14:30:22, local time — the moment every test runs at. */
const NOW = new Date(2026, 1, 19, 14, 30, 22);
const STAMP = '2026-02-19T143022';
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

function stamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

function mockDb() {
  return { exec: jest.fn(), pragma: jest.fn() };
}

interface BackupCase {
  name: string;
  create: (db: never) => Promise<string | null>;
  parse: (filename: string) => Date | null;
  /** Everything before the timestamp. */
  prefix: string;
  /** The name in the "backup needed / skipping" lines. */
  label: string;
  /** The `database` field of the retention lines. */
  retentionLabel: string;
  words: { starting: string; created: string; failed: string; cleanupFailed: string };
}

const CASES: BackupCase[] = [
  {
    name: 'main database',
    create: createPhysicalBackup,
    parse: parseBackupFilename,
    prefix: 'quilltap-',
    label: 'main database',
    retentionLabel: 'main',
    words: {
      starting: 'Starting physical database backup',
      created: 'Startup physical backup created',
      failed: 'Physical database backup failed',
      cleanupFailed: 'Failed to clean up partial backup file',
    },
  },
  {
    name: 'LLM logs',
    create: createLLMLogsPhysicalBackup,
    parse: parseLLMLogsBackupFilename,
    prefix: 'quilltap-llm-logs-',
    label: 'LLM logs',
    retentionLabel: 'llm-logs',
    words: {
      starting: 'Starting LLM logs physical backup',
      created: 'LLM logs physical backup created',
      failed: 'LLM logs physical backup failed',
      cleanupFailed: 'Failed to clean up partial LLM logs backup file',
    },
  },
  {
    name: 'mount index',
    create: createMountIndexPhysicalBackup,
    parse: parseMountIndexBackupFilename,
    prefix: 'quilltap-mount-index-',
    label: 'mount index',
    retentionLabel: 'mount-index',
    words: {
      starting: 'Starting mount index physical backup',
      created: 'Mount index physical backup created',
      failed: 'Mount index physical backup failed',
      cleanupFailed: 'Failed to clean up partial mount index backup file',
    },
  },
];

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(NOW);
  jest.resetAllMocks();
  jest.mocked(getBackupsDir).mockReturnValue(BACKUPS_DIR);
  mockFs.existsSync.mockReturnValue(true);
  mockFs.statSync.mockReturnValue({ size: 1024000 } as never);
  mockFs.readdirSync.mockReturnValue([] as never);
});

afterEach(() => {
  jest.useRealTimers();
});

describe.each(CASES)('physical backup — $name', (c) => {
  const fileAt = (date: Date) => `${c.prefix}${stamp(date)}.db`;
  const expectedPath = `${BACKUPS_DIR}/${c.prefix}${STAMP}.db`;

  describe('the file it writes', () => {
    it('is named for the database and the local time, to the second', async () => {
      const db = mockDb();

      await expect(c.create(db as never)).resolves.toBe(expectedPath);

      expect(db.exec.mock.calls).toEqual([[`VACUUM INTO '${expectedPath}'`]]);
    });

    it('zero-pads every part of the timestamp', async () => {
      jest.setSystemTime(new Date(2027, 0, 2, 3, 4, 5));

      await expect(c.create(mockDb() as never)).resolves.toBe(`${BACKUPS_DIR}/${c.prefix}2027-01-02T030405.db`);
    });

    it('doubles a single quote in the destination', async () => {
      jest.mocked(getBackupsDir).mockReturnValue("/mock/o'brien/backups");
      const db = mockDb();

      await expect(c.create(db as never)).resolves.toBe(`/mock/o'brien/backups/${c.prefix}${STAMP}.db`);

      expect(db.exec.mock.calls).toEqual([[`VACUUM INTO '/mock/o''brien/backups/${c.prefix}${STAMP}.db'`]]);
    });

    it('goes in a backups directory it creates when missing', async () => {
      mockFs.existsSync.mockReturnValue(false);

      await c.create(mockDb() as never);

      expect(mockFs.mkdirSync.mock.calls).toEqual([[BACKUPS_DIR, { recursive: true }]]);
    });

    it('needs no directory made when it is there', async () => {
      await c.create(mockDb() as never);

      expect(mockFs.mkdirSync).not.toHaveBeenCalled();
    });
  });

  describe('what it logs', () => {
    it('announces the backup and its size', async () => {
      await c.create(mockDb() as never);

      expect(log.debug).toHaveBeenCalledWith(`No existing ${c.label} backups found, backup needed`);
      expect(log.info.mock.calls).toEqual([
        [c.words.starting, { destination: expectedPath }],
        [c.words.created, { path: expectedPath, sizeBytes: 1024000 }],
      ]);
      expect(log.error).not.toHaveBeenCalled();
    });

    it('reports a failed backup and removes the partial file', async () => {
      const db = mockDb();
      db.exec.mockImplementation(() => {
        throw new Error('disk full');
      });

      await expect(c.create(db as never)).resolves.toBeNull();

      expect(log.error.mock.calls).toEqual([[c.words.failed, { destination: expectedPath, error: 'disk full' }]]);
      expect(mockFs.unlinkSync.mock.calls).toEqual([[expectedPath]]);
    });

    it('removes nothing when the failed backup left no file', async () => {
      const db = mockDb();
      db.exec.mockImplementation(() => {
        throw new Error('disk full');
      });
      mockFs.existsSync.mockImplementation((p) => p === BACKUPS_DIR);

      await expect(c.create(db as never)).resolves.toBeNull();

      expect(mockFs.unlinkSync).not.toHaveBeenCalled();
    });

    it('reports a partial file it could not remove, and still answers null', async () => {
      const db = mockDb();
      db.exec.mockImplementation(() => {
        throw new Error('disk full');
      });
      mockFs.unlinkSync.mockImplementation(() => {
        throw new Error('EPERM');
      });

      await expect(c.create(db as never)).resolves.toBeNull();

      expect(log.error.mock.calls).toEqual([
        [c.words.failed, { destination: expectedPath, error: 'disk full' }],
        [c.words.cleanupFailed, { path: expectedPath, error: 'EPERM' }],
      ]);
    });
  });

  describe('the daily interval', () => {
    it('skips when its own newest backup is under a day old', async () => {
      const recent = new Date(NOW.getTime() - 2 * HOUR_MS);
      mockFs.readdirSync.mockReturnValue([
        fileAt(new Date(NOW.getTime() - 3 * DAY_MS)),
        fileAt(recent),
        fileAt(new Date(NOW.getTime() - 9 * DAY_MS)),
      ] as never);
      const db = mockDb();

      await expect(c.create(db as never)).resolves.toBeNull();

      expect(db.exec).not.toHaveBeenCalled();
      expect(log.debug.mock.calls).toEqual([
        [`Recent ${c.label} backup exists, skipping`, { lastBackup: recent.toISOString(), ageHours: 2 }],
      ]);
      expect(log.info).not.toHaveBeenCalled();
    });

    it('backs up when its newest backup is over a day old', async () => {
      const old = new Date(NOW.getTime() - 25 * HOUR_MS);
      mockFs.readdirSync.mockReturnValue([fileAt(old)] as never);
      const db = mockDb();

      await expect(c.create(db as never)).resolves.toBe(expectedPath);

      expect(log.debug).toHaveBeenCalledWith(`Last ${c.label} backup is old enough, backup needed`, {
        lastBackup: old.toISOString(),
        ageHours: 25,
      });
    });

    it('is not put off by the other databases’ fresh backups', async () => {
      const recent = new Date(NOW.getTime() - 2 * HOUR_MS);
      mockFs.readdirSync.mockReturnValue(
        CASES.filter((other) => other !== c).map((other) => `${other.prefix}${stamp(recent)}.db`) as never,
      );
      const db = mockDb();

      await expect(c.create(db as never)).resolves.toBe(expectedPath);

      expect(db.exec).toHaveBeenCalledTimes(1);
    });
  });

  describe('its file name parser', () => {
    it('reads its own names back as local time', () => {
      expect(c.parse(`${c.prefix}${STAMP}.db`)).toEqual(NOW);
      expect(c.parse(`${c.prefix}2027-01-02T030405.db`)).toEqual(new Date(2027, 0, 2, 3, 4, 5));
    });

    it('does not validate the calendar: an out-of-range part rolls over', () => {
      expect(c.parse(`${c.prefix}2026-13-01T000000.db`)).toEqual(new Date(2027, 0, 1, 0, 0, 0));
    });

    it('accepts no other database’s names', () => {
      for (const other of CASES) {
        if (other === c) continue;
        expect(c.parse(`${other.prefix}${STAMP}.db`)).toBeNull();
      }
    });

    it.each([
      ['a leading character', (name: string) => `x${name}`],
      ['a trailing extension', (name: string) => `${name}.bak`],
      ['a journal suffix', (name: string) => `${name}-journal`],
      ['upper case', (name: string) => name.toUpperCase()],
      ['a lower-case t', (name: string) => name.replace('T', 't')],
      ['a space for the T', (name: string) => name.replace('T', ' ')],
      ['a five-digit time', (name: string) => name.replace('143022', '14302')],
      ['a seven-digit time', (name: string) => name.replace('143022', '1430220')],
      ['colons in the time', (name: string) => name.replace('143022', '14:30:22')],
      ['a two-digit year', (name: string) => name.replace('2026', '26')],
      ['a directory in front', (name: string) => `backups/${name}`],
    ])('rejects %s', (_what, mangle) => {
      expect(c.parse(mangle(`${c.prefix}${STAMP}.db`))).toBeNull();
    });
  });
});

describe('retention across the three databases', () => {
  const at = (prefix: string, daysAgo: number) => `${prefix}${stamp(new Date(NOW.getTime() - daysAgo * DAY_MS))}.db`;

  it('prunes each database’s set on its own, main first, and names it', async () => {
    // Three backups in one weekly bucket per database: the oldest is kept.
    const files = CASES.flatMap((c) => [at(c.prefix, 10), at(c.prefix, 13), at(c.prefix, 8)]);
    // Interleave so that the listing order cannot be what decides.
    mockFs.readdirSync.mockReturnValue([...files].reverse() as never);

    await applyRetentionPolicy();

    expect(mockFs.unlinkSync.mock.calls).toEqual(
      CASES.flatMap((c) => [[`${BACKUPS_DIR}/${at(c.prefix, 8)}`], [`${BACKUPS_DIR}/${at(c.prefix, 10)}`]]),
    );
    expect(log.info.mock.calls).toEqual(
      CASES.map((c) => [
        'Retention policy applied',
        { database: c.retentionLabel, totalBackups: 3, kept: 1, deleted: 2 },
      ]),
    );
  });

  it('says at debug which sets it left alone, and nothing about empty ones', async () => {
    mockFs.readdirSync.mockReturnValue([at('quilltap-llm-logs-', 1), at('quilltap-llm-logs-', 2)] as never);

    await applyRetentionPolicy();

    expect(mockFs.unlinkSync).not.toHaveBeenCalled();
    expect(log.info).not.toHaveBeenCalled();
    expect(log.debug.mock.calls).toEqual([
      ['Retention policy applied, no backups deleted', { database: 'llm-logs', totalBackups: 2 }],
    ]);
  });

  it('warns about a backup it could not delete and carries on', async () => {
    mockFs.readdirSync.mockReturnValue([at('quilltap-', 8), at('quilltap-', 10), at('quilltap-', 13)] as never);
    mockFs.unlinkSync.mockImplementationOnce(() => {
      throw new Error('EBUSY');
    });

    await applyRetentionPolicy();

    expect(log.warn.mock.calls).toEqual([
      ['Failed to delete old backup', { filename: at('quilltap-', 8), error: 'EBUSY' }],
    ]);
    expect(log.info.mock.calls).toEqual([
      ['Retention policy applied', { database: 'main', totalBackups: 3, kept: 1, deleted: 1 }],
    ]);
  });

  it('leaves files that are nobody’s backup', async () => {
    mockFs.readdirSync.mockReturnValue([
      'quilltap.db',
      'quilltap-llm-logs.db',
      'quilltap-mount-index.db',
      'quilltap-backup-2026-01-01T000000.db',
      'quilltap-2026-01-01T000000.db-journal',
      'notes.txt',
    ] as never);

    await applyRetentionPolicy();

    expect(mockFs.unlinkSync).not.toHaveBeenCalled();
    expect(log.debug).not.toHaveBeenCalled();
  });
});
