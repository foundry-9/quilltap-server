/**
 * SQLite Physical Backup Module
 *
 * Creates hot physical backups of the SQLite databases. These are byte-level
 * copies of the database files, independent of the logical backup system that
 * exports entities as JSON.
 *
 * Physical backups:
 * - Run automatically once per day (checked on startup, skipped if recent)
 * - Are stored under <data>/data/backups/
 * - Are copied by `snapshotDatabase` (`snapshot.ts`), which keeps the encryption key
 * - Follow a retention policy: all for 7 days, weekly for 4 weeks, monthly
 *   for 12 months, yearly forever
 *
 * The three databases (main, LLM logs, mount index) are backed up by one
 * routine; what differs between them is a {@link BackupSpec} each.
 *
 * `quilltap db backup` beside a running server asks for a set of its own
 * ({@link snapshotToNewFolder}), which retention never touches.
 *
 * @module lib/database/backends/sqlite/physical-backup
 */

import Database, { Database as DatabaseType } from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { logger } from '@/lib/logger';
import { getBackupsDir } from '@/lib/paths';
import { getErrorMessage, toError } from '@/lib/error-utils';
import { mapRows } from '@/lib/utils/for-each-row';
import { MAIN_DATABASE_CONNECTION, prepareConnection } from './prepare-connection';
import {
  PARTIAL_SNAPSHOT_ENDINGS,
  snapshotDatabase,
  snapshotSourcePath,
  type SnapshotDatabaseName,
  type SnapshotResult,
} from './snapshot';

const moduleLogger = logger.child({ module: 'database:physical-backup' });

// ============================================================================
// The three databases
// ============================================================================

/** What differs between one database's physical backups and another's. */
interface BackupSpec {
  /** The database, as `snapshotDatabase` names it. */
  readonly database: SnapshotDatabaseName;
  /**
   * The file name up to the timestamp. A backup is
   * `<filePrefix>YYYY-MM-DDTHHmmss.db`, e.g. `quilltap-2026-02-19T143022.db`.
   *
   * These names are on disk in every instance and retention finds its files
   * by them: a prefix must never change.
   */
  readonly filePrefix: string;
  /**
   * What this database's backup filenames match. Built from `filePrefix`, so
   * the name written and the name recognised cannot drift.
   */
  readonly filenamePattern: RegExp;
  /** The database's name in the "backup needed / skipping" debug lines. */
  readonly label: string;
  /** The log lines of one backup run. */
  readonly words: {
    readonly starting: string;
    readonly created: string;
    readonly failed: string;
  };
}

/** The timestamp part of a backup filename, one capture group per component. */
const TIMESTAMP_PATTERN = String.raw`(\d{4})-(\d{2})-(\d{2})T(\d{2})(\d{2})(\d{2})`;

function backupSpec(spec: Omit<BackupSpec, 'filenamePattern'>): BackupSpec {
  return {
    ...spec,
    filenamePattern: new RegExp(`^${spec.filePrefix}${TIMESTAMP_PATTERN}\\.db$`),
  };
}

// The main pattern does not swallow the other two databases' filenames: it
// requires a digit immediately after `quilltap-`.
const MAIN_BACKUP = backupSpec({
  database: 'main',
  filePrefix: 'quilltap-',
  label: 'main database',
  words: {
    starting: 'Starting physical database backup',
    created: 'Startup physical backup created',
    failed: 'Physical database backup failed',
  },
});

const LLM_LOGS_BACKUP = backupSpec({
  database: 'llm-logs',
  filePrefix: 'quilltap-llm-logs-',
  label: 'LLM logs',
  words: {
    starting: 'Starting LLM logs physical backup',
    created: 'LLM logs physical backup created',
    failed: 'LLM logs physical backup failed',
  },
});

/**
 * The mount index holds the document-store indexes and — since v4.3 — the
 * actual bytes of every database-backed document store, so it is part of the
 * user's data and must be backed up.
 */
const MOUNT_INDEX_BACKUP = backupSpec({
  database: 'mount-index',
  filePrefix: 'quilltap-mount-index-',
  label: 'mount index',
  words: {
    starting: 'Starting mount index physical backup',
    created: 'Mount index physical backup created',
    failed: 'Mount index physical backup failed',
  },
});

/** Every database with physical backups, in the order retention reports them. */
const BACKUP_SPECS: readonly BackupSpec[] = [MAIN_BACKUP, LLM_LOGS_BACKUP, MOUNT_INDEX_BACKUP];

// ============================================================================
// Backup filename format
// ============================================================================

/**
 * Generate a database's backup filename from the current local time.
 *
 * Format: <filePrefix>YYYY-MM-DDTHHmmss.db
 * Example: quilltap-2026-02-19T143022.db
 */
function generateBackupFilename(spec: BackupSpec): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const timestamp = [
    now.getFullYear(),
    '-', pad(now.getMonth() + 1),
    '-', pad(now.getDate()),
    'T',
    pad(now.getHours()),
    pad(now.getMinutes()),
    pad(now.getSeconds()),
  ].join('');

  return `${spec.filePrefix}${timestamp}.db`;
}

/**
 * Parse one database's backup filename into a Date (local time).
 *
 * @returns Date if filename matches that database's format, null otherwise
 */
function parseFilename(spec: BackupSpec, filename: string): Date | null {
  const match = spec.filenamePattern.exec(filename);
  if (!match) return null;

  const [, year, month, day, hour, minute, second] = match;
  return new Date(
    parseInt(year, 10),
    parseInt(month, 10) - 1,
    parseInt(day, 10),
    parseInt(hour, 10),
    parseInt(minute, 10),
    parseInt(second, 10),
  );
}

/** Parse a main database backup filename (quilltap-YYYY-MM-DDTHHmmss.db) into a Date. */
export function parseBackupFilename(filename: string): Date | null {
  return parseFilename(MAIN_BACKUP, filename);
}

/** Parse an LLM logs backup filename (quilltap-llm-logs-YYYY-MM-DDTHHmmss.db) into a Date. */
export function parseLLMLogsBackupFilename(filename: string): Date | null {
  return parseFilename(LLM_LOGS_BACKUP, filename);
}

/** Parse a mount index backup filename (quilltap-mount-index-YYYY-MM-DDTHHmmss.db) into a Date. */
export function parseMountIndexBackupFilename(filename: string): Date | null {
  return parseFilename(MOUNT_INDEX_BACKUP, filename);
}

// ============================================================================
// Backup interval
// ============================================================================

/** Minimum interval between automatic physical backups (24 hours). */
const BACKUP_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * Find a database's most recent backup.
 *
 * @returns Date of the newest backup, or null if none exist
 */
function findMostRecentBackup(spec: BackupSpec): Date | null {
  const backupsDir = getBackupsDir();
  if (!fs.existsSync(backupsDir)) return null;

  let newest: Date | null = null;
  for (const filename of fs.readdirSync(backupsDir)) {
    const date = parseFilename(spec, filename);
    if (date && (!newest || date.getTime() > newest.getTime())) {
      newest = date;
    }
  }
  return newest;
}

/**
 * Check whether enough time has elapsed since a database's last backup.
 */
function shouldCreateBackup(spec: BackupSpec): boolean {
  const lastBackup = findMostRecentBackup(spec);
  if (!lastBackup) {
    moduleLogger.debug(`No existing ${spec.label} backups found, backup needed`);
    return true;
  }

  const ageMs = Date.now() - lastBackup.getTime();
  if (ageMs < BACKUP_INTERVAL_MS) {
    moduleLogger.debug(`Recent ${spec.label} backup exists, skipping`, {
      lastBackup: lastBackup.toISOString(),
      ageHours: Math.round(ageMs / (60 * 60 * 1000) * 10) / 10,
    });
    return false;
  }

  moduleLogger.debug(`Last ${spec.label} backup is old enough, backup needed`, {
    lastBackup: lastBackup.toISOString(),
    ageHours: Math.round(ageMs / (60 * 60 * 1000) * 10) / 10,
  });
  return true;
}

// ============================================================================
// Physical Backup
// ============================================================================

/**
 * Create a physical backup of one database.
 *
 * Skips the backup if the database's most recent one is less than 24 hours
 * old. A failed copy leaves no file (`snapshotDatabase`). The server does
 * nothing else while the copy is written, which is acceptable at start-up.
 *
 * @returns The path to the created backup file, or null if skipped/failed
 */
async function createBackup(spec: BackupSpec): Promise<string | null> {
  if (!shouldCreateBackup(spec)) {
    return null;
  }

  const backupsDir = getBackupsDir();
  const filename = generateBackupFilename(spec);
  const backupPath = path.join(backupsDir, filename);

  try {
    // Ensure backups directory exists
    if (!fs.existsSync(backupsDir)) {
      fs.mkdirSync(backupsDir, { recursive: true });
      moduleLogger.debug('Created backups directory', { path: backupsDir });
    }

    moduleLogger.info(spec.words.starting, {
      destination: backupPath,
    });

    const { sizeBytes } = snapshotDatabase(spec.database, backupPath);
    moduleLogger.info(spec.words.created, {
      path: backupPath,
      sizeBytes,
    });

    return backupPath;
  } catch (error) {
    moduleLogger.error(spec.words.failed, {
      destination: backupPath,
      error: getErrorMessage(error),
    });
    return null;
  }
}

/**
 * Create a physical backup of the main database.
 *
 * @returns The path to the created backup file, or null if skipped/failed
 */
export async function createPhysicalBackup(): Promise<string | null> {
  return createBackup(MAIN_BACKUP);
}

/**
 * Create a physical backup of the LLM logs database (quilltap-llm-logs.db).
 *
 * @returns The path to the created backup file, or null if skipped/failed
 */
export async function createLLMLogsPhysicalBackup(): Promise<string | null> {
  return createBackup(LLM_LOGS_BACKUP);
}

/**
 * Create a physical backup of the mount index database
 * (quilltap-mount-index.db).
 *
 * @returns The path to the created backup file, or null if skipped/failed
 */
export async function createMountIndexPhysicalBackup(): Promise<string | null> {
  return createBackup(MOUNT_INDEX_BACKUP);
}

// ============================================================================
// A snapshot folder
// ============================================================================

/** One database of a snapshot folder: its file, or why it could not be copied. */
export type SnapshotCopy =
  | ({ database: SnapshotDatabaseName; file: string } & SnapshotResult)
  | { database: SnapshotDatabaseName; error: Error };

/** How many times a taken folder name is moved on by a second. */
const MAX_FOLDER_ATTEMPTS = 60;

/**
 * Make a new folder `YYYY-MM-DDTHH-MM-SS` (UTC) in the backups folder and
 * answer its name. `quilltap db backups` knows a snapshot folder by that form,
 * so a second one in the same second takes the next second's name.
 */
function makeSnapshotFolder(backupsDir: string): string {
  fs.mkdirSync(backupsDir, { recursive: true });
  const now = Date.now();
  for (let attempt = 0; ; attempt++) {
    const folder = new Date(now + attempt * 1000).toISOString().slice(0, 19).replace(/:/g, '-');
    try {
      fs.mkdirSync(path.join(backupsDir, folder));
      return folder;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || attempt >= MAX_FOLDER_ATTEMPTS) throw error;
    }
  }
}

/**
 * Copy the named databases, under their live file names, into a new folder of
 * the backups folder. The caller has no say in where: only the folder's name
 * is answered.
 *
 * Requests are answered between two databases and not during one, so each copy
 * is whole in itself, and something saved in between is in the later copies
 * and not in the earlier. A database that fails does not stop the others.
 */
export async function snapshotToNewFolder(
  databases: readonly SnapshotDatabaseName[],
): Promise<{ folder: string; copies: SnapshotCopy[] }> {
  const backupsDir = getBackupsDir();
  const folder = makeSnapshotFolder(backupsDir);
  const folderPath = path.join(backupsDir, folder);
  moduleLogger.info('Writing a database snapshot folder', { path: folderPath, databases });

  const copies = await mapRows(new Set(databases), (database): SnapshotCopy => {
    const file = path.basename(snapshotSourcePath(database));
    try {
      return { database, file, ...snapshotDatabase(database, path.join(folderPath, file)) };
    } catch (error) {
      moduleLogger.error('A database is missing from a snapshot folder', {
        database,
        path: folderPath,
        error: getErrorMessage(error),
      });
      return { database, error: toError(error) };
    }
  }, { budgetMs: 0 }); // a turn after every copy, however short

  if (copies.every((copy) => 'error' in copy)) {
    try {
      fs.rmdirSync(folderPath);
    } catch (error) {
      moduleLogger.debug('Could not remove an empty snapshot folder', { path: folderPath, error: getErrorMessage(error) });
    }
  }
  return { folder, copies };
}

// ============================================================================
// Retention Policy
// ============================================================================

/**
 * Apply the retention policy to physical backups.
 *
 * Keeps:
 * - All backups less than 7 days old
 * - 1 per week for weeks 1-4
 * - 1 per month for months 1-12
 * - 1 per year indefinitely
 *
 * Within each weekly/monthly bucket, the OLDEST backup in range is kept so
 * that it has the most runway to age into the next bucket on the following
 * day's retention pass. Picking the newest caused a cascade where every
 * weekly-bucket backup was replaced (and deleted) the day after it first
 * entered the bucket, so nothing ever aged past ~8 days.
 */
export async function applyRetentionPolicy(): Promise<void> {
  const backupsDir = getBackupsDir();

  try {
    if (!fs.existsSync(backupsDir)) {
      return;
    }

    const files = fs.readdirSync(backupsDir);
    removeAbandonedPartials(backupsDir, files);

    // Collect each database's backups separately so retention buckets never
    // cross-delete across databases. A filename matches at most one
    // database's pattern, so the order the specs are tried in decides nothing.
    const allSets = BACKUP_SPECS.map((spec) => ({
      spec,
      label: spec.database,
      items: [] as { filename: string; date: Date }[],
    }));

    for (const filename of files) {
      for (const set of allSets) {
        const date = parseFilename(set.spec, filename);
        if (date) {
          set.items.push({ filename, date });
          break;
        }
      }
    }

    // Apply retention to each backup set
    for (const { label, items } of allSets) {
      if (items.length === 0) {
        continue;
      }

      // Sort newest first
      items.sort((a, b) => b.date.getTime() - a.date.getTime());

      const now = new Date();
      const msPerDay = 24 * 60 * 60 * 1000;
      const keep = new Set<string>();

      // Phase 1: Keep all backups < 7 days old
      for (const backup of items) {
        const ageMs = now.getTime() - backup.date.getTime();
        if (ageMs < 7 * msPerDay) {
          keep.add(backup.filename);
        }
      }

      // Phase 2: Keep 1 per week for weeks 1-4 (days 7-28).
      // Iterate oldest-first so the picked backup can age into the next bucket.
      for (let week = 1; week <= 4; week++) {
        const weekStart = 7 * week * msPerDay;
        const weekEnd = 7 * (week + 1) * msPerDay;

        for (let i = items.length - 1; i >= 0; i--) {
          const backup = items[i];
          const ageMs = now.getTime() - backup.date.getTime();
          if (ageMs >= weekStart && ageMs < weekEnd) {
            keep.add(backup.filename);
            break;
          }
        }
      }

      // Phase 3: Keep 1 per month for months 1-12 (approx days 28-388).
      // Iterate oldest-first for the same reason as Phase 2.
      for (let month = 1; month <= 12; month++) {
        const monthStart = (28 + (month - 1) * 30) * msPerDay;
        const monthEnd = (28 + month * 30) * msPerDay;

        for (let i = items.length - 1; i >= 0; i--) {
          const backup = items[i];
          const ageMs = now.getTime() - backup.date.getTime();
          if (ageMs >= monthStart && ageMs < monthEnd) {
            keep.add(backup.filename);
            break;
          }
        }
      }

      // Phase 4: Keep 1 per year for anything older than 12 months
      const yearBuckets = new Map<number, string>();
      for (const backup of items) {
        const ageMs = now.getTime() - backup.date.getTime();
        if (ageMs >= 388 * msPerDay) {
          const year = backup.date.getFullYear();
          if (!yearBuckets.has(year)) {
            yearBuckets.set(year, backup.filename);
          }
        }
      }
      for (const filename of yearBuckets.values()) {
        keep.add(filename);
      }

      // Delete backups not in the keep set
      let deleted = 0;
      for (const backup of items) {
        if (!keep.has(backup.filename)) {
          try {
            fs.unlinkSync(path.join(backupsDir, backup.filename));
            deleted++;
          } catch (error) {
            moduleLogger.warn('Failed to delete old backup', {
              filename: backup.filename,
              error: getErrorMessage(error),
            });
          }
        }
      }

      if (deleted > 0) {
        moduleLogger.info('Retention policy applied', {
          database: label,
          totalBackups: items.length,
          kept: keep.size,
          deleted,
        });
      } else {
        moduleLogger.debug('Retention policy applied, no backups deleted', {
          database: label,
          totalBackups: items.length,
        });
      }
    }
  } catch (error) {
    moduleLogger.error('Failed to apply retention policy', {
      error: getErrorMessage(error),
    });
    // Never throw — retention policy failure should not affect startup
  }
}

/**
 * Delete the half-written copies of daily backups that a process which died
 * left behind. A copy is made in one synchronous step by the one process that
 * holds the instance, so none can be under way here.
 */
function removeAbandonedPartials(backupsDir: string, files: readonly string[]): void {
  for (const filename of files) {
    const ending = PARTIAL_SNAPSHOT_ENDINGS.find((end) => filename.endsWith(end));
    if (!ending) continue;
    const whole = filename.slice(0, -ending.length);
    if (!BACKUP_SPECS.some((spec) => parseFilename(spec, whole))) continue;
    try {
      fs.unlinkSync(path.join(backupsDir, filename));
      moduleLogger.info('Deleted a half-written backup', { filename });
    } catch (error) {
      moduleLogger.warn('Failed to delete a half-written backup', { filename, error: getErrorMessage(error) });
    }
  }
}

// ============================================================================
// Reading a main-database backup
// ============================================================================

/** The main-database backups in the backups folder, newest first. */
export function listMainDatabaseBackups(): string[] {
  const backupsDir = getBackupsDir();
  if (!fs.existsSync(backupsDir)) return [];
  return fs
    .readdirSync(backupsDir)
    .filter((name) => parseBackupFilename(name) !== null)
    .sort((a, b) => b.localeCompare(a));
}

/** Why a main-database backup could not be opened. */
export class BackupOpenError extends Error {
  constructor(
    message: string,
    readonly reason: 'bad-name' | 'not-found' | 'unreadable',
  ) {
    super(message);
    this.name = 'BackupOpenError';
  }
}

/**
 * Open one main-database backup, by its file name in the backups folder,
 * read-only and keyed like the live database (a backup is a `VACUUM INTO`
 * copy, so it carries the same key). Only a bare file name that matches the
 * main-database backup pattern is accepted: no path, no other database's
 * backup. The caller closes the handle.
 *
 * @throws {BackupOpenError} for a bad name, a missing file, or a file the
 *   key does not open (a backup taken before the key last changed).
 */
export function openMainDatabaseBackupReadonly(fileName: string): DatabaseType {
  if (path.basename(fileName) !== fileName || parseBackupFilename(fileName) === null) {
    throw new BackupOpenError(
      `"${fileName}" is not the name of a main-database backup (quilltap-YYYY-MM-DDTHHmmss.db in the backups folder)`,
      'bad-name',
    );
  }
  const filePath = path.join(getBackupsDir(), fileName);
  if (!fs.existsSync(filePath)) {
    throw new BackupOpenError(`There is no backup named "${fileName}" in the backups folder`, 'not-found');
  }
  const db = new Database(filePath, { readonly: true, fileMustExist: true });
  try {
    prepareConnection(db, MAIN_DATABASE_CONNECTION);
    db.pragma('query_only = ON');
  } catch (error) {
    db.close();
    moduleLogger.warn('Could not open a main-database backup', { fileName, error: getErrorMessage(error) });
    throw new BackupOpenError(
      `The backup "${fileName}" could not be opened with this instance's key (it may predate a key change)`,
      'unreadable',
    );
  }
  moduleLogger.debug('Opened a main-database backup read-only', { fileName });
  return db;
}
