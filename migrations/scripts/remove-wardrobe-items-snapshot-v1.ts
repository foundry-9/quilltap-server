/**
 * Migration: Remove the cleartext snapshot the wardrobe-items table drop left
 *
 * `drop-wardrobe-items-table-v1` (4.7) writes the table's rows to
 * `<instance>/backup/pre-drop-wardrobe-items.json` before dropping it: rows
 * from the encrypted database as plain JSON, which nothing reads and nothing
 * removed (#752).
 *
 * This waits until `wardrobe_items` is gone (the drop can take two starts),
 * then removes the file unless it may hold the only copy of a character's
 * wardrobe. The vault projection skips a character that has no vault and is
 * not repeated, and before #742 the drop went ahead anyway, so that
 * character's rows survive only in this file. A row is held elsewhere when
 * it has no owner (a shared item, moved into Quilltap General before the
 * drop), when its character no longer exists, or when its character's vault
 * was made before the snapshot was written. If any row fails that test (its
 * character has no vault, or got one only after the snapshot), or the file
 * or the mount index cannot be read, the file is left where it is and the
 * user is told once.
 *
 * That is also why the drop still writes the file: this migration runs after
 * it in the same start, removes the file when it is redundant, and keeps it
 * in the one case where it is not.
 *
 * The `backup/` directory is removed when the removal leaves it empty. A
 * file that cannot be removed fails the migration, which is resumable, so
 * the next start tries again.
 *
 * Migration ID: remove-wardrobe-items-snapshot-v1
 */

import fs from 'fs';
import type { Database as DatabaseType } from 'better-sqlite3';
import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import { addMigrationWarning } from '../lib/warnings';
import { reportProgress } from '../lib/progress';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
  sqliteColumnExists,
  openMountIndexDbIfPresent,
  tableExists,
} from '../lib/database-utils';
import {
  WARDROBE_ITEMS_SNAPSHOT,
  removeSnapshotDirIfEmpty,
  snapshotPath,
  snapshotResult,
} from '../lib/pre-drop-snapshots';

const MIGRATION_ID = 'remove-wardrobe-items-snapshot-v1';
const LOG_CONTEXT = `migration.${MIGRATION_ID}`;

/** Why the wardrobe snapshot must stay, or null when every row in it is held elsewhere. */
export function reasonToKeepWardrobeSnapshot(
  snapshotPath: string,
  mainDb: DatabaseType,
  mountDb: DatabaseType | null,
): string | null {
  let payload: { droppedAt?: unknown; rows?: unknown };
  try {
    payload = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));
  } catch (error) {
    return `it could not be read (${error instanceof Error ? error.message : String(error)})`;
  }
  const rows = Array.isArray(payload?.rows) ? (payload.rows as Array<Record<string, unknown>>) : null;
  if (!rows) return 'it is not a snapshot this migration recognizes';
  const droppedAt = typeof payload.droppedAt === 'string' ? Date.parse(payload.droppedAt) : NaN;

  const ownerIds = new Set<string>();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    reportProgress(i + 1, rows.length, 'wardrobe rows');
    if (typeof row?.characterId === 'string' && row.characterId) ownerIds.add(row.characterId);
  }
  if (ownerIds.size === 0) return null;

  if (!sqliteTableExists('characters') || !sqliteColumnExists('characters', 'characterDocumentMountPointId')) {
    return 'the characters table cannot say which characters have a vault';
  }
  const findCharacter = mainDb.prepare(
    `SELECT "characterDocumentMountPointId" AS vaultId FROM "characters" WHERE "id" = ?`,
  );
  const vaultIds = new Map<string, string | null>();
  let checked = 0;
  for (const id of ownerIds) {
    reportProgress(++checked, ownerIds.size, 'characters');
    const character = findCharacter.get(id) as { vaultId: string | null } | undefined;
    // A character that no longer exists owns nothing.
    if (character) vaultIds.set(id, character.vaultId);
  }
  if (vaultIds.size === 0) return null;

  const vaultless = [...vaultIds.values()].filter((vaultId) => !vaultId).length;
  if (vaultless > 0) return `${vaultless} character(s) with rows in it have no vault`;
  if (Number.isNaN(droppedAt)) return 'it does not say when it was written';
  if (!mountDb || !tableExists(mountDb, 'doc_mount_points')) {
    return 'the mount index is not there to say when each vault was made';
  }

  const findVault = mountDb.prepare(`SELECT "createdAt" AS createdAt FROM "doc_mount_points" WHERE "id" = ?`);
  let madeAfter = 0;
  let vaultsChecked = 0;
  for (const vaultId of vaultIds.values()) {
    reportProgress(++vaultsChecked, vaultIds.size, 'vaults');
    const vault = findVault.get(vaultId) as { createdAt: string | null } | undefined;
    const createdAt = vault?.createdAt ? Date.parse(vault.createdAt) : NaN;
    // A vault made after the snapshot was not there for the projection.
    if (Number.isNaN(createdAt) || createdAt >= droppedAt) madeAfter++;
  }
  return madeAfter > 0
    ? `${madeAfter} character(s) with rows in it got a vault only after it was written, or their vault is gone`
    : null;
}

export const removeWardrobeItemsSnapshotMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Remove the cleartext JSON snapshot the wardrobe-items table drop left on disk, unless it may be the only copy of a wardrobe',
  introducedInVersion: '4.20.0',
  // After the drop in the same start, so a snapshot it has just written is
  // judged at once.
  dependsOn: ['drop-wardrobe-items-table-v1'],
  // A false while `wardrobe_items` exists is "not yet": its drop, which
  // writes the snapshot, waits on start-up tasks. The runner keeps asking.
  skipMeansNotYet: true,
  resumable: true,

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    if (sqliteTableExists('wardrobe_items')) {
      logger.debug('wardrobe_items is still here; its snapshot is not written yet', {
        context: LOG_CONTEXT,
      });
      return false;
    }
    return true;
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    try {
      const snapshot = snapshotPath(WARDROBE_ITEMS_SNAPSHOT);
      if (!fs.existsSync(snapshot)) {
        return snapshotResult(MIGRATION_ID, startTime, {
          success: true,
          itemsAffected: 0,
          message: 'No wardrobe-items snapshot to remove',
        });
      }

      let mountDb: DatabaseType | null = null;
      let keepReason: string | null;
      try {
        mountDb = openMountIndexDbIfPresent();
        keepReason = reasonToKeepWardrobeSnapshot(snapshot, getSQLiteDatabase(), mountDb);
      } finally {
        try {
          mountDb?.close();
        } catch {
          // Best-effort close.
        }
      }

      if (keepReason) {
        logger.warn('Keeping the cleartext wardrobe snapshot: it may hold the only copy of a wardrobe', {
          context: LOG_CONTEXT,
          path: snapshot,
          reason: keepReason,
        });
        addMigrationWarning(
          `A wardrobe ledger from an earlier renovation remains, in plain text, at ${snapshot}. ` +
            'The House has left it untouched, since it may be the only surviving record of certain garments ' +
            `(${keepReason}). It is not kept under lock and key with the rest; pray move it somewhere safe, ` +
            'or dispose of it, as you see fit.',
        );
        return snapshotResult(MIGRATION_ID, startTime, {
          success: true,
          itemsAffected: 0,
          message: `Kept ${WARDROBE_ITEMS_SNAPSHOT}: ${keepReason}`,
        });
      }

      fs.unlinkSync(snapshot);
      removeSnapshotDirIfEmpty();
      logger.info('Removed the cleartext wardrobe-items snapshot', { context: LOG_CONTEXT });
      return snapshotResult(MIGRATION_ID, startTime, {
        success: true,
        itemsAffected: 1,
        message: `Removed ${WARDROBE_ITEMS_SNAPSHOT}`,
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to remove the cleartext wardrobe-items snapshot', { context: LOG_CONTEXT, error: errorMessage });
      return snapshotResult(MIGRATION_ID, startTime, {
        success: false,
        itemsAffected: 0,
        message: 'Failed to remove the wardrobe-items snapshot',
        error: errorMessage,
      });
    }
  },
};
