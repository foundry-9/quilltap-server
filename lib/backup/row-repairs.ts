/**
 * Runs the repairs that the rows of a file from an older version need
 * (refactor 5.1, S14.P15). The one door for them: a restore and a `.qtap` import
 * run no migrations, so what a migration put right here comes back with an older
 * file, and each such migration says how to mend it (`carriedRows`,
 * `migrations/types.ts`; the repairs are in `migrations/lib/row-repairs/`).
 *
 * A backup and an export list the repairs their instance has had (`rowRepairs`
 * in the manifest), and a file gets the ones it lacks. A file with no list gets
 * those newer than the version that made it, or all of them when that cannot be
 * read. A few run whatever the file says (`RowRepair.always`).
 *
 * A repair that fails is a warning, and the restore or import goes on.
 *
 * @module backup/row-repairs
 */

import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase, isMountIndexDegraded } from '@/lib/database/backends/sqlite/mount-index-client';
import { invalidateAll } from '@/lib/mount-index/mount-chunk-cache';
import { getRepositories } from '@/lib/repositories/factory';
import { getStoredTimeZoneOrThrow } from '@/lib/instance-settings';
import { memoryTimeZoneFor } from '@/lib/memory/time/calendar';
import { compareVersions, parseVersion } from '@/lib/utils/semver';
import { isMigrationRecordedIn } from '@/migrations/lib/ledger-read';
import { ROW_REPAIRS, type FileRow, type FileRows, type RepairReport, type RowRepair, type WrittenRows } from '@/migrations/lib/row-repairs';

const moduleLogger = logger.child({ module: 'backup:row-repairs' });

/** What a file says of itself. It comes from outside, so either may be anything. */
export type RepairManifest = { rowRepairs?: unknown; appVersion?: unknown } | null | undefined;

/** The kinds of rows a repair may change. */
const FILE_ROW_KINDS = ['connectionProfiles', 'chats', 'memories', 'conversationAnnotations'] as const satisfies ReadonlyArray<keyof FileRows>;

/**
 * The repairs this instance has recorded, for the manifest of a backup or an
 * export. Undefined, and so left out, when the ledger cannot be read: the file
 * is then judged by its version, and never as one that has had none.
 */
export function recordedRowRepairs(): string[] | undefined {
  try {
    const db = getRawDatabase();
    if (!db) {
      moduleLogger.warn('No database to read the recorded repairs from; the file will not list them');
      return undefined;
    }
    const recorded = ROW_REPAIRS.map((repair) => repair.id).filter((id) => isMigrationRecordedIn(db, id));
    moduleLogger.debug('Listed the recorded repairs of rows', { recorded: recorded.length, of: ROW_REPAIRS.length });
    return recorded;
  } catch (error) {
    moduleLogger.warn('Could not read the recorded repairs; the file will not list them', { error: getErrorMessage(error) });
    return undefined;
  }
}

/** Whether a version came before the repair. A prerelease is older than its release. */
function versionLacks(repair: RowRepair, appVersion: unknown): boolean {
  const version = typeof appVersion === 'string' ? appVersion : '';
  if (!parseVersion(version)) return true;
  if (compareVersions(version, repair.since) < 0) return true;
  const line = repair.notInDevBuildsOf;
  // `5.1.0-dev.4` is lower than `5.1.0` and of its line.
  return line !== undefined && compareVersions(version, line) < 0 && compareVersions(version, `${line}-0`) >= 0;
}

/** Whether a file needs a repair: always, or by its own list, or by the version that made it. */
export function fileLacksRepair(repair: RowRepair, manifest: RepairManifest): boolean {
  if (repair.always) return true;
  if (Array.isArray(manifest?.rowRepairs)) return !manifest.rowRepairs.includes(repair.id);
  return versionLacks(repair, manifest?.appVersion);
}

/** Log a repair's report, and pass on what the person should read. */
function settle(repair: RowRepair, report: RepairReport, warnings: string[]): void {
  for (const { message, context } of report.details ?? []) moduleLogger.warn(message, { repair: repair.id, ...context });
  warnings.push(...(report.notes ?? []));
  const counts = { repair: repair.id, changed: report.changed, skipped: report.skipped };
  if (report.changed + report.skipped > 0) moduleLogger.info('Repaired rows from an older file', counts);
  else moduleLogger.debug('A repair found nothing to mend', counts);
}

function noteFailure(repair: RowRepair, error: unknown, warnings: string[]): void {
  warnings.push(`Failed to ${repair.what}: ${publicErrorMessage(error)}`);
  moduleLogger.warn('A repair of rows from a file failed', { repair: repair.id, error: getErrorMessage(error) });
}

/** The zone of this instance's memory calendar. A setting that cannot be read throws, so that no date is written by a guess. */
const timeZoneHere = async (): Promise<string> => memoryTimeZoneFor((await getStoredTimeZoneOrThrow())?.timeZone);

/** When messages of this instance were said. */
const messageDatesHere: FileRows['messageDates'] = (ids) => getRepositories().chats.findMessageDates(ids);

/**
 * The file's rows with the repairs it lacks, before anything is written. The
 * file's own rows and arrays are left as they are: the answer is a copy where
 * something changed. `timeZone` answers the memory calendar's zone once the rows
 * are in. A restore says it, because it can bring a zone; an import brings none.
 * `messageDates` answers for the messages that are here and not in the file.
 */
export async function repairFileRows<T extends object>(
  data: T,
  manifest: RepairManifest,
  { timeZone = timeZoneHere, messageDates = messageDatesHere, warnings }: Partial<Pick<FileRows, 'timeZone' | 'messageDates'>> & { warnings: string[] },
): Promise<T> {
  const carried = data as Partial<Record<(typeof FILE_ROW_KINDS)[number], unknown>>;
  const rows: FileRows = { timeZone, messageDates };
  for (const kind of FILE_ROW_KINDS) {
    const held = carried[kind];
    if (Array.isArray(held)) rows[kind] = [...(held as FileRow[])];
  }
  const due = ROW_REPAIRS.filter((repair) => repair.onFile && fileLacksRepair(repair, manifest));
  moduleLogger.debug('Repairing the rows of a file', {
    due: due.map((repair) => repair.id),
    listed: Array.isArray(manifest?.rowRepairs),
    appVersion: manifest?.appVersion ?? null,
  });
  for (const repair of due) {
    try {
      settle(repair, await repair.onFile!(rows), warnings);
    } catch (error) {
      noteFailure(repair, error, warnings);
    }
  }
  const { timeZone: _timeZone, messageDates: _messageDates, ...repaired } = rows;
  return { ...data, ...repaired };
}

/** Run the repairs of written rows that belong at one place of a restore. `written` is null when that could not be told. */
export async function repairWrittenRows(
  at: NonNullable<RowRepair['onDatabase']>['at'],
  manifest: RepairManifest,
  { written, warnings }: { written: WrittenRows | null; warnings: string[] },
): Promise<void> {
  for (const repair of ROW_REPAIRS) {
    if (repair.onDatabase?.at !== at) continue;
    if (!fileLacksRepair(repair, manifest)) {
      moduleLogger.debug('The file has had this repair already', { repair: repair.id, appVersion: manifest?.appVersion ?? null });
      continue;
    }
    try {
      const databases = { main: getRawDatabase(), mountIndex: isMountIndexDegraded() ? null : getRawMountIndexDatabase() };
      const report = await repair.onDatabase.run(databases, written);
      // A repair works below the repositories, and can take the vectors of a file.
      if (report.changed > 0) invalidateAll();
      settle(repair, report, warnings);
    } catch (error) {
      noteFailure(repair, error, warnings);
    }
  }
}
