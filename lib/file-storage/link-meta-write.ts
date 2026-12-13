/**
 * A bridge's link meta, written with its link.
 *
 * Refactor 4.17 file identity spec §5.5: what a `files` row knew about a
 * stored file (category, source, dimensions, generation record, cache key,
 * moderation, tags; and the ids it is "for", as subjects) is written beside
 * the link, **in the parent, by the bridge that writes the link, immediately
 * after `storeMountFile` returns**. Every bridge that can be reached from the
 * job child bounces to the parent over host-RPC before it writes, carrying
 * its `meta` / `subjects` inputs with it, so a job handler's metadata is never
 * a buffered write: an autonomous turn's mount-index partition is best-effort
 * (§8 item 4).
 *
 * Parent process only, like `storeMountFile` and `writeStoreBlob`.
 *
 * @module file-storage/link-meta-write
 */

import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { isJobChild } from '@/lib/process/runtime';
import type { LinkMetaWrite } from '@/lib/schemas/mount-index.types';

const LOG_CONTEXT = 'file-storage.link-meta-write';

/**
 * Write `input.meta` and `input.subjects` for the link a bridge just wrote.
 * Nothing to write is a no-op. Throws when the write fails, so the bridge's
 * caller fails as it would on a failed link write (and writes no `files` row
 * that its link's meta does not match). Refuses in the job child, where the
 * mount index is read-only: a bridge must have bounced to the parent first.
 */
export async function writeLinkMeta(linkId: string, input: LinkMetaWrite): Promise<void> {
  const subjects = input.subjects ?? [];
  if (!input.meta && subjects.length === 0) return;
  if (isJobChild()) {
    throw new Error('writeLinkMeta is parent-process only; a bridge reachable from the job child bounces to the host first');
  }
  await getRepositories().docMountLinkMeta.upsertLinkMeta(linkId, { meta: input.meta, subjects });
  logger.debug('Bridge wrote link meta with its link', {
    context: LOG_CONTEXT,
    linkId,
    category: input.meta?.category ?? null,
    subjects: subjects.length,
  });
}

/**
 * Just the meta fields of a bridge input, for passing through to the next
 * bridge; a field the input does not carry is left out, not set to undefined.
 */
export function linkMetaWriteOf(input: LinkMetaWrite): LinkMetaWrite {
  return {
    ...(input.meta ? { meta: input.meta } : {}),
    ...(input.subjects && input.subjects.length > 0 ? { subjects: input.subjects } : {}),
  };
}
