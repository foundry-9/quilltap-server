/**
 * Restore's `storedFiles` map, applied: re-addressing the stored-file
 * references a backup brought back (refactor 4.17 file identity spec §5.9,
 * Phases 5 and 10).
 *
 * A backup made before refactor 4.17 Phase 4 holds `files.id`s where stored
 * references now hold link ids (attachments, avatars, backdrops, item
 * pictures), and carries no aliases. Restoring it after the migration
 * `retarget-file-references-to-links-v1` has run on this instance brings those
 * ids back with nothing to re-address them: the migration is in the ledger
 * and the boot step has recorded itself done. A stored reference that is a
 * `files.id` names nothing, so restore re-addresses them itself, from the
 * backup's own rows.
 *
 * The map is built before anything is written, by the pure fold
 * `foldLegacyFileRows` (`legacy-migrations.ts`), over the rows, links, blobs,
 * aliases and meta the backup carries: one matching rule, the 4.17
 * migration's (`planLegacyRowAliases`). The fold's link meta is written beside
 * the backup's own at step 22d-ter. What is left, once every row is in, is
 * {@link applyRestoredFileFold} (step 22p):
 *
 *   1. The map is held against the links that landed
 *      (`refoldOntoLandedLinks`): a row whose carried link did not land (its
 *      path was taken, its store was not restored) is matched again by the
 *      same rule against the links that are here, with a warning, and gets
 *      meta from its row; the rows the replay re-ingested (their bytes were in
 *      no store the backup carries) join the map under the link their replay
 *      wrote.
 *   2. Aliases (`INSERT OR IGNORE`): the fold's, and for each replayed row one
 *      under its archived id (what the backup's text quotes) and, when it
 *      differs, one under its id here, so an old prose URL or a quoted uuid
 *      in a restored chat still opens through the alias doors and the
 *      row-in-hand reads (`linkIdsForFileRows`, `findFileRowForId`) find the
 *      row's link. `files.mountLinkId` is never written from an inferred
 *      match.
 *   3. Every main-database holder rewritten through the map
 *      (`rewriteMainDbReferences`); a content id in `attachments` becomes the
 *      content's oldest link, as the migration does.
 *   4. The store-held references (project backgrounds, item pictures) through
 *      the boot step's doors (`rewriteStoreHeldReferences`).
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
import { contentOfBlob, readLinkIndex } from '@/lib/files/legacy-row-aliases';
import { buildReferenceRetargeter, rewriteMainDbReferences } from '@/lib/files/retarget-references';
import type { NewDocMountLinkAlias } from '@/lib/database/repositories/doc-mount-link-aliases.repository';
import { refoldOntoLandedLinks, type LegacyFileFold } from './legacy-migrations';

const LOG_CONTEXT = 'backup.restore.stored-file-map';

/** One row the replay re-ingested: its id here, the id the backup gave it, and the link its write made. */
export interface ReplayedFileRow {
  /** The row's id in this instance (a fresh id in a new-account restore). */
  id: string;
  /** The row's id in the backup: what the backup's text quotes. */
  archivedId: string;
  /** The link the replay's write made. */
  linkId: string;
}

/** What {@link applyRestoredFileFold} did. */
export interface RestoredFileReferenceResult {
  /** Rows mapped to a link: the fold's, and the replayed ones. */
  mapped: number;
  /** Of those, rows the replay re-ingested. */
  replayed: number;
  /** Rows the fold matched to a carried link that did not land. */
  notLanded: number;
  /** Of those, rows matched again to a link that is here. */
  rematched: number;
  /** Link meta rows written for the rows matched again. */
  linkMetaWritten: number;
  /** Aliases written. */
  aliasesWritten: number;
  /** Main-database rows whose references were rewritten. */
  rowsRewritten: number;
  projectsUpdated: number;
  itemsUpdated: number;
  warnings: string[];
}

/**
 * Apply a restore's file fold once every row is in (see the module note).
 * `replayed` are the rows the replay re-ingested.
 */
export async function applyRestoredFileFold(
  fold: LegacyFileFold,
  replayed: readonly ReplayedFileRow[],
): Promise<RestoredFileReferenceResult> {
  const result: RestoredFileReferenceResult = {
    mapped: 0, replayed: 0, notLanded: 0, rematched: 0, linkMetaWritten: 0,
    aliasesWritten: 0, rowsRewritten: 0, projectsUpdated: 0, itemsUpdated: 0, warnings: [],
  };
  result.replayed = replayed.length;

  if (isMountIndexDegraded()) {
    // With no restored rows there is nothing a backup's `files.id` could name.
    if (fold.result.rows > 0) {
      result.warnings.push('Restored file references were not re-addressed: the document-store index is unavailable');
    }
    logger.warn('Restored file references not re-addressed: the mount index is degraded', {
      context: LOG_CONTEXT,
      rows: fold.result.rows,
    });
    return result;
  }
  const mountDb = getRawMountIndexDatabase();
  const db = requireMainDb('Re-addressing restored file references');

  // 1. The links that are here now. A carried link that did not land (its path
  // was taken, its store was not restored) names nothing: its rows are
  // matched again, by the same rule, against the links that did.
  const index = readLinkIndex(mountDb);
  const refold = refoldOntoLandedLinks(fold, index, contentOfBlob(mountDb));
  result.notLanded = refold.result.notLanded;
  result.rematched = refold.result.rematched;
  if (refold.result.notLanded > 0) {
    const left = refold.result.notLanded - refold.result.rematched;
    result.warnings.push(
      `${refold.result.notLanded} restored file(s) matched a stored copy that did not come back; ` +
      `${refold.result.rematched} found another copy of the same content` +
      (left > 0 ? `, and ${left} keep their old id` : ''),
    );
    logger.warn('Restored file rows matched links that did not land', {
      context: LOG_CONTEXT,
      ...refold.result,
    });
  }
  if (refold.meta.length > 0 || refold.subjects.length > 0) {
    try {
      result.linkMetaWritten = (await getRepositories().docMountLinkMeta.addRows(refold.meta, refold.subjects)).meta;
    } catch (error) {
      result.warnings.push(`Failed to record link meta for restored files: ${getErrorMessage(error)}`);
      logger.warn('Failed to record link meta for re-matched restored files', { context: LOG_CONTEXT, error: getErrorMessage(error) });
    }
  }

  const storedFiles = new Map(refold.fold.storedFiles);
  const aliasesToWrite: NewDocMountLinkAlias[] = [...refold.fold.aliases];
  for (const row of replayed) {
    storedFiles.set(row.id, row.linkId);
    // The replay recorded this link on the row (`mountLinkId`): recorded fact.
    aliasesToWrite.push({ legacyFileId: row.archivedId, linkId: row.linkId, matchedBy: 'recorded' });
    if (row.id !== row.archivedId) {
      aliasesToWrite.push({ legacyFileId: row.id, linkId: row.linkId, matchedBy: 'recorded' });
    }
  }
  result.mapped = storedFiles.size;

  // 2. Aliases.
  try {
    result.aliasesWritten = await getRepositories().docMountLinkAliases.addAliases(aliasesToWrite);
  } catch (error) {
    result.warnings.push(`Failed to record aliases for restored files: ${getErrorMessage(error)}`);
    logger.warn('Failed to record aliases for restored files', { context: LOG_CONTEXT, error: getErrorMessage(error) });
  }

  // 3 and 4. Every holder, through the map. Whether an id is a link, and each
  // content's oldest link, are read from the instance as restored. The main
  // database is read even with an empty map: an older chat's attachment may
  // hold a content id, which becomes that content's oldest link.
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

  logger.info('Restored stored-file references re-addressed to link ids', {
    context: LOG_CONTEXT,
    ...refold.fold.result,
    mapped: result.mapped,
    replayed: result.replayed,
    notLanded: result.notLanded,
    rematched: result.rematched,
    linkMetaWritten: result.linkMetaWritten,
    aliasesWritten: result.aliasesWritten,
    rowsRewritten: result.rowsRewritten,
    projectsUpdated: result.projectsUpdated,
    itemsUpdated: result.itemsUpdated,
  });
  return result;
}
