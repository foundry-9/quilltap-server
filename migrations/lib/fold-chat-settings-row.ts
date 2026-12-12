/**
 * Fold the single user's `chat_settings` row into the 25 preference keys of
 * `instance_settings` (refactor 4.17 spec 6, §5.3).
 *
 * Shared by the two migrations that may do it:
 * `fold-chat-settings-into-instance-settings-v1` (4.17), which is the fold,
 * and `drop-chat-settings-table-v1` (4.18), which runs it first, in its own
 * transaction, when it finds the fold not yet recorded, so the table is never
 * dropped with an unfolded row in it.
 *
 * Which row: only rows whose `userId` is the single user's
 * (`SINGLE_USER_ID`), newest `updatedAt` first; the first that passes the row
 * schema wins, and if none does the newest is repaired field by field to
 * defaults (`pickInstanceRow`). Rows for any other `userId` are never read.
 * Writes: the keys of `legacyRowToKeys` with `ON CONFLICT("key") DO NOTHING`,
 * so a key already stored is kept and a rerun writes nothing.
 *
 * One synchronous `db.transaction` (a savepoint when the caller already holds
 * one). The only loop is over at most 25 keys inside it, where progress could
 * not reach the loading screen anyway, so there is no `reportProgress`.
 *
 * @module migrations/lib/fold-chat-settings-row
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import { logger } from './logger';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { classifySchemaColumns } from '@/lib/database/schema-translator';
import {
  LegacyChatSettingsRowSchema,
  decodeStoredLegacyRow,
  legacyRowToKeys,
  pickInstanceRow,
} from '@/lib/instance-settings/legacy-row';
import { encodePreferenceValue } from '@/lib/instance-settings/preference-rows';

/** What one fold did. */
export interface ChatSettingsFoldOutcome {
  /** Keys written. */
  written: number;
  /** Keys already stored, and kept. */
  kept: number;
  /** The single user's rows found. */
  rows: number;
  /** Whether a row was read and turned into keys. */
  folded: boolean;
}

/**
 * Fold the single user's row into preference keys on `db`, logging under
 * `logContext`. Throws on a database error (the transaction is rolled back).
 */
export function foldSingleUserChatSettingsRow(db: DatabaseType, logContext: string): ChatSettingsFoldOutcome {
  const kinds = classifySchemaColumns('chat_settings', LegacyChatSettingsRowSchema);

  return db.transaction((): ChatSettingsFoldOutcome => {
    const stored = db
      .prepare('SELECT * FROM "chat_settings" WHERE "userId" = ? ORDER BY "updatedAt" DESC')
      .all(SINGLE_USER_ID) as Array<Record<string, unknown>>;
    const row = pickInstanceRow(stored.map((r) => decodeStoredLegacyRow(r, kinds)));
    if (!row) {
      logger.warn('No single-user chat settings row could be read; nothing to fold', {
        context: logContext,
        rows: stored.length,
      });
      return { written: 0, kept: 0, rows: stored.length, folded: false };
    }

    const insert = db.prepare(
      'INSERT INTO "instance_settings" ("key", "value") VALUES (?, ?) ON CONFLICT("key") DO NOTHING',
    );
    let written = 0;
    let kept = 0;
    for (const [key, value] of Object.entries(legacyRowToKeys(row))) {
      const changes = insert.run(key, encodePreferenceValue(value)).changes;
      if (changes > 0) {
        written++;
      } else {
        kept++;
        logger.debug('Kept an existing preference key', { context: logContext, key });
      }
    }
    logger.debug('Folded the chat settings row', {
      context: logContext,
      chatSettingsId: row.id,
      rows: stored.length,
      written,
      kept,
    });
    return { written, kept, rows: stored.length, folded: true };
  })();
}
