/**
 * A `files` row's meta, given to the link that comes to hold its bytes.
 *
 * Refactor 4.17 Phase 7 writes a row's descriptive fields beside its link
 * (`doc_mount_link_meta`) and its `linkedTo` ids as the link's subjects
 * (`doc_mount_link_subjects`). A step that files an old row's bytes after the
 * backfill migration ran (the start-up filing of a disk-keyed row, the
 * stray-file tool) gives the new link the row's meta here. The Phase 7
 * mirrors of row edits (subjects, tags) went with Phase 8 part 2: nothing
 * edits a row's `linkedTo` or tags any more.
 *
 * @module files/row-link-meta
 */

import { logger } from '@/lib/logger';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { LegacyFileRow } from '@/lib/files/legacy-file-row';
import { LinkMetaInputSchema } from '@/lib/schemas/mount-index.types';
import { linkMetaFromFileRow, type FileRowMetaFields } from './link-meta-from-row';

const LOG_CONTEXT = 'files.row-link-meta';

/**
 * Give `linkId` the meta and subjects of `row`, keeping meta the link already
 * has: for a link that comes to hold a row's bytes after the backfill
 * migration ran (the boot step filing a disk-keyed row, the stray-file tool).
 * An `ARCHIVE` or `BACKUP` row has none to give.
 */
export async function addLinkMetaForFileRow(
  row: Pick<LegacyFileRow, 'id'> & FileRowMetaFields,
  linkId: string,
  repos: Pick<RepositoryContainer, 'docMountLinkMeta'>,
): Promise<void> {
  const linkMeta = linkMetaFromFileRow(row);
  if (!linkMeta) return;
  // A row written long ago may hold a value the meta schema refuses; its
  // `files` row still holds everything, so that is a warning, never a failure
  // that would hold the caller's step open.
  const valid = LinkMetaInputSchema.safeParse(linkMeta.meta);
  if (!valid.success) {
    logger.warn('A row\'s fields do not fit the link meta schema; its link gets no meta', {
      context: LOG_CONTEXT,
      fileId: row.id,
      linkId,
      error: valid.error.message,
    });
    return;
  }
  const added = await repos.docMountLinkMeta.addLinkMeta(linkId, linkMeta);
  logger.debug('Gave a link the meta of the row it now holds', { context: LOG_CONTEXT, fileId: row.id, linkId, ...added });
}
