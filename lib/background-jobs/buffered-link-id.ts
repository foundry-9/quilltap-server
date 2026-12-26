/**
 * The stand-in link id a document carries in the job child between the job
 * writing it and the parent applying the write. The child's document overlay
 * mints it from its own key, `mountPointId`, a NUL and the lower-cased path;
 * a `deleteWithGC` the job buffers for such a document crosses to the parent
 * with it, and names no row there. Imports nothing, so both sides can load it.
 *
 * @module background-jobs/buffered-link-id
 */

const BUFFERED_LINK_PREFIX = 'buffered-link:';

export function bufferedLinkId(documentKey: string): string {
  return `${BUFFERED_LINK_PREFIX}${documentKey}`;
}

/** The document key inside a stand-in link id, or null for a real link's id. */
export function bufferedLinkDocumentKey(linkId: unknown): string | null {
  return typeof linkId === 'string' && linkId.startsWith(BUFFERED_LINK_PREFIX)
    ? linkId.slice(BUFFERED_LINK_PREFIX.length)
    : null;
}
