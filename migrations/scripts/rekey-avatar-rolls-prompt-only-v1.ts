/**
 * Migration: Re-key Avatar Rolls on the Prompt Alone
 *
 * The avatar configuration cache used to key a portrait on the prompt *and*
 * the image profile, model and built provider params, so a chat using another
 * image profile repainted a character who already had a portrait in that very
 * outfit. A configuration is now the prompt and nothing else
 * (`lib/image-gen/avatar-cache.ts`, key format v2).
 *
 * This gives every existing roll — a `files` row carrying a `generationKey` —
 * the v2 key derived from its stored `generationPrompt`, so the portraits
 * already painted stay reusable under the new format. Nothing is deleted and
 * no chat changes what it shows: rolls painted from one prompt by different
 * models now share a key, and the lookup hands out the newest.
 *
 * A roll with no stored prompt cannot be re-keyed and keeps the key it has; it
 * stays in the character's rolls and is simply never a cache hit.
 *
 * Idempotent: a row already under its v2 key is left alone, and `shouldRun`
 * is false once none is left.
 *
 * Migration ID: rekey-avatar-rolls-prompt-only-v1
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import { reportProgress } from '../lib/progress';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
  sqliteColumnExists,
} from '../lib/database-utils';
import { deriveAvatarCacheKey } from '../../lib/image-gen/avatar-cache';

const MIGRATION_ID = 'rekey-avatar-rolls-prompt-only-v1';
const LOG_CONTEXT = `migration.${MIGRATION_ID}`;

/** Keyed rolls whose key is not the v2 key of their prompt: row id → new key. */
function planRekeys(db: DatabaseType, report = false): Map<string, string> {
  const rows = db
    .prepare(
      `SELECT id, generationKey, generationPrompt FROM files
        WHERE generationKey IS NOT NULL AND generationKey != ''
          AND generationPrompt IS NOT NULL AND generationPrompt != ''`
    )
    .all() as Array<{ id: string; generationKey: string; generationPrompt: string }>;
  const plan = new Map<string, string>();
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (report) reportProgress(i + 1, rows.length, 'portraits examined');
    const key = deriveAvatarCacheKey(row.generationPrompt);
    if (row.generationKey !== key) plan.set(row.id, key);
  }
  return plan;
}

export const rekeyAvatarRollsPromptOnlyMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Re-key cached avatars on their prompt alone, so a different image profile reuses them',
  introducedInVersion: '4.16.0',
  dependsOn: ['add-file-generation-key-column-v1', 'collapse-duplicate-avatar-rolls-v1'],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    if (!sqliteTableExists('files')) return false;
    if (!sqliteColumnExists('files', 'generationKey')) return false;
    return planRekeys(getSQLiteDatabase()).size > 0;
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    const db = getSQLiteDatabase();

    try {
      const plan = planRekeys(db, true);
      logger.info('Re-keying avatar rolls on the prompt alone', { context: LOG_CONTEXT, rolls: plan.size });

      const setKey = db.prepare('UPDATE files SET generationKey = ? WHERE id = ?');
      const apply = db.transaction(() => {
        let step = 0;
        for (const [id, key] of plan) {
          step += 1;
          setKey.run(key, id);
          reportProgress(step, plan.size, 'portraits');
        }
      });
      apply();

      const durationMs = Date.now() - startTime;
      logger.info('Re-keyed avatar rolls', { context: LOG_CONTEXT, rolls: plan.size, durationMs });
      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: plan.size,
        message: `Re-keyed ${plan.size} cached avatar(s) on the prompt alone`,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const durationMs = Date.now() - startTime;
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to re-key avatar rolls', { context: LOG_CONTEXT, error: errorMessage });
      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: 0,
        message: 'Failed to re-key cached avatars',
        error: errorMessage,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
