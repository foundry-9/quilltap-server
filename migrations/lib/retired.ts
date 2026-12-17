/**
 * A retired migration: one that stays in the registry, under its id, and no
 * longer does anything.
 *
 * A migration's id cannot simply be deleted. Databases that ran it have a
 * ledger row for it, and other migrations name it in `dependsOn`. A retired
 * migration keeps the id and its place in the dependency order. Its
 * `shouldRun` answers true and its `run` does nothing and succeeds, so a
 * database that never recorded it writes one ledger row and is never asked
 * again.
 *
 * Retire a migration only when running it could no longer do anything on any
 * upgrade path; say why in `reason`, which is written to the ledger row.
 *
 * @module migrations/lib/retired
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from './logger';
import { isSQLiteBackend } from './database-utils';

export interface RetiredMigrationSpec {
  id: string;
  /** What the migration did while it ran. */
  description: string;
  introducedInVersion: string;
  dependsOn?: string[];
  /** Why it no longer runs: one sentence, plain, for the ledger and the log. */
  reason: string;
}

export function retiredMigration(spec: RetiredMigrationSpec): Migration {
  return {
    id: spec.id,
    description: `Retired: ${spec.description}`,
    introducedInVersion: spec.introducedInVersion,
    dependsOn: spec.dependsOn,

    async shouldRun(): Promise<boolean> {
      return isSQLiteBackend();
    },

    async run(): Promise<MigrationResult> {
      const startTime = Date.now();
      logger.info('Recording a retired migration; it does nothing', {
        context: `migration.${spec.id}`,
        reason: spec.reason,
      });
      return {
        id: spec.id,
        success: true,
        itemsAffected: 0,
        message: `Retired without running: ${spec.reason}`,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    },
  };
}
