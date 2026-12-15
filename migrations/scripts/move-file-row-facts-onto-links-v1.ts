/**
 * Migration: Move what each `files` row still knew onto its link
 *
 * Refactor 4.17 file identity spec §6 item 11 (Phase 11), owner's decision of
 * 2026-12-13. From this release nothing reads a `files` row: a stored file is
 * its document-store link, the link's meta and its subjects, and an archived
 * character's bundle is described by its `bundle.json` sidecar. Phase 7's
 * backfill (`copy-file-metadata-beside-links-v1`) already put each row's
 * descriptive metadata beside its link. Three facts were still read from
 * rows, and move here (`planFileRowFacts`, `lib/files/file-row-facts.ts`):
 *
 *   - a row's `description` becomes its link's caption, where the link has none;
 *   - a row's `projectId` becomes a subject of its link (what
 *     `findProjectFileStats` and the project chat upload's dedupe read);
 *   - for a link Quilltap re-filed under Uploads `recovered/`, `restored/` or
 *     `imported/`, the folder the row recorded becomes the meta's
 *     `refiledFromFolder` (what `filedFolderPaths` reads). Recorded, never
 *     acted on by moving bytes.
 *
 * Each row whose facts moved is marked (`files.factsMovedAt`), so no later
 * pass moves them again. Each `ARCHIVE` row's bundle gets its sidecar
 * (`files/<id>/bundle.json`, `lib/characters/archive-bundles.ts`), from the
 * row, and the rows of an archived character's vault that no live link holds
 * (the archive prune took their links) are carried into that bundle's
 * sidecar (`legacyFileRows`), for the rehydrate to match after the drop.
 * Rows are read leniently: a row the strict row schema refuses still moves.
 *
 * It runs before any reader would miss them. The table itself is dropped by
 * `drop-files-table-v1`, which repeats this pass (for rows the start-up filing
 * gives a link later) and drops only once every row is accounted for.
 *
 * Progress: `reportProgress` per archive row and per batch of 500 writes.
 * `resumable` and idempotent (captions and folders only where none is set,
 * subjects `INSERT OR IGNORE`, sidecars only where none is on disk), so a
 * pass cut off part-way redoes only what is left.
 *
 * Migration ID: move-file-row-facts-onto-links-v1
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import { reportProgress } from '../lib/progress';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
  openMountIndexDbIfPresent,
} from '../lib/database-utils';
import { moveFileRowFacts } from '../lib/file-row-facts-sql';
import { getFilesDir } from '../../lib/paths';

const MIGRATION_ID = 'move-file-row-facts-onto-links-v1';
const LOG_CONTEXT = `migration.${MIGRATION_ID}`;

export const moveFileRowFactsOntoLinksMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Move each files row\'s caption, project and re-filed folder onto its link, and give each archive bundle its sidecar',
  introducedInVersion: '4.19.0',
  dependsOn: [
    'sqlite-initial-schema-v1',
    'add-files-mount-link-id-v1',
    'retarget-file-references-to-links-v1',
    'copy-file-metadata-beside-links-v1',
  ],
  resumable: true,

  /** True while the `files` table holds a row. One lookup. */
  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    if (!sqliteTableExists('files')) return false;
    return !!getSQLiteDatabase().prepare('SELECT 1 FROM "files" LIMIT 1').get();
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    let mountDb: DatabaseType | null = null;
    try {
      const db = getSQLiteDatabase();
      mountDb = openMountIndexDbIfPresent();
      const result = moveFileRowFacts(db, mountDb, {
        filesDir: getFilesDir(),
        onProgress: (done, total, unit) => reportProgress(done, total, unit),
      });
      const durationMs = Date.now() - startTime;
      const message =
        `Moved the facts of ${result.facts.linked} linked file row(s) onto their links: ` +
        `${result.captionsWritten} caption(s), ${result.subjectsWritten} project subject(s), ` +
        `${result.foldersWritten} re-filed folder(s); ${result.sidecarsWritten} archive sidecar(s) written` +
        (result.archivesWithoutBytes > 0 ? `; ${result.archivesWithoutBytes} archive bundle(s) with no bytes` : '') +
        (result.facts.refiledWithoutMeta > 0 ? `; ${result.facts.refiledWithoutMeta} re-filed row(s) whose link has no meta to hold its folder` : '') +
        (result.archivedVaultRowsCarried > 0 ? `; ${result.archivedVaultRowsCarried} row(s) of archived characters' vaults carried into their bundle's sidecar` : '');
      logger.info('Moved file row facts onto links', { context: LOG_CONTEXT, ...result, durationMs });
      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: result.captionsWritten + result.subjectsWritten + result.foldersWritten + result.sidecarsWritten,
        message,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to move file row facts onto links', { context: LOG_CONTEXT, error: errorMessage });
      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: 0,
        message: 'Failed to move file row facts onto links',
        error: errorMessage,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    } finally {
      if (mountDb) {
        try {
          mountDb.close();
        } catch {
          // Closing a connection that failed mid-run is best-effort.
        }
      }
    }
  },
};
