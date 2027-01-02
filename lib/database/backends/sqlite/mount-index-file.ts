/**
 * The mount index's file: the one place that makes it, and the question asked
 * first (refactor 5.1, S15.P22, #1690).
 *
 * The driver makes a file that is not there, and a new mount index looks like a
 * new instance: every character is dropped from the lists, because its vault
 * cannot be found. So every other opener passes `fileMustExist` (or opens
 * read-only, which makes nothing), and {@link openOrCreateMountIndexFile}
 * makes the file only when the main database names no store that it held.
 *
 * `__tests__/unit/architecture/mount-index-file.test.ts` fails on a
 * `new Database(` elsewhere that could make a file.
 *
 * @module lib/database/backends/sqlite/mount-index-file
 */

import fs from 'fs';
import Database, { type Database as DatabaseType } from 'better-sqlite3';
import { logger } from '@/lib/logger';
import type { StateKey } from '@/lib/instance-settings/keys';

const log = logger.child({ module: 'database:mount-index-file' });

/** The instance settings that name the three built-in stores. */
const BUILT_IN_STORE_SETTINGS = ['generalMountPointId', 'userUploadsMountPointId', 'lanternBackgroundsMountPointId'] as const;

/** What in the main database names a store of the mount index, with how many rows do. */
export interface MountIndexClaims {
  characters: number;
  projects: number;
  groups: number;
  builtInStores: number;
}

/**
 * The mount index is not there, and the main database names stores it held, or
 * could not be asked. Nothing was made.
 */
export class MountIndexMissingError extends Error {
  constructor(readonly path: string, readonly claims: MountIndexClaims | null) {
    super(
      claims
        ? `The mount index database is missing (${path}), and the main database names document stores that it holds. It was not made anew.`
        : `The mount index database is missing (${path}), and the main database is not open to say whether it should be there. It was not made anew.`,
    );
    this.name = 'MountIndexMissingError';
  }
}

function hasColumn(db: DatabaseType, table: string, column: string): boolean {
  return (db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?').get(table, column)) !== undefined;
}

/** The rows of `table` whose `column` names a store. A table or column from a later version than the database counts none. */
function countNamed(main: DatabaseType, table: string, column: string): number {
  if (!hasColumn(main, table, column)) return 0;
  return main.prepare(`SELECT COUNT(*) FROM "${table}" WHERE "${column}" IS NOT NULL AND "${column}" <> ''`).pluck().get() as number;
}

/**
 * What the main database names in the mount index, or null when it names
 * nothing: a new instance, or one from before there was a mount index.
 *
 * @throws when the main database cannot be read: that is not "names nothing"
 */
export function mountIndexClaims(main: DatabaseType): MountIndexClaims | null {
  const builtInStores = hasColumn(main, 'instance_settings', 'key')
    ? main
      .prepare(`SELECT COUNT(*) FROM "instance_settings" WHERE "value" <> '' AND "key" IN (${BUILT_IN_STORE_SETTINGS.map(() => '?').join(', ')})`)
      .pluck().get(...BUILT_IN_STORE_SETTINGS) as number
    : 0;
  const claims: MountIndexClaims = {
    characters: countNamed(main, 'characters', 'characterDocumentMountPointId'),
    projects: countNamed(main, 'projects', 'officialMountPointId'),
    groups: countNamed(main, 'groups', 'officialMountPointId'),
    builtInStores,
  };
  return Object.values(claims).some((count) => count > 0) ? claims : null;
}

/** What the main database says of the stores, all read at once. */
export interface NamedStores {
  /** Null when it names none. */
  claims: MountIndexClaims | null;
  /** The vaults of the characters who are not archived. None before the 4.6 cutover, until which a character could do without. */
  vaults: readonly string[];
  /** The stores that a start makes by itself: the built-in ones, and the official ones of projects and groups. */
  madeByStarts: ReadonlySet<string>;
  /** A restore has begun and not ended (`lib/instance-settings/unfinished-restore.ts`). */
  restoreUnfinished: boolean;
}

/** @throws when the main database cannot be read */
export function readNamedStores(main: DatabaseType): NamedStores {
  const ids = (table: string, column: string, where = ''): string[] =>
    hasColumn(main, table, column)
      ? main.prepare(`SELECT "${column}" FROM "${table}" WHERE "${column}" <> ''${where}`).pluck().all() as string[]
      : [];
  const settings = new Map(
    hasColumn(main, 'instance_settings', 'key')
      ? main.prepare('SELECT "key", "value" FROM "instance_settings"').raw().all() as Array<[string, string]>
      : [],
  );
  return {
    claims: mountIndexClaims(main),
    vaults: hasColumn(main, 'characters', 'readPropertiesFromDocumentStore')
      ? []
      : ids('characters', 'characterDocumentMountPointId', hasColumn(main, 'characters', 'archivedAt') ? ' AND "archivedAt" IS NULL' : ''),
    madeByStarts: new Set([
      ...BUILT_IN_STORE_SETTINGS.flatMap((key) => settings.get(key) ?? []),
      ...ids('projects', 'officialMountPointId'),
      ...ids('groups', 'officialMountPointId'),
    ]),
    restoreUnfinished: settings.has('restore_unfinished_v1' satisfies StateKey),
  };
}

/**
 * Whether the mount index holds stores, every one of them a store that a start
 * makes by itself, while characters name vaults. Any other store, a vault above
 * all, means that somebody has used the file.
 *
 * @throws when the mount index cannot be read
 */
export function holdsOnlyStandIns(named: NamedStores, mountIndex: DatabaseType): boolean {
  const stores = mountIndex.prepare('SELECT "id" FROM "doc_mount_points"').pluck().all() as string[];
  const others = stores.filter((id) => !named.madeByStarts.has(id)).length;
  log.debug('Compared the stores in the mount index with those the main database names', {
    vaults: named.vaults.length, stores: stores.length, others, restoreUnfinished: named.restoreUnfinished,
  });
  return named.vaults.length > 0 && stores.length > 0 && others === 0;
}

/**
 * The size in bytes of a database file, or null when nothing is at `path`. A
 * look that fails for another reason (a folder that may not be read) throws:
 * it does not say that the file is missing.
 */
export function databaseFileSize(path: string): number | null {
  try {
    return fs.statSync(path).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/**
 * Open the mount index read-write, unprepared (no key yet). A file that is not
 * there is made when `main` names no store, and only then.
 *
 * @throws MountIndexMissingError when it is missing and should not be, or when
 *   `main` is null, so that nobody can say
 */
export function openOrCreateMountIndexFile(path: string, main: DatabaseType | null): DatabaseType {
  try {
    return new Database(path, { fileMustExist: true });
  } catch (error) {
    if (databaseFileSize(path) !== null) throw error;
  }

  const claims = main ? mountIndexClaims(main) : null;
  if (!main || claims) {
    log.error('The mount index database is missing and is not made anew', { path, claims, mainOpen: main !== null });
    throw new MountIndexMissingError(path, claims);
  }
  log.info('Making the mount index database: the main database names no store', { path });
  return new Database(path);
}
