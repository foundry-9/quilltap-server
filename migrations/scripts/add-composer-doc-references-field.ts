/**
 * Migration: Add composerDocReferences Field to Chat Settings
 *
 * This migration adds a composerDocReferences INTEGER field to the chat_settings
 * table. When enabled (the default), typing `#` followed by part of a file name
 * in the Salon composer or the Document Mode rich editor opens the document
 * menu, and a pick inserts a reference chip. Only the typed trigger is gated by
 * this flag — a reference already in the text still shows as a chip, and still
 * reaches the model when the message is sent.
 *
 * Migration ID: add-composer-doc-references-field-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import {
  isSQLiteBackend,
  sqliteTableExists,
  sqliteColumnExists,
  addColumnIfMissing,
} from '../lib/database-utils';

export const addComposerDocReferencesFieldMigration: Migration = {
  id: 'add-composer-doc-references-field-v1',
  description:
    'Add composerDocReferences field to chat_settings table for the composer document-reference typeahead toggle',
  introducedInVersion: '4.15.0',
  dependsOn: ['sqlite-initial-schema-v1'],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) {
      return false;
    }

    if (!sqliteTableExists('chat_settings')) {
      return false;
    }

    return !sqliteColumnExists('chat_settings', 'composerDocReferences');
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    let columnsAdded = 0;

    try {
      if (addColumnIfMissing('chat_settings', 'composerDocReferences', 'INTEGER DEFAULT 1')) {
        columnsAdded++;
        logger.info('Added composerDocReferences column to chat_settings table', {
          context: 'migration.add-composer-doc-references-field',
        });
      }

      const durationMs = Date.now() - startTime;

      return {
        id: 'add-composer-doc-references-field-v1',
        success: true,
        itemsAffected: columnsAdded,
        message: `Added composerDocReferences column to chat_settings table`,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const durationMs = Date.now() - startTime;
      const errorMessage = error instanceof Error ? error.message : String(error);

      logger.error('Failed to add composerDocReferences column', {
        context: 'migration.add-composer-doc-references-field',
        error: errorMessage,
      });

      return {
        id: 'add-composer-doc-references-field-v1',
        success: false,
        itemsAffected: columnsAdded,
        message: 'Failed to add composerDocReferences column',
        error: errorMessage,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
