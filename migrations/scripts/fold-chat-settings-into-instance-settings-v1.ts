/**
 * Migration: Fold the `chat_settings` Row into `instance_settings` Keys
 *
 * Until 4.17 the instance-wide preferences (theme, time zone, the Concierge,
 * the cheap LLM, the composer switches, story backgrounds and the rest) were
 * one row per user in `chat_settings`, beside the key/value `instance_settings`
 * table that held the other instance settings. They are now 25
 * `instance_settings` keys, read and written by `getInstanceSettings()` /
 * `updateInstanceSettings()` (refactor 4.17 spec 6, §5.1–§5.3). This pass
 * moves the stored values.
 *
 * Which row: only rows whose `userId` is the single user's
 * (`SINGLE_USER_ID`), newest `updatedAt` first; the first that passes the row
 * schema wins, and if none does the newest is repaired field by field to
 * defaults (`pickInstanceRow`). That is exactly what every reader read before
 * the fold, so nothing a user set changes. Rows for any other `userId` (left
 * by retired user ids) are never read. With no single-user row nothing is
 * written, and every reader gets the defaults it got before.
 *
 * Writes: the 25 keys (`legacyRowToKeys`) with `ON CONFLICT("key") DO
 * NOTHING`, inside one synchronous transaction. A key that already exists is
 * never overwritten, so a key written since (or by an earlier run) is kept and
 * a rerun changes nothing.
 *
 * No `reportProgress`: the only loop is over at most 25 keys inside one
 * synchronous `db.transaction`, where progress cannot reach the loading
 * screen anyway (`.claude/commands/commit.md` step 3b).
 *
 * The table itself is left as it was, frozen, for one release; nothing reads
 * or writes it after this pass. `drop-chat-settings-table-v1` (4.18) drops it.
 *
 * `shouldRun`: the table exists, holds a single-user row, and at least one
 * preference key is absent (the spec's test is the `display` key; any absent
 * key also catches an instance where something wrote a preference key before
 * the fold reached the row, as an instance whose user was moved to the fixed
 * id at its first boot of this release can).
 *
 * Migration ID: fold-chat-settings-into-instance-settings-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import { isSQLiteBackend, getSQLiteDatabase, sqliteTableExists } from '../lib/database-utils';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { classifySchemaColumns } from '@/lib/database/schema-translator';
import { PREFERENCE_KEYS } from '@/lib/instance-settings/keys';
import {
  LegacyChatSettingsRowSchema,
  decodeStoredLegacyRow,
  legacyRowToKeys,
  pickInstanceRow,
} from '@/lib/instance-settings/legacy-row';
import { encodePreferenceValue } from '@/lib/instance-settings/preference-rows';

const MIGRATION_ID = 'fold-chat-settings-into-instance-settings-v1';
const LOG_CONTEXT = `migration.${MIGRATION_ID}`;

/** How many of the preference keys are stored. */
function storedPreferenceKeyCount(): number {
  const placeholders = PREFERENCE_KEYS.map(() => '?').join(', ');
  const { n } = getSQLiteDatabase()
    .prepare(`SELECT COUNT(*) AS n FROM "instance_settings" WHERE "key" IN (${placeholders})`)
    .get(...PREFERENCE_KEYS) as { n: number };
  return n;
}

export const foldChatSettingsIntoInstanceSettingsMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Fold the chat_settings row into instance_settings preference keys',
  introducedInVersion: '4.17.0',
  // Every migration that adds, translates or drops a chat_settings column, so
  // the row is read in its final shape.
  dependsOn: [
    'sqlite-initial-schema-v1',
    'create-instance-settings-table-v1',
    'add-auto-detect-rng-field-v1',
    'add-uncensored-image-description-profile-field-v1',
    'add-agent-mode-fields-v1',
    'add-dangerous-content-fields-v1',
    'add-story-backgrounds-fields-v1',
    'add-auto-lock-settings-field-v1',
    'migrate-plugin-templates-to-native-v1',
    'add-auto-housekeeping-settings-field-v1',
    'add-composition-mode-default-field-v1',
    'add-memory-extraction-limits-field-v1',
    'add-composer-spellcheck-field-v1',
    'add-memory-extraction-concurrency-field-v1',
    'add-auto-scroll-on-response-complete-field-v1',
    'add-autonomous-rooms-fields-v1',
    'add-core-whisper-settings-field-v1',
    'add-text-replacements-enabled-field-v1',
    'add-thinking-display-fields-v1',
    'add-answer-confirmation-columns-v2',
    'add-custom-tools-field-v1',
    'add-composer-emoji-field-v1',
    'add-composer-unicode-field-v1',
    'add-smart-typography-settings-field-v1',
    'add-concierge-settings-v1',
    'add-impersonation-voice-rewrite-field-v1',
    'impersonation-voice-mode-v1',
    'move-memory-maintenance-settings-v1',
    'add-wardrobe-image-settings-field-v1',
    'add-custom-tool-triggers-field-v1',
    'add-custom-tool-intervention-field-v1',
    'add-composer-slash-commands-field-v1',
    'rekey-built-in-roleplay-templates-v1',
    'add-dynamic-backgrounds-settings-field-v1',
    'add-chat-settings-timezone-v1',
    'add-composer-doc-references-field-v1',
    'drop-chat-settings-sidebar-width-v1',
  ],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    if (!sqliteTableExists('chat_settings') || !sqliteTableExists('instance_settings')) return false;
    const row = getSQLiteDatabase()
      .prepare('SELECT 1 FROM "chat_settings" WHERE "userId" = ? LIMIT 1')
      .get(SINGLE_USER_ID);
    if (!row) return false;
    return storedPreferenceKeyCount() < PREFERENCE_KEYS.length;
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();

    try {
      const db = getSQLiteDatabase();
      const kinds = classifySchemaColumns('chat_settings', LegacyChatSettingsRowSchema);

      const outcome = db.transaction((): { written: number; kept: number; rows: number; folded: boolean } => {
        const stored = db
          .prepare('SELECT * FROM "chat_settings" WHERE "userId" = ? ORDER BY "updatedAt" DESC')
          .all(SINGLE_USER_ID) as Array<Record<string, unknown>>;
        const row = pickInstanceRow(stored.map((r) => decodeStoredLegacyRow(r, kinds)));
        if (!row) {
          logger.warn('No single-user chat settings row could be read; nothing to fold', {
            context: LOG_CONTEXT,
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
            logger.debug('Kept an existing preference key', { context: LOG_CONTEXT, key });
          }
        }
        logger.debug('Folded the chat settings row', {
          context: LOG_CONTEXT,
          chatSettingsId: row.id,
          rows: stored.length,
          written,
          kept,
        });
        return { written, kept, rows: stored.length, folded: true };
      })();

      const durationMs = Date.now() - startTime;
      logger.info('Folded the chat settings row into instance settings', {
        context: LOG_CONTEXT,
        ...outcome,
        durationMs,
      });

      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: outcome.written,
        message: outcome.folded
          ? `Wrote ${outcome.written} preference key(s) from the chat settings row; kept ${outcome.kept} already stored`
          : 'No readable single-user chat settings row; nothing written',
        durationMs,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const durationMs = Date.now() - startTime;
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to fold the chat settings row', { context: LOG_CONTEXT, error: errorMessage });

      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: 0,
        message: 'Failed to fold the chat settings row into instance settings',
        error: errorMessage,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
