/**
 * Migration: Drop the retired `files` table
 *
 * Refactor 4.17 file identity spec §6 item 11 (Phase 11), §8 decision 19 and
 * the owner's decisions of 2026-12-13. A stored file is its document-store
 * link, the link's meta and its subjects; a retired `files.id` in text reaches
 * its link through `doc_mount_link_aliases`; an archived character's bundle is
 * described by its `bundle.json` sidecar. Nothing reads the table any more.
 *
 * It is dropped only once every row is accounted for
 * (`accountFileRows`, `migrations/lib/file-row-facts-sql.ts`): a linked row
 * always (its facts move once, in `move-file-row-facts-onto-links-v1`, the
 * start-up filing or this migration's own last pass, and the row is marked;
 * a caption or project a user takes off later stays off and never holds the
 * drop); an `ARCHIVE` row once its bundle has a sidecar (or its bytes are
 * gone); a row of an archived character's vault no live link holds once it
 * is carried in that bundle's sidecar; a disk-keyed row with no link once its
 * bytes are gone or the start-up filing (`settleLegacyFileReferences`) has
 * finished, which leaves only loose files nothing references, for the Files
 * page's stray-file tool (a row whose bytes a 4.4 sweep archived waits, #721,
 * until it has a link or the start-up filing has recorded its archive pass,
 * `fileReferenceSweepArchive: "done"`); `BACKUP` rows, other rows whose bytes are in no
 * store they name, and rows with no key, always. A `mount-blob:` row is never
 * accounted for while the mount-index database is missing.
 * Until then `shouldRun` answers "not yet" (`skipMeansNotYet`) and the
 * start-up log names the count: an instance upgraded straight from before
 * 4.17 waits a boot or two for its loose files to be filed. An `ARCHIVE` row
 * whose bundle has no sidecar, and an archived vault's row not yet carried,
 * do not hold `shouldRun`: only this migration's own pass settles them (it
 * writes the sidecar, from the bundle's own bytes when no usable row
 * describes it, and carries the rows), so waiting on them would wait forever
 * (#674). They are `awaitingLastPass`, and `run` refuses to drop while any
 * is left after its pass.
 *
 * `run` first repeats `move-file-row-facts-onto-links-v1`'s pass (for rows
 * not yet marked, which the start-up filing gave a link since), and writes an alias for each row
 * whose recorded link is not live (a link in an archived character's vault,
 * pruned at the archive, which a rehydrate brings back at its preserved id),
 * then counts again and refuses to drop if anything is unaccounted for. The
 * rows themselves are not snapshotted: everything they held that anything
 * reads is now on the links, and a backup made before this release still
 * carries them (restore folds them).
 *
 * Migration ID: drop-files-table-v1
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
import { accountFileRows, moveFileRowFacts } from '../lib/file-row-facts-sql';
import { getFilesDir } from '../../lib/paths';

const MIGRATION_ID = 'drop-files-table-v1';
const LOG_CONTEXT = `migration.${MIGRATION_ID}`;

function withMountIndex<T>(work: (mountDb: DatabaseType | null) => T): T {
  const mountDb = openMountIndexDbIfPresent();
  try {
    return work(mountDb);
  } finally {
    if (mountDb) {
      try {
        mountDb.close();
      } catch {
        // Best-effort close.
      }
    }
  }
}

export const dropFilesTableMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Drop the retired files table once every row is accounted for on its link or its archive sidecar',
  introducedInVersion: '4.19.0',
  dependsOn: ['move-file-row-facts-onto-links-v1'],
  // A false here while the table exists is "not yet": loose pre-4.17 files
  // still to be filed by a start-up step. The runner keeps asking.
  skipMeansNotYet: true,
  resumable: true,

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    if (!sqliteTableExists('files')) return false;
    const accounting = withMountIndex((mountDb) => accountFileRows(getSQLiteDatabase(), mountDb, getFilesDir()));
    if (accounting.unaccounted > 0) {
      logger.info(`Not dropping the retired files table yet: ${accounting.unaccounted} of ${accounting.rows} row(s) are not accounted for`, {
        context: LOG_CONTEXT,
        ...accounting.reasons,
      });
      return false;
    }
    logger.debug('Every retired files row is accounted for, or settled by the drop\'s own pass', {
      context: LOG_CONTEXT,
      rows: accounting.rows,
      awaitingLastPass: accounting.awaitingLastPass,
      ...accounting.reasons,
    });
    return true;
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    try {
      const db = getSQLiteDatabase();
      if (!sqliteTableExists('files')) {
        return {
          id: MIGRATION_ID,
          success: true,
          itemsAffected: 0,
          message: 'The files table is already gone',
          durationMs: Date.now() - startTime,
          timestamp: new Date().toISOString(),
        };
      }
      const filesDir = getFilesDir();
      const { moved, accounting } = withMountIndex((mountDb) => ({
        moved: moveFileRowFacts(db, mountDb, {
          filesDir,
          aliasRecordedDeadLinks: true,
          onProgress: (done, total, unit) => reportProgress(done, total, unit),
        }),
        accounting: accountFileRows(db, mountDb, filesDir),
      }));
      const left = accounting.unaccounted + accounting.awaitingLastPass;
      if (left > 0) {
        throw new Error(`${left} files row(s) are not accounted for after moving their facts (${JSON.stringify(accounting.reasons)})`);
      }
      db.exec('DROP TABLE IF EXISTS "files"');
      const durationMs = Date.now() - startTime;
      logger.info('Dropped the retired files table', { context: LOG_CONTEXT, rows: accounting.rows, moved, durationMs });
      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: accounting.rows,
        message:
          `Dropped the files table (${accounting.rows} row(s), every one accounted for); ` +
          `last pass: ${moved.captionsWritten} caption(s), ${moved.subjectsWritten} project subject(s), ` +
          `${moved.foldersWritten} re-filed folder(s), ${moved.sidecarsWritten} archive sidecar(s), ` +
          `${moved.sidecarsFromBytes} archive sidecar(s) made from bundle bytes, ` +
          `${moved.archivedVaultRowsCarried} archived-vault row(s) carried, ` +
          `${moved.recordedAliasesWritten} alias(es) for links awaiting a rehydrate`,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to drop the files table', { context: LOG_CONTEXT, error: errorMessage });
      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: 0,
        message: 'Failed to drop the files table',
        error: errorMessage,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
