/**
 * Migration: Drop wardrobe_items Table
 *
 * Snapshots the contents of wardrobe_items to a JSON backup file in the data
 * directory, then drops its index and the table itself. Wardrobe items now live
 * exclusively in the document store (the character vault's `Wardrobe/*.md`
 * folder, Quilltap General for shared archetypes, and project stores); the
 * `wardrobe_items` DB mirror and its sync-back machinery have been removed.
 *
 * Two-startup safety sequence
 * ---------------------------
 * Migrations run BEFORE startup tasks. The two one-time tasks that populate the
 * vaults from the (about-to-be-dropped) DB rows — `refresh-vault-wardrobe`
 * (DB → vault projection) and `move-shared-wardrobe-to-general` (relocates
 * shared archetypes into Quilltap General) — are startup tasks, each recording
 * a flag in `instance_settings` when it completes.
 *
 * Therefore, on the FIRST startup after upgrade this migration's `shouldRun`
 * returns false (the flags aren't set yet); the startup tasks then run and set
 * the flags. On the NEXT startup the flags are present and the migration drops
 * the table. Gating on BOTH flags is the safety interlock: it guarantees every
 * character-owned item has been projected into its vault AND every shared
 * archetype has been moved into Quilltap General before the rows disappear.
 * An empty table needs no interlock and is dropped on the first startup (a
 * fresh database creates it in `create-wardrobe-items-table-v1`).
 *
 * The folder flag alone does not say that: `refresh-vault-wardrobe` skips a
 * character that has no vault at that boot (archived before it got one, or
 * its vault could not be made) and still sets the flag when nothing errored.
 * So the drop also waits while any row belongs to a character without a
 * vault: those rows have been projected nowhere, and the table is their only
 * home (#742).
 *
 * Nor is "has a vault" enough. A character skipped that way can be given a
 * vault later, and the first pass of the projection is not repeated. The
 * drop therefore waits until each owning character's rows are proven to be
 * in its vault: the projection recorded the character, or the vault holds
 * one of the rows (`migrations/lib/wardrobe-projection-evidence.ts`). The
 * projection's catch-up pass, a startup task like the first, supplies that
 * proof at the start after the vault appears (#761).
 *
 * The JSON snapshot is a safety net only; nothing reads it. It is written
 * only when there are rows to keep, so an instance with nothing to snapshot
 * is not left with an empty file (#752).
 *
 * Migration ID: drop-wardrobe-items-table-v1
 */

import fs from 'fs';
import path from 'path';
import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
  sqliteColumnExists,
  querySQLite,
  openMountIndexDbIfPresent,
} from '../lib/database-utils';
import { groupRowIdsByCharacter, wardrobeOwnersUnproven } from '../lib/wardrobe-projection-evidence';
import { getBaseDataDir } from '../../lib/paths';

const WARDROBE_FOLDER_FLAG = 'wardrobe_folder_migrated_v1';
const SHARED_MOVED_FLAG = 'shared_wardrobe_moved_to_general_v1';

/**
 * Read a boolean-ish flag from instance_settings, defensively returning false
 * if the table doesn't exist yet (querySQLite would otherwise throw).
 */
function isInstanceFlagSet(key: string): boolean {
  if (!sqliteTableExists('instance_settings')) {
    return false;
  }
  const rows = querySQLite<{ value: string }>(
    `SELECT value FROM instance_settings WHERE key = ?`,
    [key],
  );
  return rows[0]?.value === 'true';
}

/**
 * Why the table must stay, or null: a row belongs to a living character that
 * has no vault, or whose vault is not proven to hold its rows.
 */
function reasonRowsAreOnlyHere(): string | null {
  if (!sqliteTableExists('characters') || !sqliteColumnExists('characters', 'characterDocumentMountPointId')) {
    return null;
  }
  const owned = querySQLite<{ id: string; characterId: string }>(
    `SELECT id, characterId FROM wardrobe_items WHERE characterId IS NOT NULL`,
  );
  if (owned.length === 0) return null;

  let mountDb: ReturnType<typeof openMountIndexDbIfPresent> = null;
  try {
    mountDb = openMountIndexDbIfPresent();
    const { vaultless, unprojected } = wardrobeOwnersUnproven(
      getSQLiteDatabase(),
      mountDb,
      groupRowIdsByCharacter(owned),
    );
    if (vaultless.length > 0) return `${vaultless.length} character(s) with rows have no vault`;
    if (unprojected.length > 0) {
      return `${unprojected.length} character(s) with rows have a vault that does not hold them yet`;
    }
    return null;
  } catch (error) {
    // Unable to judge is not proof: the table stays, and the next start asks again.
    return `the vaults could not be checked (${error instanceof Error ? error.message : String(error)})`;
  } finally {
    try {
      mountDb?.close();
    } catch {
      // Best-effort close.
    }
  }
}

export const dropWardrobeItemsTableMigration: Migration = {
  id: 'drop-wardrobe-items-table-v1',
  description:
    'Drop wardrobe_items table (after backing up its rows to a JSON snapshot)',
  introducedInVersion: '4.7.0',
  dependsOn: ['migrate-outfit-presets-to-composites-v1'],
  // Waits on two startup tasks that run after migrations: a false here is
  // "not yet", so the runner must keep asking rather than baseline it.
  skipMeansNotYet: true,

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) {
      return false;
    }
    if (!sqliteTableExists('wardrobe_items')) {
      return false;
    }
    // An empty table has nothing for the startup tasks to project, so it
    // drops now rather than a boot later. This is a fresh database's case:
    // `create-wardrobe-items-table-v1` makes the table on its first boot.
    // Both startup tasks treat a missing table as nothing to do.
    if (querySQLite<{ one: number }>(`SELECT 1 AS one FROM wardrobe_items LIMIT 1`).length === 0) {
      logger.debug('wardrobe_items is empty; dropping it without waiting for the startup tasks', {
        context: 'migration.drop-wardrobe-items-table',
      });
      return true;
    }
    // Safety interlock — only drop once BOTH one-time population passes (startup
    // tasks, which run after migrations) have completed. See the header comment.
    if (!isInstanceFlagSet(WARDROBE_FOLDER_FLAG) || !isInstanceFlagSet(SHARED_MOVED_FLAG)) {
      return false;
    }
    // The folder flag is set even when the projection skipped a character
    // for having no vault, and a vault made since proves nothing by itself.
    // Rows not proven to be in a vault are only here, so the table stays.
    const reason = reasonRowsAreOnlyHere();
    if (reason) {
      logger.warn('wardrobe_items still holds rows that are in no vault; not dropping it', {
        context: 'migration.drop-wardrobe-items-table',
        reason,
      });
      return false;
    }
    return true;
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    let droppedTables = 0;
    let backupRowCount = 0;

    try {
      const db = getSQLiteDatabase();

      logger.info('Starting wardrobe_items table drop', {
        context: 'migration.drop-wardrobe-items-table',
      });

      if (!sqliteTableExists('wardrobe_items')) {
        logger.info('wardrobe_items table already absent; nothing to do', {
          context: 'migration.drop-wardrobe-items-table',
        });
        const durationMs = Date.now() - startTime;
        return {
          id: 'drop-wardrobe-items-table-v1',
          success: true,
          itemsAffected: 0,
          message: 'wardrobe_items table already absent',
          durationMs,
          timestamp: new Date().toISOString(),
        };
      }

      // Snapshot rows before dropping, when there are any. `SELECT *` captures
      // every column, including any added by later migrations (e.g.
      // componentItemIds).
      const rows = db.prepare(`SELECT * FROM wardrobe_items`).all() as Array<
        Record<string, unknown>
      >;
      backupRowCount = rows.length;

      let backupPath: string | null = null;
      if (backupRowCount > 0) {
        const backupDir = path.join(getBaseDataDir(), 'backup');
        if (!fs.existsSync(backupDir)) {
          fs.mkdirSync(backupDir, { recursive: true });
        }
        backupPath = path.join(backupDir, 'pre-drop-wardrobe-items.json');

        const payload = {
          droppedAt: new Date().toISOString(),
          rowCount: backupRowCount,
          rows,
        };
        fs.writeFileSync(backupPath, JSON.stringify(payload, null, 2), 'utf8');

        logger.info('Wrote wardrobe_items snapshot before dropping table', {
          context: 'migration.drop-wardrobe-items-table',
          backupPath,
          rowCount: backupRowCount,
        });
      } else {
        logger.debug('wardrobe_items is empty; no snapshot written', {
          context: 'migration.drop-wardrobe-items-table',
        });
      }

      // Drop the index first (idempotent), then the table.
      db.exec(`DROP INDEX IF EXISTS "idx_wardrobe_items_character"`);
      db.exec(`DROP TABLE IF EXISTS "wardrobe_items"`);
      droppedTables = 1;

      logger.info('Dropped wardrobe_items table and its index', {
        context: 'migration.drop-wardrobe-items-table',
      });

      const durationMs = Date.now() - startTime;

      logger.info('Drop wardrobe_items migration completed', {
        context: 'migration.drop-wardrobe-items-table',
        droppedTables,
        backupRowCount,
        durationMs,
      });

      return {
        id: 'drop-wardrobe-items-table-v1',
        success: true,
        itemsAffected: backupRowCount,
        message: backupPath
          ? `Dropped wardrobe_items table (snapshot of ${backupRowCount} row(s) at ${backupPath})`
          : 'Dropped the empty wardrobe_items table',
        durationMs,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const durationMs = Date.now() - startTime;
      const errorMessage = error instanceof Error ? error.message : String(error);

      logger.error('Failed to drop wardrobe_items table', {
        context: 'migration.drop-wardrobe-items-table',
        error: errorMessage,
      });

      return {
        id: 'drop-wardrobe-items-table-v1',
        success: false,
        itemsAffected: backupRowCount,
        message: 'Failed to drop wardrobe_items table',
        error: errorMessage,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
