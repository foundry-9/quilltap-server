/**
 * A stored file's caption: its link's description, else (for a file stored
 * before refactor 4.17 Phase 8 part 2) the description its `files` row holds.
 *
 * §5.5 maps `files.description` to the link's caption. Auto-describe writes
 * the link's caption (and, before part 2, the row's too); an upload with a
 * caption writes the link's. A file whose description was written to its row
 * before its link carried one keeps it on the row only, so every reader that
 * shows or reuses "what this picture shows" asks here, and this is the one
 * place that still reads a row's description. Phase 11 copies the remaining
 * row captions onto their links and retires the row read.
 *
 * Server-only. Never throws on a failed row read (logged; the links' own
 * captions stand).
 *
 * @module files/stored-file-caption
 */

import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import { findFileRowsForIds } from './stored-file-ref';

const LOG_CONTEXT = 'files.stored-file-caption';

/** The slice of the repositories a caption read needs. */
export type StoredFileCaptionRepos = Pick<RepositoryContainer, 'files' | 'docMountLinkAliases'>;

/**
 * The caption of the `files` row behind each link whose own caption is empty,
 * keyed by link id (rows written before part 2 only; a link with no row has
 * none). One batched row read.
 */
export async function rowCaptionsForUncaptionedLinks(
  links: ReadonlyArray<{ id: string; description?: string | null }>,
  repos: StoredFileCaptionRepos,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const uncaptioned = links.filter((link) => !link.description?.trim()).map((link) => link.id);
  if (uncaptioned.length === 0) return out;
  for (const [linkId, row] of await findFileRowsForIds(uncaptioned, repos)) {
    if (row.description?.trim()) out.set(linkId, row.description);
  }
  logger.debug('Read the row captions of uncaptioned links', { context: LOG_CONTEXT, links: uncaptioned.length, found: out.size });
  return out;
}

/**
 * The caption of each link: its own description, else its row's, else null.
 * Keyed by link id. Never throws.
 */
export async function storedFileCaptions(
  links: ReadonlyArray<{ id: string; description?: string | null }>,
  repos: StoredFileCaptionRepos,
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>(links.map((link) => [link.id, link.description?.trim() ? link.description : null]));
  try {
    for (const [linkId, caption] of await rowCaptionsForUncaptionedLinks(links, repos)) out.set(linkId, caption);
  } catch (error) {
    logger.warn('Could not read the row captions of uncaptioned links; their own captions stand', {
      context: LOG_CONTEXT,
      links: links.length,
      error: getErrorMessage(error),
    });
  }
  return out;
}

/** {@link storedFileCaptions} for one link. */
export async function storedFileCaption(
  link: { id: string; description?: string | null },
  repos: StoredFileCaptionRepos,
): Promise<string | null> {
  return (await storedFileCaptions([link], repos)).get(link.id) ?? null;
}
