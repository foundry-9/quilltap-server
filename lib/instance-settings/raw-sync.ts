/**
 * Synchronous access to raw `instance_settings` rows, over the parent's main
 * connection.
 *
 * For the code that must read or write a key synchronously: the start-up
 * steps that record a one-shot marker (`headshoulders_backfill_enqueued_v1`,
 * `shared_wardrobe_moved_to_general_v1`, `wardrobe_folder_migrated_v1`,
 * `commonplace_mirrors_rewritten_v2`) or
 * consume the built-in template re-key map, the list of owed Commonplace files,
 * which a transaction may write (`commonplace_files_owed_v1`), and the backup's
 * dump of every row. The value is the stored text, unparsed. Each function answers its
 * "no database" value when the connection is not open and throws on a failed
 * statement, so a caller keeps its own handling of a failure.
 *
 * Only this module names the table in SQL outside `migrations/`, the version
 * guard with its read, `lib/startup/highest-app-version.ts`, and the question
 * asked before a mount index is made, `mount-index-file.ts`
 * (`settings-store-chokepoint.test.ts`).
 *
 * @module instance-settings/raw-sync
 */

import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { logger } from '@/lib/logger';

/** One stored row: the key and its value as stored. */
export interface RawInstanceSettingRow {
  key: string;
  value: string;
}

/** A key's stored text; null when the row is absent or the database is not open. */
export function readInstanceSettingTextSync(key: string): string | null {
  const db = getRawDatabase();
  if (!db) return null;
  const row = db
    .prepare(`SELECT "value" FROM "instance_settings" WHERE "key" = ?`)
    .get(key) as { value: string } | undefined;
  logger.debug('[InstanceSettings] Read a raw setting', { key, found: row !== undefined });
  return row?.value ?? null;
}

/** Upsert a key's text. False when the database is not open (nothing written). */
export function writeInstanceSettingTextSync(key: string, value: string): boolean {
  const db = getRawDatabase();
  if (!db) return false;
  db.prepare(
    `INSERT INTO "instance_settings" ("key", "value") VALUES (?, ?)
     ON CONFLICT("key") DO UPDATE SET "value" = excluded."value"`,
  ).run(key, value);
  logger.debug('[InstanceSettings] Wrote a raw setting', { key });
  return true;
}

/** Delete a key. False when the database is not open (nothing deleted). */
export function deleteInstanceSettingSync(key: string): boolean {
  const db = getRawDatabase();
  if (!db) return false;
  db.prepare(`DELETE FROM "instance_settings" WHERE "key" = ?`).run(key);
  logger.debug('[InstanceSettings] Deleted a raw setting', { key });
  return true;
}

/** Every stored row, unordered; null when the database is not open. */
export function dumpInstanceSettingRowsSync(): RawInstanceSettingRow[] | null {
  const db = getRawDatabase();
  if (!db) return null;
  const rows = db.prepare('SELECT "key", "value" FROM "instance_settings"').all() as RawInstanceSettingRow[];
  logger.debug('[InstanceSettings] Dumped every raw setting', { rowCount: rows.length });
  return rows;
}
