/**
 * Migration: Convert Character Scenario to Scenarios Array
 *
 * Adds a scenarios field (JSON array) to the characters table and migrates
 * existing single-string scenario data into the new array format.
 * Each existing scenario becomes { id, title: "Default", content, createdAt, updatedAt }.
 * The old scenario column is left in place but no longer used by the application.
 *
 * Migration ID: convert-scenario-to-scenarios-v1
 */

import { randomUUID } from 'crypto';
import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
  getSQLiteTableColumns,
} from '../lib/database-utils';
import { columnRetiredBy } from '../lib/retired-columns';

/**
 * Convert Character Scenario to Scenarios Array Migration
 */
/** A character with old `scenario` text and nothing yet in `scenarios`. */
const UNCOPIED_SCENARIO =
  `scenario IS NOT NULL AND scenario != '' AND (scenarios IS NULL OR scenarios = '' OR scenarios = '[]')`;

export const convertScenarioToScenariosMigration: Migration = {
  id: 'convert-scenario-to-scenarios-v1',
  description: 'Convert character scenario string to scenarios JSON array',
  // First shipped in 3.3.0 (the label used to say 2.13.0, a release that never existed).
  introducedInVersion: '3.3.0',
  dependsOn: ['sqlite-initial-schema-v1'],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) {
      return false;
    }

    if (!sqliteTableExists('characters')) {
      return false;
    }

    // `characters.scenarios` moved into each character's vault and was dropped
    // by cutover-characters-to-vault-v1. Once that is recorded the column is
    // gone on purpose, and "missing" no longer means "add it" (#746).
    if (columnRetiredBy('cutover-characters-to-vault-v1', 'convert-scenario-to-scenarios-v1', 'characters.scenarios')) {
      return false;
    }

    const columnNames = getSQLiteTableColumns('characters').map((col) => col.name);
    if (!columnNames.includes('scenarios')) {
      return true;
    }

    // The column is there. There is still work if an earlier run added it and
    // stopped before copying the old `scenario` text across (#738): the add
    // and the copy used to be separate, uncommitted-together steps, and
    // "the column exists" was the only test, so the copy was skipped for good
    // and `drop-character-scenario-column-v1` then dropped the only text.
    if (!columnNames.includes('scenario')) {
      return false;
    }
    return getSQLiteDatabase().prepare(`SELECT 1 FROM characters WHERE ${UNCOPIED_SCENARIO} LIMIT 1`).get() !== undefined;
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    let columnsAdded = 0;
    let rowsMigrated = 0;

    try {
      const db = getSQLiteDatabase();

      if (sqliteTableExists('characters')) {
        // The column and the copy land together or not at all.
        const convert = db.transaction(() => {
          const columnNames = getSQLiteTableColumns('characters').map((col) => col.name);

          if (!columnNames.includes('scenarios')) {
            db.exec(`ALTER TABLE "characters" ADD COLUMN "scenarios" TEXT DEFAULT '[]'`);
            columnsAdded++;
            logger.info('Added scenarios column to characters table', {
              context: 'migration.convert-scenario-to-scenarios',
            });
          }

          // Migrate existing scenario data if the old column exists
          if (columnNames.includes('scenario')) {
            const rows = db
              .prepare(`SELECT id, scenario, updatedAt FROM characters WHERE ${UNCOPIED_SCENARIO}`)
              .all() as Array<{ id: string; scenario: string; updatedAt: string }>;

            const updateStmt = db.prepare(`UPDATE characters SET scenarios = ? WHERE id = ?`);
            for (const row of rows) {
              const now = row.updatedAt || new Date().toISOString();
              const scenarios = JSON.stringify([
                {
                  id: randomUUID(),
                  title: 'Default',
                  content: row.scenario,
                  createdAt: now,
                  updatedAt: now,
                },
              ]);
              updateStmt.run(scenarios, row.id);
              rowsMigrated++;
            }

            if (rowsMigrated > 0) {
              logger.info('Migrated existing scenario data to scenarios array', {
                context: 'migration.convert-scenario-to-scenarios',
                rowsMigrated,
              });
            }
          }
        });
        convert();
      }

      const durationMs = Date.now() - startTime;

      logger.info('Character scenarios migration completed', {
        context: 'migration.convert-scenario-to-scenarios',
        columnsAdded,
        rowsMigrated,
        durationMs,
      });

      return {
        id: 'convert-scenario-to-scenarios-v1',
        success: true,
        itemsAffected: columnsAdded + rowsMigrated,
        message: `Added ${columnsAdded} column(s), migrated ${rowsMigrated} character(s)`,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const durationMs = Date.now() - startTime;
      const errorMessage = error instanceof Error ? error.message : String(error);

      logger.error('Failed to convert scenario to scenarios array', {
        context: 'migration.convert-scenario-to-scenarios',
        error: errorMessage,
      });

      return {
        id: 'convert-scenario-to-scenarios-v1',
        success: false,
        itemsAffected: columnsAdded + rowsMigrated,
        message: 'Failed to convert scenario to scenarios array',
        error: errorMessage,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
