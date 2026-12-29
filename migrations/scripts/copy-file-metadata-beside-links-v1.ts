/**
 * Migration: Copy each `files` row's metadata beside its link
 *
 * Refactor 4.17 file identity spec §5.5 and §6 item 7 (Phase 7). From this
 * release every writer records a stored file's descriptive metadata beside
 * its document-store link as it writes it, in the mount-index database:
 * `doc_mount_link_meta` (category, source, dimensions, the generation record,
 * the avatar cache key, the moderation verdict, the tags) and
 * `doc_mount_link_subjects` (the ids the file is "for", which `files.linkedTo`
 * holds). The `files` rows are still written too; readers move to the new
 * tables in Phase 8, and the table is retired in Phase 11.
 *
 * This pass gives the rows written before then the same record:
 *
 *   1. Every `files` row, oldest first, is matched to its link: its recorded
 *      `mountLinkId` while that link exists, else the link its alias names
 *      (`doc_mount_link_aliases`, written by
 *      `retarget-file-references-to-links-v1`) while that link exists. A row
 *      with neither is left (its bytes are gone, or it is a disk-keyed row the
 *      boot step `settleLegacyFileReferences` has not filed yet; that step
 *      writes the meta of each row it files). `ARCHIVE` and `BACKUP` rows are
 *      skipped: a character's archive bundle and a backup archive are never a
 *      file in a store.
 *   2. Each matched row's meta and its `linkedTo` subjects are written to its
 *      link: planned by `planLinkMetaForFileRows`
 *      (`lib/files/link-meta-backfill.ts`, which restore shares), written by
 *      `writeLinkMetaRows` below. A recorded
 *      row is written before an aliased one, and every write is
 *      `INSERT OR IGNORE`: when several rows share a link, the first row's
 *      meta stands and the link's subjects are all their `linkedTo` together;
 *      meta a writer has already put beside a link is never replaced.
 *
 * `files.description` is not copied to the link's caption here: that changes
 * what the store browser shows, which Phase 8 owns. Nothing is deleted or
 * changed in the main database.
 *
 * Progress: `reportProgress` per row while matching, and per batch of 500
 * rows written (each batch is its own synchronous transaction).
 *
 * `resumable`, and idempotent: the writes are `INSERT OR IGNORE`, so a pass
 * cut off part-way redoes only what is missing, and a second run changes
 * nothing. `shouldRun` asks only whether there is a row that could have meta.
 *
 * Migration ID: copy-file-metadata-beside-links-v1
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
import { readAliases, readLinkIndex } from '../../lib/files/legacy-row-aliases';
import {
  DOC_MOUNT_LINK_META_INSERT_OR_IGNORE_SQL,
  DOC_MOUNT_LINK_SUBJECT_INSERT_SQL,
  ensureDocMountLinkMetaTables,
  linkMetaRowParams,
} from '../../lib/database/backends/sqlite/doc-mount-link-meta-ddl';
import {
  planLinkMetaForFileRows,
  type LinkMetaPlan,
  type LinkMetaProgress,
} from '../../lib/files/link-meta-backfill';
import { readFileRowsForLinkMeta } from '../lib/legacy-file-rows';

const MIGRATION_ID = 'copy-file-metadata-beside-links-v1';
const LOG_CONTEXT = `migration.${MIGRATION_ID}`;

/** Rows written per transaction by {@link writeLinkMetaRows}. */
const WRITE_BATCH = 500;

/**
 * Write a plan's rows with `INSERT OR IGNORE` (a row already there is kept;
 * a row whose link has gone is not written), in transactions of
 * {@link WRITE_BATCH} rows, reporting progress after each. Creates the
 * tables when absent. Here and not in `lib/`, because this pass has a
 * connection of its own and `unitOfWork` has none but the server's; code with
 * the repositories uses `docMountLinkMeta.addRows`.
 * Returns how many rows of each were new.
 */
function writeLinkMetaRows(
  mountDb: DatabaseType,
  plan: Pick<LinkMetaPlan, 'meta' | 'subjects'>,
  options: { onProgress?: LinkMetaProgress } = {},
): { meta: number; subjects: number } {
  ensureDocMountLinkMetaTables(mountDb);
  const insertMeta = mountDb.prepare(DOC_MOUNT_LINK_META_INSERT_OR_IGNORE_SQL);
  const insertSubject = mountDb.prepare(DOC_MOUNT_LINK_SUBJECT_INSERT_SQL);
  const total = plan.meta.length + plan.subjects.length;
  const written = { meta: 0, subjects: 0 };
  let done = 0;
  for (let i = 0; i < plan.meta.length; i += WRITE_BATCH) {
    const batch = plan.meta.slice(i, i + WRITE_BATCH);
    written.meta += mountDb.transaction(() =>
      batch.reduce((sum, row) => sum + insertMeta.run(...linkMetaRowParams(row)).changes, 0),
    )();
    done += batch.length;
    options.onProgress?.(done, total);
  }
  for (let i = 0; i < plan.subjects.length; i += WRITE_BATCH) {
    const batch = plan.subjects.slice(i, i + WRITE_BATCH);
    written.subjects += mountDb.transaction(() =>
      batch.reduce((sum, row) => sum + insertSubject.run(row.linkId, row.subjectId, row.createdAt, row.linkId).changes, 0),
    )();
    done += batch.length;
    options.onProgress?.(done, total);
  }
  logger.debug('Wrote link meta rows', { context: LOG_CONTEXT, offered: { meta: plan.meta.length, subjects: plan.subjects.length }, written });
  return written;
}

export const copyFileMetadataBesideLinksMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Copy each files row\'s metadata (category, source, generation record, tags, linkedTo) beside its document-store link',
  introducedInVersion: '4.18.0',
  dependsOn: [
    'sqlite-initial-schema-v1',
    'add-files-mount-link-id-v1',
    'add-file-generation-key-column-v1',
    'add-file-generation-moderation-column-v1',
    // Re-keys `generationKey` on avatar rolls; copy the settled keys.
    'rekey-avatar-rolls-prompt-only-v1',
    // Writes the aliases this pass reads.
    'retarget-file-references-to-links-v1',
  ],
  // Nothing at start-up needs it finished: until Phase 8 every reader still
  // reads the `files` rows. A failed pass writes no ledger row and is retried
  // at the next boot, redoing only what is missing.
  resumable: true,

  /**
   * True while there is a `files` row that could carry meta (any row that is
   * not an `ARCHIVE` or `BACKUP` row). One lookup. Answering true for an
   * instance whose rows all have meta already costs one idempotent pass.
   */
  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    if (!sqliteTableExists('files')) return false;
    return !!getSQLiteDatabase()
      .prepare(`SELECT 1 FROM "files" WHERE "category" NOT IN ('ARCHIVE', 'BACKUP') LIMIT 1`)
      .get();
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    let mountDb: DatabaseType | null = null;
    try {
      const db = getSQLiteDatabase();
      // Absent on an instance that has never had a document store: then no
      // row has a link, and there is nothing to copy.
      mountDb = openMountIndexDbIfPresent();
      if (!mountDb) {
        const durationMs = Date.now() - startTime;
        logger.info('No mount-index database; no link to copy metadata to', { context: LOG_CONTEXT, durationMs });
        return {
          id: MIGRATION_ID,
          success: true,
          itemsAffected: 0,
          message: 'No document-store index; nothing to copy',
          durationMs,
          timestamp: new Date().toISOString(),
        };
      }

      const liveLinks = readLinkIndex(mountDb).linkIds;
      const aliases = readAliases(mountDb);
      const rows = readFileRowsForLinkMeta(db);
      const plan = planLinkMetaForFileRows(
        rows,
        (row) => {
          if (row.mountLinkId && liveLinks.has(row.mountLinkId)) return { linkId: row.mountLinkId, recorded: true };
          const aliased = aliases.get(row.id);
          return aliased && liveLinks.has(aliased) ? { linkId: aliased, recorded: false } : null;
        },
        { onProgress: (done, total) => reportProgress(done, total, 'files examined') },
      );
      const written = writeLinkMetaRows(mountDb, plan, {
        onProgress: (done, total) => reportProgress(done, total, 'records written'),
      });

      const durationMs = Date.now() - startTime;
      const { result } = plan;
      const message =
        `Copied the metadata of ${result.planned} file row(s) beside their links ` +
        `(${result.viaRecorded} recorded, ${result.viaAlias} through an alias): ` +
        `${written.meta} new meta row(s), ${written.subjects} new subject row(s); ` +
        `skipped ${result.skippedCategory} archive or backup row(s) and ${result.noLink} row(s) no link holds` +
        (result.valuesCoerced > 0 ? `; repaired ${result.valuesCoerced} legacy value(s)` : '') +
        (result.malformed > 0 ? `; ${result.malformed} malformed row(s) left out` : '') +
        (result.valuesDropped > 0 ? `; ${result.valuesDropped} tag or link value(s) that are not ids left out` : '');
      logger.info('File metadata copied beside links', { context: LOG_CONTEXT, ...result, written, durationMs });
      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: written.meta + written.subjects,
        message,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to copy file metadata beside links', { context: LOG_CONTEXT, error: errorMessage });
      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: 0,
        message: 'Failed to copy file metadata beside links',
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
