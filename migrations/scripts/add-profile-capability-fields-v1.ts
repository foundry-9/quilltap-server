/**
 * Migration: Add capability and modelClassSource to connection profiles
 *
 * A profile's `modelClass` measures the model's size and was read as a
 * quality rank by fallback (#776). Two columns separate the two:
 *
 *   - `capability` TEXT: how capable the model is ('light', 'workhorse',
 *     'flagship'). NULL (not stated) for every existing profile: nothing
 *     stored says how capable a model is, so nothing is guessed. Fallback
 *     compares it when both profiles state one, and the class otherwise.
 *   - `modelClassSource` TEXT: where the class came from ('derived' from the
 *     model's limits, or 'chosen' by the operator). NULL is unknown.
 *
 * Then it settles the class of every profile that has one. Nothing recorded
 * whether a class was derived, so the limits stored beside it are the
 * evidence (`judgeUnsourcedModelClass`, `lib/llm/model-classes.ts`): a class
 * equal to what the table derives from the profile's own limits was derived,
 * and is re-derived under the current table, which is how a model with a
 * 262,144-token window classed Deep before 5.0 becomes Expansive. A class
 * that differs was picked by hand and is kept. With a limit missing the class
 * is kept and its source stays NULL.
 *
 * The output limit is `maxTokens`, else the `max_tokens` of the profile's
 * `parameters`, which is where the editor has always saved it.
 *
 * Migration ID: add-profile-capability-fields-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
  sqliteColumnExists,
  addColumnIfMissing,
} from '../lib/database-utils';
import { judgeUnsourcedModelClass } from '@/lib/llm/model-classes';

const MIGRATION_ID = 'add-profile-capability-fields-v1';
const LOG_CONTEXT = `migration.${MIGRATION_ID}`;

const COLUMNS: Array<{ name: string; ddl: string }> = [
  { name: 'capability', ddl: 'TEXT DEFAULT NULL' },
  { name: 'modelClassSource', ddl: 'TEXT DEFAULT NULL' },
];

interface ClassedRow {
  id: string;
  modelClass: string;
  maxContext: number | null;
  maxTokens: number | null;
  parameters: string | null;
}

/** The profile's output limit: the column, else `parameters.max_tokens`. */
function outputLimitOf(row: ClassedRow): number | null {
  if (typeof row.maxTokens === 'number' && row.maxTokens > 0) return row.maxTokens;
  if (!row.parameters) return null;
  try {
    const parsed: unknown = JSON.parse(row.parameters);
    const value = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>).max_tokens : null;
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

export const addProfileCapabilityFieldsMigration: Migration = {
  id: MIGRATION_ID,
  description:
    'Add capability and modelClassSource columns to connection_profiles, and re-derive the model class of profiles whose class was derived from their limits',
  introducedInVersion: '5.0.0',
  dependsOn: [
    'add-profile-tool-result-verbatim-turns-v1',
    // `run` reads `maxTokens`, and `modelClass` and `maxContext`, which the
    // migration this one depends on adds.
    'add-connection-profile-max-tokens-field-v1',
  ],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    if (!sqliteTableExists('connection_profiles')) return false;
    return COLUMNS.some((col) => !sqliteColumnExists('connection_profiles', col.name));
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    try {
      const db = getSQLiteDatabase();
      let columnsAdded = 0;
      let derived = 0;
      let reclassed = 0;
      let chosen = 0;
      let unknown = 0;

      // One transaction: the columns and the settling of every class land
      // together, so a start that fails between them is asked again.
      db.transaction(() => {
        for (const col of COLUMNS) {
          if (addColumnIfMissing('connection_profiles', col.name, col.ddl)) columnsAdded += 1;
        }

        const rows = db
          .prepare(
            `SELECT "id", "modelClass", "maxContext", "maxTokens", "parameters"
               FROM "connection_profiles"
              WHERE "modelClass" IS NOT NULL AND "modelClass" != '' AND "modelClassSource" IS NULL`
          )
          .all() as ClassedRow[];
        const write = db.prepare(
          'UPDATE "connection_profiles" SET "modelClass" = ?, "modelClassSource" = ? WHERE "id" = ?'
        );

        for (const row of rows) {
          const verdict = judgeUnsourcedModelClass({
            modelClass: row.modelClass,
            maxContext: row.maxContext,
            maxTokens: outputLimitOf(row),
          });
          if (verdict.modelClassSource === null) {
            unknown += 1;
            continue;
          }
          if (verdict.modelClassSource === 'derived') {
            derived += 1;
            if (verdict.modelClass !== row.modelClass) reclassed += 1;
          } else {
            chosen += 1;
          }
          write.run(verdict.modelClass, verdict.modelClassSource, row.id);
        }
      })();

      if (COLUMNS.some((col) => !sqliteColumnExists('connection_profiles', col.name))) {
        throw new Error('Columns were not added successfully');
      }

      logger.info('Added capability columns to connection_profiles and settled model classes', {
        context: LOG_CONTEXT,
        columnsAdded,
        derived,
        reclassed,
        chosen,
        unknown,
      });

      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: derived + chosen,
        message: `Added ${columnsAdded} column(s) to connection_profiles; ${derived} class(es) marked derived (${reclassed} re-derived), ${chosen} marked chosen, ${unknown} left unknown`,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to add capability columns to connection_profiles', {
        context: LOG_CONTEXT,
        error: errorMessage,
      });
      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: 0,
        message: 'Failed to add capability columns to connection_profiles',
        error: errorMessage,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
