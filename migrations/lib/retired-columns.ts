/**
 * Whether the column an add-column migration adds has since been retired.
 *
 * Several columns were put into `sqlite-initial-schema` at the same time as
 * their add-column migrations, so a database born with them never ran, or
 * recorded, those migrations. When a later migration dropped such a column,
 * the add-column migration's `shouldRun` ("the column is missing") turned
 * true at the next start and put it back: `characters.aliases`, `pronouns`,
 * `identity` and others exist, empty and unused, on databases where `DDL.md`
 * says they do not (#746).
 *
 * An add-column migration asks here first, and stands down once the
 * migration that drops its column is in the ledger. A create-table migration
 * does the same for its table (`tableRetiredBy`).
 *
 * `__tests__/integration/migrations/rerun-leaves-schema.integration.test.ts`
 * re-runs every migration on a finished database and fails when one changes
 * the schema, so a new add or create whose target is later dropped is caught
 * there (#762).
 *
 * @module migrations/lib/retired-columns
 */

import { getSQLiteDatabase } from './database-utils';
import { isMigrationRecordedIn } from './ledger-read';
import { logger } from './logger';

/**
 * True when `dropperId`, the migration that drops `column`, is recorded.
 *
 * @param addingMigrationId the add-column migration asking, for the log
 * @param column `table.column`, for the log
 */
export function columnRetiredBy(dropperId: string, addingMigrationId: string, column: string): boolean {
  const retired = isMigrationRecordedIn(getSQLiteDatabase(), dropperId);
  if (retired) {
    logger.debug('Column was retired by a later migration; not adding it back', {
      context: `migration.${addingMigrationId}`,
      column,
      droppedBy: dropperId,
    });
  }
  return retired;
}

/**
 * True when `dropperId`, the migration that drops `table`, is recorded: a
 * create-table migration asks here and leaves the table gone (#762).
 *
 * @param creatingMigrationId the create-table migration asking, for the log
 */
export function tableRetiredBy(dropperId: string, creatingMigrationId: string, table: string): boolean {
  const retired = isMigrationRecordedIn(getSQLiteDatabase(), dropperId);
  if (retired) {
    logger.debug('Table was retired by a later migration; not creating it again', {
      context: `migration.${creatingMigrationId}`,
      table,
      droppedBy: dropperId,
    });
  }
  return retired;
}
