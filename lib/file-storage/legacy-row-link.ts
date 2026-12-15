/**
 * Which document-store link a retired `files` row most likely made.
 *
 * A row written before `files.mountLinkId` existed named its bytes only by
 * `mount-blob:` key, which is content: every link in any store holding the
 * same bytes shares it. The readers that still pair a retired row with its
 * link (the 4.17 alias planner, `lib/files/legacy-row-aliases.ts`; restore's
 * fold of an older backup; the start-up filing of loose pre-4.17 rows) judge
 * by {@link likelyLinkOf} and {@link matchLegacyRowsToLinks}; this module is
 * the one copy. Pure, and kept free of the store write pipeline and the
 * repositories, so the migrations can load it.
 *
 * @module file-storage/legacy-row-link
 */

import { logger } from '@/lib/logger';
import type { DocMountFileLinkWithContent } from '@/lib/schemas/mount-index.types';

const LOG_CONTEXT = 'file-storage.legacy-row-link';

/**
 * The slice of a retired row the matcher judges by: who it is, and its file
 * name and creation time. Structural, so a `LegacyFileRow`
 * (`lib/files/legacy-file-row.ts`) or a migration's raw row fits.
 */
export interface LegacyRowLike {
  id: string;
  mountLinkId?: string | null;
  originalFilename?: string | null;
  createdAt?: string | null;
}

/** The slice of a link the matcher judges by. */
export type CandidateLink = Pick<DocMountFileLinkWithContent, 'id' | 'mountPointId' | 'relativePath' | 'fileName' | 'originalFileName' | 'createdAt'>;

/**
 * The link a row written before `files.mountLinkId` most likely made: one
 * whose name is the row's file name if any is, and of those the one created
 * nearest the row (a write makes its link and its row together; a copy made
 * later is further off). Null when there are no candidates.
 */
export function likelyLinkOf<L extends CandidateLink>(row: LegacyRowLike, candidates: L[]): L | null {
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
function isNamedLike(row: LegacyRowLike, link: CandidateLink): boolean {
  return !!row.originalFilename
    && (link.originalFileName === row.originalFilename || link.fileName === row.originalFilename);
}

/** How far apart a row and a link were created, in ms; 0 when either time is unknown. */
function timeDistance(row: LegacyRowLike, link: CandidateLink): number {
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
export function matchLegacyRowsToLinks<R extends LegacyRowLike, L extends CandidateLink>(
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
