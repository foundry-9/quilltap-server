/**
 * Migration: Add Courier Pending Delivery Field
 *
 * Adds `chat_messages.pendingExternalDelivery` (TEXT, JSON, NULL): what the
 * bundle of a parked Courier turn carried and has yet to be marked delivered —
 * `{ informRowIds: string[], mailAlertsOwed: { vaultId, paths } | null }`.
 * Spent when the pasted reply is saved; it goes with the row on a cancel.
 *
 * No backfill: a turn already parked keeps NULL and resolves as it did before.
 *
 * Migration ID: add-courier-pending-delivery-field-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import {
  isSQLiteBackend,
  sqliteTableExists,
  sqliteColumnExists,
  addColumnIfMissing,
} from '../lib/database-utils';

const MIGRATION_ID = 'add-courier-pending-delivery-field-v1';
const LOG_CONTEXT = `migration.${MIGRATION_ID}`;

export const addCourierPendingDeliveryFieldMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Add pendingExternalDelivery column to chat_messages (what a parked Courier turn owes on delivery)',
  introducedInVersion: '5.0.1',
  dependsOn: ['sqlite-initial-schema-v1', 'add-courier-delta-fields-v1'],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    if (!sqliteTableExists('chat_messages')) return false;
    return !sqliteColumnExists('chat_messages', 'pendingExternalDelivery');
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    try {
      const added = addColumnIfMissing('chat_messages', 'pendingExternalDelivery', 'TEXT DEFAULT NULL');
      if (added) {
        logger.info('Added chat_messages.pendingExternalDelivery column', { context: LOG_CONTEXT });
      }
      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: added ? 1 : 0,
        message: added ? 'Added pendingExternalDelivery column to chat_messages' : 'pendingExternalDelivery column already present',
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to add pendingExternalDelivery column', { context: LOG_CONTEXT, error: errorMessage });
      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: 0,
        message: 'Failed to add pendingExternalDelivery column',
        error: errorMessage,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
