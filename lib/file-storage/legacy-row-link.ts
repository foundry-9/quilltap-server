/**
 * Which document-store link holds a legacy `files` row's bytes.
 *
 * A row written before `files.mountLinkId` existed (or whose recorded link is
 * gone) names its bytes only by `mount-blob:` key, which is content: every
 * link in any store holding the same bytes shares it. Two doors need to pick
 * the row's own link from those — the delete (`deleteMountBlob`,
 * `store-blob.ts`, which refuses to guess where two rows contend) and the
 * read (`resolveStoredFile`, `lib/files/stored-file-ref.ts`, which may guess:
 * every candidate holds the same bytes). Both judge by {@link likelyLinkOf};
 * this module is the one copy, kept free of the store write pipeline so the
 * resolver loads light.
 *
 * @module file-storage/legacy-row-link
 */

import { logger } from '@/lib/logger';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { FileEntry } from '@/lib/schemas/file.types';
import type { DocMountFileLinkWithContent } from '@/lib/schemas/mount-index.types';
import { isPhotosRelativePath } from '@/lib/photos/photos-paths';
import { parseMountBlobStorageKey } from './mount-blob-key';

const LOG_CONTEXT = 'file-storage.legacy-row-link';

/** The `files` row a mount-blob delete is for: who it is, and which link is its own. */
export type MountBlobOwner = Pick<FileEntry, 'id'> &
  Partial<Pick<FileEntry, 'mountLinkId' | 'originalFilename' | 'createdAt'>>;

/** The slice of a link the delete judges by. */
export type CandidateLink = Pick<DocMountFileLinkWithContent, 'id' | 'mountPointId' | 'relativePath' | 'fileName' | 'originalFileName' | 'createdAt'>;

/**
 * The link a row written before `files.mountLinkId` most likely made: one
 * whose name is the row's file name if any is, and of those the one created
 * nearest the row (a write makes its link and its row together; a copy made
 * later is further off). Null when there are no candidates.
 */
export function likelyLinkOf<L extends CandidateLink>(row: MountBlobOwner, candidates: L[]): L | null {
  if (candidates.length === 0) return null;
  const named = candidates.filter(l => isNamedLike(row, l));
  const pool = named.length > 0 ? named : candidates;
  return [...pool].sort((a, b) =>
    timeDistance(row, a) - timeDistance(row, b)
    || (a.createdAt ?? '').localeCompare(b.createdAt ?? '')
    || a.id.localeCompare(b.id),
  )[0];
}

/** Whether a link carries the row's file name (as uploaded, or as stored). */
function isNamedLike(row: MountBlobOwner, link: CandidateLink): boolean {
  return !!row.originalFilename
    && (link.originalFileName === row.originalFilename || link.fileName === row.originalFilename);
}

/** How far apart a row and a link were created, in ms; 0 when either time is unknown. */
function timeDistance(row: MountBlobOwner, link: CandidateLink): number {
  const rowTime = row.createdAt ? Date.parse(row.createdAt) : NaN;
  const linkTime = link.createdAt ? Date.parse(link.createdAt) : NaN;
  return Number.isNaN(rowTime) || Number.isNaN(linkTime) ? 0 : Math.abs(linkTime - rowTime);
}

/** One row's link from {@link matchLegacyRowsToLinks}. */
export interface LegacyRowLinkMatch<L> {
  link: L;
  /**
   * True when there were more rows than links and this row was given a link
   * another row of the group also got (the one it most likely made, by
   * {@link likelyLinkOf}). Every candidate holds the same bytes, so the row's
   * references keep showing the same picture.
   */
  shared: boolean;
}

/**
 * Match legacy rows that name one content in one store to that store's links
 * to the content, **one to one**, judging as {@link likelyLinkOf} does: a
 * link carrying the row's file name before one that does not, then the
 * nearest creation time. Of every possible (row, link) pair the best is taken
 * first, then the best of what is left, and so on, so two uploads of
 * identical bytes under one name get two different links when two exist, and
 * each gets the one created nearer to it. Ties fall to the older link, then
 * the lower ids, so the answer is the same on every run.
 *
 * More rows than links: each row left over is given the link it most likely
 * made ({@link likelyLinkOf}) although another row has it too, marked
 * `shared`. No links: no row is matched.
 *
 * Pure; the caller has already chosen the candidates (the key's store, the
 * content, `photos/` only when nothing else holds it, links other rows have
 * already recorded taken out).
 */
export function matchLegacyRowsToLinks<R extends MountBlobOwner, L extends CandidateLink>(
  rows: readonly R[],
  links: readonly L[],
): Map<string, LegacyRowLinkMatch<L>> {
  const matches = new Map<string, LegacyRowLinkMatch<L>>();
  if (rows.length === 0 || links.length === 0) return matches;

  const pairs = rows.flatMap(row => links.map(link => ({
    row,
    link,
    nameMiss: isNamedLike(row, link) ? 0 : 1,
    distance: timeDistance(row, link),
  })));
  pairs.sort((a, b) =>
    a.nameMiss - b.nameMiss
    || a.distance - b.distance
    || (a.link.createdAt ?? '').localeCompare(b.link.createdAt ?? '')
    || a.link.id.localeCompare(b.link.id)
    || (a.row.createdAt ?? '').localeCompare(b.row.createdAt ?? '')
    || a.row.id.localeCompare(b.row.id),
  );

  const takenLinks = new Set<string>();
  for (const { row, link } of pairs) {
    if (matches.has(row.id) || takenLinks.has(link.id)) continue;
    matches.set(row.id, { link, shared: false });
    takenLinks.add(link.id);
  }
  for (const row of rows) {
    if (matches.has(row.id)) continue;
    const link = likelyLinkOf(row, [...links]);
    if (link) matches.set(row.id, { link, shared: true });
  }
  logger.debug('Matched legacy rows to links one to one', {
    context: LOG_CONTEXT,
    rows: rows.length,
    links: links.length,
    shared: rows.length > links.length ? rows.length - links.length : 0,
  });
  return matches;
}

/** A `files` row whose link a read wants: its key, its recorded link, and what {@link likelyLinkOf} judges by. */
export type LegacyFileRowRef = MountBlobOwner & Pick<FileEntry, 'storageKey'>;

/**
 * The link that holds a `mount-blob:` row's bytes, for a writer or reader
 * with the row in hand (`linkIdForFileRow`). The row's recorded link
 * (`mountLinkId`) when it still exists and still holds the key's content;
 * else the link the row's alias names (`doc_mount_link_aliases`) when that
 * link holds the content, the link the row's references were rewritten to;
 * otherwise the key's store's links to that content, judged by file name and
 * nearest creation time ({@link likelyLinkOf}), a `photos/` link only when the
 * store holds no other. Null when the key is not a `mount-blob:` key, or no
 * link anywhere holds the bytes.
 *
 * A read only: every candidate holds the same bytes, so a guess here can
 * never serve the wrong picture, and nothing is recorded (#401). Deleting
 * stays with {@link deleteMountBlob}, which refuses to guess where two rows
 * contend.
 */
export async function findLinkForLegacyFileRow(
  row: LegacyFileRowRef,
  repos: Pick<RepositoryContainer, 'docMountBlobs' | 'docMountFileLinks' | 'docMountLinkAliases'>,
): Promise<DocMountFileLinkWithContent | null> {
  const parsed = parseMountBlobStorageKey(row.storageKey ?? '');
  if (!parsed) {
    logger.debug('Legacy file row has no mount-blob key; no link holds it', {
      context: LOG_CONTEXT,
      fileId: row.id,
    });
    return null;
  }
  const blob = await repos.docMountBlobs.findById(parsed.blobId);
  if (!blob) {
    logger.debug('Legacy file row\'s blob is gone; no link holds it', {
      context: LOG_CONTEXT,
      fileId: row.id,
      storageKey: row.storageKey,
    });
    return null;
  }
  const links = await repos.docMountFileLinks.findByFileId(blob.fileId);

  if (row.mountLinkId) {
    const own = links.find(link => link.id === row.mountLinkId);
    if (own) {
      logger.debug('Legacy file row resolved to its recorded link', {
        context: LOG_CONTEXT,
        fileId: row.id,
        linkId: own.id,
      });
      return own;
    }
  }

  // The alias is what refactor 4.17 Phase 4 rewrote this row's references
  // to; handing out anything else would split one picture into two ids.
  const aliasLinkId = await repos.docMountLinkAliases.findLinkIdByLegacyFileId(row.id);
  if (aliasLinkId) {
    const aliased = links.find(link => link.id === aliasLinkId);
    logger.debug('Legacy file row has an alias', {
      context: LOG_CONTEXT,
      fileId: row.id,
      linkId: aliasLinkId,
      holdsContent: !!aliased,
    });
    if (aliased) return aliased;
  }

  const inStore = links.filter(link => link.mountPointId === parsed.mountPointId);
  const outsidePhotos = inStore.filter(link => !isPhotosRelativePath(link.relativePath));
  const target = likelyLinkOf(row, outsidePhotos.length > 0 ? outsidePhotos : inStore);
  logger.debug('Legacy file row resolved by store, content, name and time', {
    context: LOG_CONTEXT,
    fileId: row.id,
    linkId: target?.id ?? null,
    candidates: inStore.length,
    photosOnly: outsidePhotos.length === 0 && inStore.length > 0,
  });
  return target;
}
