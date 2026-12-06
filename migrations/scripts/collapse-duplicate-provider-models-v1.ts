/**
 * Migration: Collapse Duplicate Provider Model Rows
 *
 * `provider_models` is the cache of the models each provider offers, keyed by
 * provider + model type + model id + base URL. Nothing enforced the key: the
 * upsert read, then inserted, and its read dropped the base URL from the
 * filter when there was none — so an upsert without a base URL matched (and
 * wiped the URL from) a row fetched from a local server's address, and the
 * next fetch from that address inserted the model again. Local providers
 * (Ollama, LM Studio) showed models twice (#414).
 *
 * This migration runs in three steps:
 *   1. Normalize the key: an empty base URL becomes NULL (the repository has
 *      always meant "none" by either) and a NULL model type becomes 'chat'
 *      (the column default, and what the schema reads a NULL as).
 *   2. Group rows by (provider, modelType, modelId, COALESCE(baseUrl, '')).
 *      The most recently refreshed row survives; a context window or output
 *      limit it lacks is taken from the newest duplicate that has one. The
 *      rest are deleted. Nothing references a provider model by id — profiles
 *      name a model by its model id, and backups and imports upsert by key —
 *      so a deleted duplicate leaves nothing dangling.
 *   3. Create the unique index that keeps it from happening again, matching
 *      the one `sqlite-initial-schema` now creates for fresh instances.
 *
 * Steps 1 to 3 write in one transaction: the table is collapsed and indexed,
 * or left as it was.
 *
 * Migration ID: collapse-duplicate-provider-models-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import { reportProgress } from '../lib/progress';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
} from '../lib/database-utils';

const MIGRATION_ID = 'collapse-duplicate-provider-models-v1';
const INDEX_NAME = 'idx_provider_models_identity';
const LOG_CONTEXT = { context: 'migration.' + MIGRATION_ID };

interface ProviderModelRow {
  id: string;
  provider: string;
  modelType: string | null;
  modelId: string;
  baseUrl: string | null;
  contextWindow: number | null;
  maxOutputTokens: number | null;
}

/** The survivor of one key's rows, and what it inherits from the others. */
interface SurvivorPlan {
  id: string;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  /** True when the survivor takes a value from a discarded duplicate. */
  inherits: boolean;
}

function indexExists(): boolean {
  const db = getSQLiteDatabase();
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?")
    .get(INDEX_NAME);
  return !!row;
}

/**
 * Collapse Duplicate Provider Model Rows Migration
 */
export const collapseDuplicateProviderModelsMigration: Migration = {
  id: MIGRATION_ID,
  description:
    'Collapse duplicate provider model rows to one per (provider, modelType, modelId, baseUrl) and add the unique index',
  introducedInVersion: '4.16.0',
  dependsOn: ['sqlite-initial-schema-v1'],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) {
      return false;
    }

    if (!sqliteTableExists('provider_models')) {
      return false;
    }

    return !indexExists();
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();

    try {
      const db = getSQLiteDatabase();

      // Plan: newest row of each key first. The key is read as it will be
      // once step 1 has normalized it, so the plan and the index agree.
      const rows = db
        .prepare(
          `SELECT id, provider, modelType, modelId, baseUrl, contextWindow, maxOutputTokens
             FROM provider_models
            ORDER BY updatedAt DESC, createdAt DESC, id ASC`
        )
        .all() as ProviderModelRow[];

      const survivorByKey = new Map<string, SurvivorPlan>();
      const discarded: string[] = [];

      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        // NUL as the separator (escaped, never a raw byte in source): it
        // cannot appear in a provider, model id or URL, so no two distinct
        // keys can collide on one string.
        const key = [row.provider, row.modelType ?? 'chat', row.modelId, row.baseUrl || ''].join('\u0000');
        const survivor = survivorByKey.get(key);
        if (!survivor) {
          survivorByKey.set(key, {
            id: row.id,
            contextWindow: row.contextWindow,
            maxOutputTokens: row.maxOutputTokens,
            inherits: false,
          });
        } else {
          if (survivor.contextWindow === null && row.contextWindow !== null) {
            survivor.contextWindow = row.contextWindow;
            survivor.inherits = true;
          }
          if (survivor.maxOutputTokens === null && row.maxOutputTokens !== null) {
            survivor.maxOutputTokens = row.maxOutputTokens;
            survivor.inherits = true;
          }
          discarded.push(row.id);
          logger.debug('Provider model row is a duplicate of a newer one', {
            ...LOG_CONTEXT,
            provider: row.provider,
            modelId: row.modelId,
            baseUrl: row.baseUrl,
            discardedId: row.id,
            survivorId: survivor.id,
          });
        }

        reportProgress(i + 1, rows.length, 'models');
      }

      const inheriting = Array.from(survivorByKey.values()).filter((plan) => plan.inherits);

      const apply = db.transaction(() => {
        const blankUrls = db.prepare(`UPDATE provider_models SET baseUrl = NULL WHERE baseUrl = ''`).run().changes;
        const untyped = db.prepare(`UPDATE provider_models SET modelType = 'chat' WHERE modelType IS NULL`).run().changes;

        const deleteRow = db.prepare('DELETE FROM provider_models WHERE id = ?');
        for (const id of discarded) {
          deleteRow.run(id);
        }

        const inherit = db.prepare(
          'UPDATE provider_models SET contextWindow = ?, maxOutputTokens = ? WHERE id = ?'
        );
        for (const plan of inheriting) {
          inherit.run(plan.contextWindow, plan.maxOutputTokens, plan.id);
        }

        db.exec(
          `CREATE UNIQUE INDEX IF NOT EXISTS "${INDEX_NAME}" ` +
            `ON "provider_models" ("provider", "modelType", "modelId", COALESCE("baseUrl", ''))`
        );

        return { blankUrls, untyped };
      });
      const normalized = apply();

      if (!indexExists()) {
        throw new Error('Unique index was not created');
      }

      logger.info('Collapsed duplicate provider model rows', {
        ...LOG_CONTEXT,
        scanned: rows.length,
        surviving: survivorByKey.size,
        deleted: discarded.length,
        inherited: inheriting.length,
        blankBaseUrlsCleared: normalized.blankUrls,
        modelTypesFilled: normalized.untyped,
      });

      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: discarded.length,
        message: `Collapsed ${discarded.length} duplicate provider model row${
          discarded.length === 1 ? '' : 's'
        } into ${survivorByKey.size} model${survivorByKey.size === 1 ? '' : 's'}`,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to collapse duplicate provider model rows', {
        ...LOG_CONTEXT,
        error: errorMessage,
      });

      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: 0,
        message: 'Failed to collapse duplicate provider model rows',
        error: errorMessage,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
