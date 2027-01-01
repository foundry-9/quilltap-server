/**
 * The newest Quilltap that has opened an instance, as its main database
 * records it: `instance_settings.highest_app_version`.
 *
 * The server's version guard (`version-guard.ts`) and the npm CLI both read it
 * here, the CLI through its core bundle (`lib/cli-core/index.ts`), so this
 * module imports nothing and logs nothing.
 *
 * @module startup/highest-app-version
 */

/** The `instance_settings` key. `storeCurrentVersion` is its one writer. */
export const HIGHEST_VERSION_KEY = 'highest_app_version';

/** The one method used, so that either SQLite driver fits. */
interface ReadableDatabase {
  prepare(sql: string): { get(...params: unknown[]): unknown };
}

/**
 * The stored version as it is written, without spaces around it, or null when the database records none:
 * a new one, or one from before the guard, which has no settings table. It may
 * not be a version at all; `isOlderThanInstance` allows for that.
 *
 * @throws when the database cannot be read. That is not "no version".
 */
export function readHighestAppVersion(db: ReadableDatabase): string | null {
  const table = db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'instance_settings'`).get();
  if (!table) return null;
  const row = db.prepare(`SELECT "value" FROM "instance_settings" WHERE "key" = ?`).get(HIGHEST_VERSION_KEY) as
    | { value: unknown }
    | undefined;
  return row ? String(row.value).trim() : null;
}
