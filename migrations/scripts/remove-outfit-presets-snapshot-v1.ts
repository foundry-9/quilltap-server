/**
 * Migration: Remove the cleartext snapshot the outfit-presets table drop left
 *
 * `drop-outfit-presets-table-v1` (4.5) wrote the table's rows to
 * `<instance>/backup/pre-drop-outfit-presets.json` before dropping it: rows
 * from the encrypted database as plain JSON, which nothing reads and nothing
 * removed (#752). The presets had already been folded into composite wardrobe
 * items, so the file is redundant, and the drop no longer writes it. This
 * removes one an earlier release wrote, and the `backup/` directory when
 * that leaves it empty.
 *
 * A file that cannot be removed fails the migration, which is resumable, so
 * the next start tries again.
 *
 * Migration ID: remove-outfit-presets-snapshot-v1
 */

import fs from 'fs';
import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import { isSQLiteBackend } from '../lib/database-utils';
import {
  OUTFIT_PRESETS_SNAPSHOT,
  removeSnapshotDirIfEmpty,
  snapshotPath,
  snapshotResult,
} from '../lib/pre-drop-snapshots';

const MIGRATION_ID = 'remove-outfit-presets-snapshot-v1';
const LOG_CONTEXT = `migration.${MIGRATION_ID}`;

export const removeOutfitPresetsSnapshotMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Remove the cleartext JSON snapshot the outfit-presets table drop left on disk',
  introducedInVersion: '4.20.0',
  // A file that cannot be removed is tried again at the next start.
  resumable: true,

  async shouldRun(): Promise<boolean> {
    return isSQLiteBackend() && fs.existsSync(snapshotPath(OUTFIT_PRESETS_SNAPSHOT));
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    try {
      const snapshot = snapshotPath(OUTFIT_PRESETS_SNAPSHOT);
      const existed = fs.existsSync(snapshot);
      if (existed) fs.unlinkSync(snapshot);
      removeSnapshotDirIfEmpty();
      logger.info('Removed the cleartext outfit-presets snapshot', { context: LOG_CONTEXT, existed });
      return snapshotResult(MIGRATION_ID, startTime, {
        success: true,
        itemsAffected: existed ? 1 : 0,
        message: existed ? `Removed ${OUTFIT_PRESETS_SNAPSHOT}` : 'No outfit-presets snapshot to remove',
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to remove the cleartext outfit-presets snapshot', { context: LOG_CONTEXT, error: errorMessage });
      return snapshotResult(MIGRATION_ID, startTime, {
        success: false,
        itemsAffected: 0,
        message: 'Failed to remove the outfit-presets snapshot',
        error: errorMessage,
      });
    }
  },
};
