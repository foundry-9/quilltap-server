/**
 * A `files` row's link meta and subjects.
 *
 * Refactor 4.17 file identity spec §5.5: what a `files` row knows that its
 * link does not (category, source, dimensions, the generation record, the
 * avatar cache key, moderation, tags) is its link's meta, and its `linkedTo`
 * ids are the link's subjects. Every writer that builds a row from its own
 * fields (uploads, the image dialog, the Almanack, restore and import, the
 * boot step and the stray-file tool) and the backfill migration map a row to
 * meta here, so the two records agree field for field.
 *
 * Pure.
 *
 * @module files/link-meta-from-row
 */

import { isLinkMetaCategory, type LinkMetaWrite } from '@/lib/schemas/mount-index.types';
import type { LegacyFileRow } from '@/lib/files/legacy-file-row';

/** The fields of a `files` row the meta is made from. */
export type FileRowMetaFields = Pick<LegacyFileRow, 'category' | 'source'> &
  Partial<Pick<
    LegacyFileRow,
    | 'width'
    | 'height'
    | 'generationPrompt'
    | 'generationModel'
    | 'generationRevisedPrompt'
    | 'generationKey'
    | 'generationModeration'
    | 'tags'
    | 'linkedTo'
  >>;

/**
 * The meta and subjects a link takes from a `files` row, or null for a row
 * whose category has no home beside a link (`BACKUP`, `ARCHIVE`: never a file
 * in a store).
 */
export function linkMetaFromFileRow(row: FileRowMetaFields): Required<LinkMetaWrite> | null {
  if (!isLinkMetaCategory(row.category)) return null;
  return {
    meta: {
      category: row.category,
      source: row.source,
      width: row.width ?? null,
      height: row.height ?? null,
      generationPrompt: row.generationPrompt ?? null,
      generationModel: row.generationModel ?? null,
      generationRevisedPrompt: row.generationRevisedPrompt ?? null,
      generationKey: row.generationKey ?? null,
      generationModeration: row.generationModeration ?? null,
      tags: [...(row.tags ?? [])],
    },
    subjects: [...(row.linkedTo ?? [])],
  };
}
