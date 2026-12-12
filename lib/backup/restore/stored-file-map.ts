/**
 * Restore's `storedFiles` map: re-addressing the stored-file references a
 * backup brought back (refactor 4.17 file identity spec §5.9, Phase 5).
 *
 * A backup made before refactor 4.17 Phase 4 holds `files.id`s where stored
 * references now hold link ids (attachments, avatars, backdrops, item
 * pictures), and carries no aliases. Restoring it after the migration
 * `retarget-file-references-to-links-v1` has run on this instance brings those
 * ids back with nothing to re-address them: the migration is in the ledger
 * and the boot step has recorded itself done. From Phase 5 a stored reference
 * that is a `files.id` names nothing, so restore re-addresses them itself,
 * from the backup's own rows:
 *
 *   1. Each restored `files` row's link, by the migration's rule
 *      (`planLegacyRowAliases`: its recorded `mountLinkId`, else the key's
 *      store's links to its content, one to one by name and time). A row an
 *      alias **the backup carries** already names keeps that alias's link
 *      (as restored: remapped in a new-account restore). This is the
 *      in-backup map, `files.id → link id`; the instance's own alias table is
 *      never read to build it, so restoring a backup of this same instance
 *      in new-account mode re-addresses the copy to the copy's links, never
 *      the original's.
 *   2. Aliases (`INSERT OR IGNORE`). For each newly planned row, one keyed
 *      by the id the backup's text quotes (the row's archived id), so an old
 *      prose URL or a quoted uuid in a restored chat still opens through the
 *      alias doors, as it would have after the migration. And for every
 *      mapped row whose id here differs from its archived id (a new-account
 *      restore), one keyed by the row's id here: the row-in-hand reads
 *      (`linkIdsForFileRows`, the item picture list, `findFileRowForId`) key
 *      by the row's own id. `files.mountLinkId` is never written from an
 *      inferred match.
 *   3. Every main-database holder rewritten through the map
 *      (`rewriteMainDbReferences`); a content id in `attachments` becomes the
 *      content's oldest link, as the migration does.
 *   4. The store-held references (project backgrounds, item pictures) through
 *      the boot step's doors (`rewriteStoreHeldReferences`).
 *   5. Link meta and subjects (refactor 4.17 Phase 7) for each mapped row, on
 *      the link the map found, by the backfill migration's rule
 *      (`planLinkMetaForFileRows`, `lib/files/link-meta-backfill.ts`), each
 *      `INSERT OR IGNORE`: meta the backup carried (restored at 22d-ter), or
 *      a replayed row's bridge wrote, is kept. A backup made before 4.18
 *      carries none, so this is where its rows' meta comes from.
 *
 * A reference the map does not cover (bytes already gone, a stranger) is left
 * as it is. A backup made after Phase 4 holds link ids already, and nothing
 * in it changes. Parent only; never throws (failures become warnings).
 *
 * @module backup/restore/stored-file-map
 */

import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { getRepositories } from '@/lib/repositories/factory';
import { requireMainDb } from '@/lib/database/repositories/main-db';
import { getRawMountIndexDatabase, isMountIndexDegraded } from '@/lib/database/backends/sqlite/mount-index-client';
import {
  contentOfBlob,
  planLegacyRowAliases,
  readLinkIndex,
  readMountBlobFileRows,
} from '@/lib/files/legacy-row-aliases';
import { buildReferenceRetargeter, rewriteMainDbReferences } from '@/lib/files/retarget-references';
import { planLinkMetaForFileRows, readFileRowsForLinkMeta } from '@/lib/files/link-meta-backfill';
import type { DocMountLinkAlias } from '@/lib/schemas/mount-index.types';
import type { NewDocMountLinkAlias } from '@/lib/database/repositories/doc-mount-link-aliases.repository';

const LOG_CONTEXT = 'backup.restore.stored-file-map';

/** One restored `files` row: its id here, and the id the backup gave it. */
export interface RestoredFileRowId {
  /** The row's id in this instance (a fresh id in a new-account restore). */
  id: string;
  /** The row's id in the backup: what the backup's text quotes. */
  archivedId: string;
}

/** What {@link settleRestoredFileReferences} did. */
export interface RestoredFileReferenceResult {
  /** Restored rows mapped to a link (`storedFiles`' size). */
  mapped: number;
  /** Of those, rows a carried alias already named. */
  viaCarriedAlias: number;
  /** Rows with no link to map to (bytes gone, or held by no link). */
  unmapped: number;
  /** Aliases written for the newly mapped rows. */
  aliasesWritten: number;
  /** Main-database rows whose references were rewritten. */
  rowsRewritten: number;
  /** Link meta rows written for mapped rows (new ones; meta already there is kept). */
  linkMetaWritten: number;
  projectsUpdated: number;
  itemsUpdated: number;
  warnings: string[];
}

/**
 * Re-address the stored-file references a restore brought back (see the
 * module note). `rows` are the `files` rows the restore wrote.
 */
export async function settleRestoredFileReferences(
  rows: readonly RestoredFileRowId[],
  /** The aliases the backup carried, as restored (a new-account restore has remapped their links). */
  carriedAliases: ReadonlyArray<Pick<DocMountLinkAlias, 'legacyFileId' | 'linkId' | 'matchedBy'>> = [],
): Promise<RestoredFileReferenceResult> {
  const result: RestoredFileReferenceResult = {
    mapped: 0, viaCarriedAlias: 0, unmapped: 0, aliasesWritten: 0, rowsRewritten: 0, linkMetaWritten: 0, projectsUpdated: 0, itemsUpdated: 0, warnings: [],
  };
  if (isMountIndexDegraded()) {
    // With no restored rows there is nothing a backup's `files.id` could name.
    if (rows.length > 0) {
      result.warnings.push('Restored file references were not re-addressed: the document-store index is unavailable');
    }
    logger.warn('Restored file references not re-addressed: the mount index is degraded', { context: LOG_CONTEXT, rows: rows.length });
    return result;
  }
  const mountDb = getRawMountIndexDatabase();
  const db = requireMainDb('Re-addressing restored file references');
  const archivedIdOf = new Map(rows.map(row => [row.id, row.archivedId]));

  // 1. The in-backup map: the backup's own aliases first (keyed by the
  //    archived id), then the migration's rule for the rest.
  const index = readLinkIndex(mountDb);
  const carried = new Map(carriedAliases.map(alias => [alias.legacyFileId, alias]));
  const storedFiles = new Map<string, string>();
  const aliasesToWrite: NewDocMountLinkAlias[] = [];
  for (const row of rows) {
    const alias = carried.get(row.archivedId);
    if (alias && index.linkIds.has(alias.linkId)) {
      storedFiles.set(row.id, alias.linkId);
      result.viaCarriedAlias++;
      // The archived id's alias is restored with the backup's table; the
      // row's new id needs its own for the row-in-hand reads.
      if (row.id !== row.archivedId) {
        aliasesToWrite.push({ legacyFileId: row.id, linkId: alias.linkId, matchedBy: alias.matchedBy });
      }
    }
  }
  const fileRows = readMountBlobFileRows(db, new Set(rows.map(row => row.id)));
  const plan = planLegacyRowAliases(fileRows, storedFiles, index, contentOfBlob(mountDb), {
    // Links any alias already names are out of the inferred pool, whoever's.
    claimed: Array.from(carried.values(), alias => alias.linkId),
  });
  for (const alias of plan.aliases) storedFiles.set(alias.legacyFileId, alias.linkId);
  result.mapped = storedFiles.size;
  result.unmapped = rows.length - storedFiles.size;

  // 2. Aliases for the newly mapped rows, under the id the backup's text
  //    quotes and, when it differs, the row's id here.
  for (const alias of plan.aliases) {
    const archivedId = archivedIdOf.get(alias.legacyFileId) ?? alias.legacyFileId;
    aliasesToWrite.push({ legacyFileId: archivedId, linkId: alias.linkId, matchedBy: alias.matchedBy });
    if (archivedId !== alias.legacyFileId) {
      aliasesToWrite.push({ legacyFileId: alias.legacyFileId, linkId: alias.linkId, matchedBy: alias.matchedBy });
    }
  }
  try {
    result.aliasesWritten = await getRepositories().docMountLinkAliases.addAliases(aliasesToWrite);
  } catch (error) {
    result.warnings.push(`Failed to record aliases for restored files: ${getErrorMessage(error)}`);
    logger.warn('Failed to record aliases for restored files', { context: LOG_CONTEXT, error: getErrorMessage(error) });
  }

  // 3 and 4. Every holder, through the map.
  const retargeter = buildReferenceRetargeter({
    isLink: (id) => index.linkIds.has(id),
    aliases: storedFiles,
    oldestLinkByContentId: index.oldestByContent,
  });
  try {
    result.rowsRewritten = rewriteMainDbReferences(db, retargeter).reduce((sum, h) => sum + h.rewritten, 0);
  } catch (error) {
    result.warnings.push(`Failed to re-address restored file references: ${getErrorMessage(error)}`);
    logger.warn('Failed to re-address restored file references', { context: LOG_CONTEXT, error: getErrorMessage(error) });
  }
  if (storedFiles.size > 0) {
    // Loaded on use: the item families' write doors, which a backup with no
    // legacy rows never needs.
    const { rewriteStoreHeldReferences } = await import('@/lib/startup/settle-legacy-file-references');
    const storeHeld = await rewriteStoreHeldReferences(retargeter);
    result.projectsUpdated = storeHeld.projectsUpdated;
    result.itemsUpdated = storeHeld.itemsUpdated;
    if (storeHeld.errors > 0) {
      result.warnings.push(`${storeHeld.errors} project background or item picture reference(s) of restored files could not be re-addressed`);
    }
  }

  // 5. Link meta and subjects for the mapped rows, on their links.
  if (storedFiles.size > 0) {
    try {
      const metaPlan = planLinkMetaForFileRows(
        readFileRowsForLinkMeta(db, new Set(storedFiles.keys())),
        (row) => {
          const linkId = storedFiles.get(row.id);
          return linkId ? { linkId, recorded: row.mountLinkId === linkId } : null;
        },
      );
      if (metaPlan.meta.length > 0 || metaPlan.subjects.length > 0) {
        const written = await getRepositories().docMountLinkMeta.addRows(metaPlan.meta, metaPlan.subjects);
        result.linkMetaWritten = written.meta;
        logger.debug('Wrote link meta for restored files rows', { context: LOG_CONTEXT, ...metaPlan.result, written });
      } else {
        logger.debug('No link meta to write for restored files rows', { context: LOG_CONTEXT, ...metaPlan.result });
      }
    } catch (error) {
      result.warnings.push(`Failed to record link meta for restored files: ${getErrorMessage(error)}`);
      logger.warn('Failed to record link meta for restored files', { context: LOG_CONTEXT, error: getErrorMessage(error) });
    }
  }

  logger.info('Restored stored-file references re-addressed to link ids', {
    context: LOG_CONTEXT,
    rows: rows.length,
    ...plan.result,
    mapped: result.mapped,
    viaCarriedAlias: result.viaCarriedAlias,
    aliasesWritten: result.aliasesWritten,
    rowsRewritten: result.rowsRewritten,
    linkMetaWritten: result.linkMetaWritten,
    projectsUpdated: result.projectsUpdated,
    itemsUpdated: result.itemsUpdated,
  });
  return result;
}
