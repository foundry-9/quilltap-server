/**
 * Edits to an existing `files` row, mirrored onto its link's meta.
 *
 * Refactor 4.17 Phase 7 writes a row's descriptive fields beside its link
 * (`doc_mount_link_meta`) and its `linkedTo` ids as the link's subjects
 * (`doc_mount_link_subjects`). A writer that changes an existing row (a chat
 * upload of bytes already uploaded gains a chat in `linkedTo`, a picture
 * gains or loses a tag) makes the same change to its link here, so the two
 * records stay in step until Phase 8 moves the readers.
 *
 * The row's link is its recorded `mountLinkId` while that link exists, else
 * its alias's link (`linkIdForFileRow`); a row no link holds has nothing to
 * mirror, and is skipped with a debug line. Ordinary repository writes:
 * buffered in the job child like any other.
 *
 * @module files/row-link-meta
 */

import { logger } from '@/lib/logger';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { LegacyFileRowRef } from '@/lib/file-storage/legacy-row-link';
import type { FileEntry } from '@/lib/schemas/file.types';
import { LinkMetaInputSchema } from '@/lib/schemas/mount-index.types';
import { linkIdForFileRow } from './stored-file-ref';
import { linkMetaFromFileRow, type FileRowMetaFields } from './link-meta-from-row';

const LOG_CONTEXT = 'files.row-link-meta';

type RowLinkRepos = Pick<RepositoryContainer, 'docMountBlobs' | 'docMountFileLinks' | 'docMountLinkAliases' | 'docMountLinkMeta'>;

async function linkOfRow(row: LegacyFileRowRef, repos: RowLinkRepos, purpose: string): Promise<string | null> {
  const linkId = await linkIdForFileRow(row, repos);
  if (!linkId) {
    logger.debug('No link holds the row\'s bytes; nothing to mirror', { context: LOG_CONTEXT, fileId: row.id, purpose });
  }
  return linkId;
}

/** Add `subjectIds` to the subjects of the link that holds `row`'s bytes. */
export async function addSubjectsForFileRow(
  row: LegacyFileRowRef,
  subjectIds: readonly string[],
  repos: RowLinkRepos,
): Promise<void> {
  if (subjectIds.length === 0) return;
  const linkId = await linkOfRow(row, repos, 'subjects');
  if (!linkId) return;
  await repos.docMountLinkMeta.addSubjects(linkId, subjectIds);
  logger.debug('Added subjects to a row\'s link', { context: LOG_CONTEXT, fileId: row.id, linkId, subjects: subjectIds.length });
}

/**
 * Give `linkId` the meta and subjects of `row`, keeping meta the link already
 * has: for a link that comes to hold a row's bytes after the backfill
 * migration ran (the boot step filing a disk-keyed row, the stray-file tool).
 * An `ARCHIVE` or `BACKUP` row has none to give.
 */
export async function addLinkMetaForFileRow(
  row: Pick<FileEntry, 'id'> & FileRowMetaFields,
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

/** Add or remove a tag on the meta of the link that holds `row`'s bytes. */
export async function editTagForFileRow(
  row: LegacyFileRowRef,
  tagId: string,
  verb: 'add' | 'remove',
  repos: RowLinkRepos,
): Promise<void> {
  const linkId = await linkOfRow(row, repos, `${verb} tag`);
  if (!linkId) return;
  if (verb === 'add') await repos.docMountLinkMeta.addTag(linkId, tagId);
  else await repos.docMountLinkMeta.removeTag(linkId, tagId);
  logger.debug('Mirrored a tag edit onto a row\'s link', { context: LOG_CONTEXT, fileId: row.id, linkId, tagId, verb });
}
