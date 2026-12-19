/**
 * Migration: Drop the `chat_settings` Table
 *
 * Until 4.17 the instance-wide preferences were a row per user in
 * `chat_settings`. `fold-chat-settings-into-instance-settings-v1` (4.17)
 * copied the single user's row into 25 `instance_settings` keys, and the table
 * stayed one release, frozen, beside them; nothing has read or written it
 * since. This pass drops it and its two indexes (`idx_chat_settings_createdAt`,
 * `idx_chat_settings_userId`; the `UNIQUE("userId")` autoindex goes with the
 * table). Refactor 4.17 spec 6, §5.3 and Phase 7.
 *
 * Safety: the table is never dropped with an unfolded row in it. Before the
 * drop, in the same transaction:
 *
 *  - the fold recorded in the ledger (it ran, at this start or an earlier
 *    one): nothing more to fold. It is not run again, so a preference key
 *    removed since (a replace restore of an archive that lacked it) is not
 *    brought back from the stale row;
 *  - the fold not recorded: run its writes now
 *    (`foldSingleUserChatSettingsRow`, shared with the fold). That writes
 *    nothing when the table has no single-user row or every key is already
 *    stored, which is when the fold's own `shouldRun` answers false; any other
 *    unrecorded state (the fold's `shouldRun` threw, or this pass is run on
 *    its own) is folded here rather than lost. Fold and drop commit together
 *    or not at all.
 *
 * Running the fold here, rather than answering "not yet" and waiting, is the
 * safer of the two: a wait has nothing to wait for (the fold's `shouldRun`
 * conditions do not change between starts), and the transaction makes it
 * impossible to drop without folding.
 *
 * Rows under any other `userId` (left by retired user ids) are dropped unread,
 * as the fold left them unread; their count is logged.
 *
 * One exception: a database coming straight from before 2.8, whose user is
 * still under its old id when the migrations run (it is moved to the fixed
 * id afterwards, and since 4.18 that move no longer carries `chat_settings`).
 * There the table has no single-user row, the fold found nothing, and the
 * drop used to discard the instance's own preferences as a retired row
 * (#741). When `users` has no single-user row, the row of the user about to
 * be adopted (`legacyUserAwaitingAdoption`) is folded before the drop.
 *
 * An instance that skipped 4.17 runs the fold and then this pass in the same
 * start: the fold is a dependency, as are the two other passes that read the
 * table (`migrate-extraction-knobs-to-instance-settings-v1`,
 * `rezone-legacy-memory-occurred-at-v1`), so each reads it before it goes.
 * Every other migration that names the table checks that it exists first.
 *
 * No `reportProgress`: no loop over records here; the fold's loop is over at
 * most 25 keys inside one synchronous transaction, where progress cannot reach
 * the loading screen (`.claude/commands/commit.md` step 3b).
 *
 * Idempotent: once the table is gone `shouldRun` answers false.
 *
 * Migration ID: drop-chat-settings-table-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import { isSQLiteBackend, getSQLiteDatabase, sqliteTableExists } from '../lib/database-utils';
import { isMigrationRecordedIn } from '../lib/ledger-read';
import {
  foldSingleUserChatSettingsRow,
  legacyUserAwaitingAdoption,
  type ChatSettingsFoldOutcome,
} from '../lib/fold-chat-settings-row';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';

const MIGRATION_ID = 'drop-chat-settings-table-v1';
const FOLD_MIGRATION_ID = 'fold-chat-settings-into-instance-settings-v1';
const LOG_CONTEXT = `migration.${MIGRATION_ID}`;
const TABLE = 'chat_settings';
const INDEXES = ['idx_chat_settings_createdAt', 'idx_chat_settings_userId'] as const;

export const dropChatSettingsTableMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Drop the chat_settings table, folded into instance_settings in 4.17',
  introducedInVersion: '4.18.0',
  dependsOn: [
    FOLD_MIGRATION_ID,
    'migrate-extraction-knobs-to-instance-settings-v1',
    'rezone-legacy-memory-occurred-at-v1',
  ],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    return sqliteTableExists(TABLE);
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();

    try {
      const db = getSQLiteDatabase();

      if (!sqliteTableExists(TABLE)) {
        logger.debug('The chat_settings table is already gone', { context: LOG_CONTEXT });
        return {
          id: MIGRATION_ID,
          success: true,
          itemsAffected: 0,
          message: 'The chat_settings table was already gone',
          durationMs: Date.now() - startTime,
          timestamp: new Date().toISOString(),
        };
      }

      const foldRecorded = isMigrationRecordedIn(db, FOLD_MIGRATION_ID);
      logger.debug('Dropping the chat_settings table', { context: LOG_CONTEXT, foldRecorded });

      const outcome = db.transaction((): { rows: number; otherOwnerRows: number; fold: ChatSettingsFoldOutcome | null } => {
        const { rows, singleUserRows } = db
          .prepare(
            `SELECT COUNT(*) AS rows, COALESCE(SUM(CASE WHEN "userId" = ? THEN 1 ELSE 0 END), 0) AS singleUserRows FROM "${TABLE}"`,
          )
          .get(SINGLE_USER_ID) as { rows: number; singleUserRows: number };

        let fold: ChatSettingsFoldOutcome | null = null;
        if (!foldRecorded && singleUserRows > 0) {
          fold = foldSingleUserChatSettingsRow(db, LOG_CONTEXT);
          if (fold.written > 0) {
            logger.warn('The settings fold had not run; folded the chat settings row before dropping the table', {
              context: LOG_CONTEXT,
              written: fold.written,
              kept: fold.kept,
            });
          } else {
            logger.debug('The settings fold was not recorded, but every preference key was already stored', {
              context: LOG_CONTEXT,
              kept: fold.kept,
            });
          }
        }

        // No single-user row: the instance's user may still be under its
        // pre-2.8 id, with its preferences under that id.
        let legacyOwnerRows = 0;
        if (singleUserRows === 0) {
          const legacyOwnerId = legacyUserAwaitingAdoption(db);
          if (legacyOwnerId) {
            legacyOwnerRows = (db
              .prepare(`SELECT COUNT(*) AS n FROM "${TABLE}" WHERE "userId" = ?`)
              .get(legacyOwnerId) as { n: number }).n;
            if (legacyOwnerRows > 0) {
              fold = foldSingleUserChatSettingsRow(db, LOG_CONTEXT, legacyOwnerId);
              logger.warn('The instance\'s user is still under a legacy id; folded its chat settings row before dropping the table', {
                context: LOG_CONTEXT,
                legacyOwnerId,
                written: fold.written,
                kept: fold.kept,
              });
            }
          }
        }

        for (const index of INDEXES) db.exec(`DROP INDEX IF EXISTS "${index}"`);
        db.exec(`DROP TABLE IF EXISTS "${TABLE}"`);
        return { rows, otherOwnerRows: rows - singleUserRows - legacyOwnerRows, fold };
      })();

      if (outcome.otherOwnerRows > 0) {
        logger.info('Dropped chat_settings rows saved under retired user ids, unread as the fold left them', {
          context: LOG_CONTEXT,
          otherOwnerRows: outcome.otherOwnerRows,
        });
      }

      const durationMs = Date.now() - startTime;
      logger.info('Dropped the chat_settings table', {
        context: LOG_CONTEXT,
        rows: outcome.rows,
        foldRecorded,
        foldedNow: outcome.fold?.written ?? 0,
        durationMs,
      });

      const foldedNote =
        outcome.fold && outcome.fold.written > 0
          ? `; first folded ${outcome.fold.written} preference key(s) the fold had not written`
          : '';
      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: outcome.rows,
        message: `Dropped the chat_settings table (${outcome.rows} row(s))${foldedNote}`,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const durationMs = Date.now() - startTime;
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to drop the chat_settings table', { context: LOG_CONTEXT, error: errorMessage });

      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: 0,
        message: 'Failed to drop the chat_settings table',
        error: errorMessage,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
