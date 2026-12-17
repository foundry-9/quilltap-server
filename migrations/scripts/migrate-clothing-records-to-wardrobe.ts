/**
 * Migration: Migrate Clothing Records to Wardrobe Items
 *
 * Converts existing clothingRecords JSON data on the characters table
 * into rows in the new wardrobe_items table.
 *
 * Migration ID: migrate-clothing-records-to-wardrobe-v1
 */

import crypto from 'node:crypto';
import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
  getSQLiteTableColumns,
} from '../lib/database-utils';

/**
 * Migrate Clothing Records to Wardrobe Items Migration
 */
/** Title for a clothing record that has a description but no name. */
const UNTITLED_OUTFIT = 'Untitled outfit';

export const migrateClothingRecordsToWardrobeMigration: Migration = {
  id: 'migrate-clothing-records-to-wardrobe-v1',
  description: 'Migrate existing clothing records to wardrobe_items table',
  introducedInVersion: '4.3.0',
  dependsOn: ['create-wardrobe-items-table-v1'],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) {
      return false;
    }

    if (!sqliteTableExists('wardrobe_items')) {
      return false;
    }

    if (!sqliteTableExists('characters')) {
      return false;
    }

    const columns = getSQLiteTableColumns('characters');
    const columnNames = columns.map((col) => col.name);

    if (!columnNames.includes('clothingRecords')) {
      return false;
    }

    const db = getSQLiteDatabase();

    // Check if there are characters with non-empty clothingRecords
    const hasRecords = db
      .prepare(
        `SELECT COUNT(*) as count FROM characters WHERE clothingRecords IS NOT NULL AND clothingRecords != '[]'`
      )
      .get() as { count: number };

    if (hasRecords.count === 0) {
      return false;
    }

    // Check if we've already migrated (wardrobe_items has rows with migratedFromClothingRecordId)
    const alreadyMigrated = db
      .prepare(
        `SELECT COUNT(*) as count FROM wardrobe_items WHERE migratedFromClothingRecordId IS NOT NULL`
      )
      .get() as { count: number };

    return alreadyMigrated.count === 0;
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    let itemsMigrated = 0;
    let recordsSkipped = 0;

    try {
      const db = getSQLiteDatabase();

      const characters = db
        .prepare(
          `SELECT id, clothingRecords FROM characters WHERE clothingRecords IS NOT NULL AND clothingRecords != '[]'`
        )
        .all() as Array<{ id: string; clothingRecords: string }>;

      const insertStmt = db.prepare(`
        INSERT INTO wardrobe_items (
          id, characterId, title, description, types, appropriateness,
          isDefault, migratedFromClothingRecordId, createdAt, updatedAt
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      const now = new Date().toISOString();

      const insertAll = db.transaction(() => {
        for (const character of characters) {
          let records: unknown;

          try {
            records = JSON.parse(character.clothingRecords);
          } catch {
            logger.warn('Failed to parse clothingRecords JSON for character', {
              context: 'migration.migrate-clothing-records-to-wardrobe',
              characterId: character.id,
            });
            continue;
          }

          if (!Array.isArray(records) || records.length === 0) {
            continue;
          }

          // The first record that can be migrated becomes the default.
          let isFirst = true;
          for (const record of records as unknown[]) {
            // One null element or nameless record used to abort the single
            // transaction, and with it start-up, at every boot (#735).
            if (!record || typeof record !== 'object' || Array.isArray(record)) {
              recordsSkipped++;
              logger.warn('Skipping a clothing record that is not an object', {
                context: 'migration.migrate-clothing-records-to-wardrobe',
                characterId: character.id,
              });
              continue;
            }
            const fields = record as Record<string, unknown>;
            const text = (value: unknown): string | null =>
              typeof value === 'string' && value.trim() !== '' ? value : null;
            const name = text(fields.name);
            const description = text(fields.description);
            const usageContext = text(fields.usageContext);
            if (!name && !description && !usageContext) {
              recordsSkipped++;
              logger.warn('Skipping a clothing record with no name, description or usage context', {
                context: 'migration.migrate-clothing-records-to-wardrobe',
                characterId: character.id,
              });
              continue;
            }

            const newId = crypto.randomUUID();
            const types = '["top","bottom","footwear","accessories"]';

            insertStmt.run(
              newId,
              character.id,
              // A record with a description but no name keeps its description
              // under a stand-in title rather than being dropped.
              name ?? UNTITLED_OUTFIT,
              description,
              types,
              usageContext,
              isFirst ? 1 : 0,
              text(fields.id),
              text(fields.createdAt) ?? now,
              now
            );
            isFirst = false;

            itemsMigrated++;
          }
        }
      });

      insertAll();

      const durationMs = Date.now() - startTime;

      logger.info('Clothing records to wardrobe migration completed', {
        context: 'migration.migrate-clothing-records-to-wardrobe',
        itemsMigrated,
        recordsSkipped,
        charactersProcessed: characters.length,
        durationMs,
      });

      return {
        id: 'migrate-clothing-records-to-wardrobe-v1',
        success: true,
        itemsAffected: itemsMigrated,
        message: `Migrated ${itemsMigrated} clothing record(s) to wardrobe_items table` +
          (recordsSkipped > 0 ? `; skipped ${recordsSkipped} unusable record(s)` : ''),
        durationMs,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const durationMs = Date.now() - startTime;
      const errorMessage = error instanceof Error ? error.message : String(error);

      logger.error('Failed to migrate clothing records to wardrobe', {
        context: 'migration.migrate-clothing-records-to-wardrobe',
        error: errorMessage,
      });

      return {
        id: 'migrate-clothing-records-to-wardrobe-v1',
        success: false,
        itemsAffected: itemsMigrated,
        message: 'Failed to migrate clothing records to wardrobe',
        error: errorMessage,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
