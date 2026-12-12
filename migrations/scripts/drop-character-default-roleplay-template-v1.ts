/**
 * Migration: Drop `characters.defaultRoleplayTemplateId`
 *
 * A character's default roleplay template was stored and never read: chat
 * creation picks the template from the request, then the project, then the
 * instance setting, and the character's own choice has had no UI since 2.7.0.
 * The schema, the API and the import remap stopped carrying it in 4.17; this
 * pass drops the column so no later reader mistakes it for live behaviour
 * (refactor-4-17-data-model-leftovers §5.3).
 *
 * It runs after `rekey-built-in-roleplay-templates-v1`, the last migration
 * that writes the column. No index, trigger or view names it, so a plain
 * `ALTER TABLE … DROP COLUMN` is enough. Old `.qtap` bundles and backups that
 * still carry the field are unaffected: the character row schema strips it on
 * the way in.
 *
 * Idempotent: once the column is gone, `shouldRun` answers false.
 *
 * Migration ID: drop-character-default-roleplay-template-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
  sqliteColumnExists,
} from '../lib/database-utils';

const MIGRATION_ID = 'drop-character-default-roleplay-template-v1';
const LOG_CONTEXT = `migration.${MIGRATION_ID}`;
const TABLE = 'characters';
const COLUMN = 'defaultRoleplayTemplateId';

export const dropCharacterDefaultRoleplayTemplateMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Drop characters.defaultRoleplayTemplateId, which nothing reads',
  introducedInVersion: '4.17.0',
  dependsOn: ['rekey-built-in-roleplay-templates-v1'],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    if (!sqliteTableExists(TABLE)) return false;
    return sqliteColumnExists(TABLE, COLUMN);
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();

    try {
      logger.debug('Dropping the unread defaultRoleplayTemplateId column from characters', {
        context: LOG_CONTEXT,
      });

      getSQLiteDatabase().exec(`ALTER TABLE "${TABLE}" DROP COLUMN "${COLUMN}"`);

      const durationMs = Date.now() - startTime;
      logger.info('Dropped the unread defaultRoleplayTemplateId column from characters', {
        context: LOG_CONTEXT,
        durationMs,
      });

      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: 1,
        message: `Dropped ${TABLE}.${COLUMN}`,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const durationMs = Date.now() - startTime;
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to drop the defaultRoleplayTemplateId column from characters', {
        context: LOG_CONTEXT,
        error: errorMessage,
      });

      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: 0,
        message: `Failed to drop ${TABLE}.${COLUMN}`,
        error: errorMessage,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
