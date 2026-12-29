/**
 * Migration: Reset the Old Default `[Name]` Prefill (#455)
 *
 * 4.16 turns the multi-character `[Name]` prefill off by default
 * (`DEFAULT_MULTI_CHARACTER_PREFILL`): some gateway-hosted open models —
 * DeepSeek-V3.1 through NanoGPT — answer a trailing assistant `[Name]` turn
 * with raw chat-template tokens and scraped-web text. But the old default
 * (on for every model but Claude and thinking turns) was written into the
 * column whenever a profile was created, by the setup wizard and the profile
 * editor alike, and the editor re-seeded the box from the provider and model
 * on every change. A stored `1` is therefore almost always the old default,
 * not a choice, and a stored value outranks every default — so those
 * profiles kept the prefill, and the garbage, after the upgrade.
 *
 * A default and a deliberate tick cannot be told apart in the data, so this
 * pass sets every stored `1` to NULL ("never chosen"), which resolves to the
 * new default, off. Rows at 0 or NULL are untouched. Anyone who wants the
 * firmer anchor back ticks the box once; that choice is kept from then on,
 * since this migration runs only once.
 *
 * Migration ID: reset-default-multi-character-prefill-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
  getSQLiteTableColumns,
} from '../lib/database-utils';
import { resetDefaultPrefill } from '../lib/row-repairs/default-prefill';

const MIGRATION_ID = 'reset-default-multi-character-prefill-v1';

export const resetDefaultMultiCharacterPrefillMigration: Migration = {
  id: MIGRATION_ID,
  description:
    'Clear the multi-character [Name] prefill that older profiles stored from the retired on-by-default rule, so they follow the new default (off)',
  introducedInVersion: '4.16.0',
  carriedRows: { repair: resetDefaultPrefill },
  dependsOn: [
    'add-profile-multi-character-prefill-field-v1',
    'retire-prefill-on-thinking-profiles-v1',
    'retire-prefill-on-gateway-claude-profiles-v1',
  ],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    if (!sqliteTableExists('connection_profiles')) return false;
    return getSQLiteTableColumns('connection_profiles').some((col) => col.name === 'multiCharacterPrefill');
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    try {
      const db = getSQLiteDatabase();
      // One UPDATE, no loop: nothing to report progress on.
      const result = db
        .prepare('UPDATE "connection_profiles" SET "multiCharacterPrefill" = NULL WHERE "multiCharacterPrefill" = 1')
        .run();
      const cleared = result.changes;

      logger.info('Reset the old default [Name] prefill on connection profiles', {
        context: `migration.${MIGRATION_ID}`,
        cleared,
      });

      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: cleared,
        message: `Reset the [Name] prefill to the default (off) on ${cleared} profile(s)`,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error('Failed to reset the old default [Name] prefill', {
        context: `migration.${MIGRATION_ID}`,
        error: message,
      });
      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: 0,
        message: `Failed to reset the old default [Name] prefill: ${message}`,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
