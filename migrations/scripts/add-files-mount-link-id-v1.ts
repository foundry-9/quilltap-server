/**
 * Migration: Add Files Mount Link Id Column
 *
 * Adds `files.mountLinkId` — the document-store link (`doc_mount_file_links`)
 * a `files` row's write created, for a `mount-blob:` storageKey (#401).
 *
 * The key names content, and a store keeps one copy of identical bytes
 * however many paths hold them, so the key alone cannot say which path is the
 * row's. Deleting a row used to take every path of its bytes in its store:
 * an upload copied elsewhere in the store lost the copy with it, and of two
 * identical uploads the second row's delete took both. New rows record their
 * link; `deleteMountBlob` deletes exactly that one.
 *
 * Nullable, and left null on every existing row: which of several paths a
 * past write made was never recorded, and a guess written into the column
 * would be trusted as fact. A row without one is deleted by the legacy rule
 * in `deleteMountBlob` (the link the row's file name and age point to, and
 * nothing when that is ambiguous).
 *
 * Migration ID: add-files-mount-link-id-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import {
  isSQLiteBackend,
  sqliteTableExists,
  sqliteColumnExists,
  addColumnIfMissing,
} from '../lib/database-utils';

const MIGRATION_ID = 'add-files-mount-link-id-v1';

export const addFilesMountLinkIdMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Add mountLinkId column to files table',
  introducedInVersion: '4.16.0',
  dependsOn: ['sqlite-initial-schema-v1'],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) {
      return false;
    }

    if (!sqliteTableExists('files')) {
      return false;
    }

    return !sqliteColumnExists('files', 'mountLinkId');
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();

    try {
      const added = addColumnIfMissing('files', 'mountLinkId', 'TEXT');
      const durationMs = Date.now() - startTime;

      logger.info('Added mountLinkId column to files table', {
        context: 'migration.add-files-mount-link-id',
        added,
        durationMs,
      });

      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: added ? 1 : 0,
        message: 'Added mountLinkId column to files table',
        durationMs,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const durationMs = Date.now() - startTime;
      const errorMessage = error instanceof Error ? error.message : String(error);

      logger.error('Failed to add mountLinkId column', {
        context: 'migration.add-files-mount-link-id',
        error: errorMessage,
      });

      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: 0,
        message: 'Failed to add mountLinkId column',
        error: errorMessage,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
