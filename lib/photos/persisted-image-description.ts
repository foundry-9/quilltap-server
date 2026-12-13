/**
 * A description of a stored image already on file, so describing it costs no
 * vision call.
 *
 * Images Quilltap generated carry the exact prompt that made them (the most
 * faithful description there is, and free); uploads may have been described
 * by auto-describe. The reuse order is the generation's revised prompt, then
 * its prompt, then the stored caption. Since refactor 4.17 Phase 8 part 2
 * the prompts are read from the link's meta and the caption from the link
 * (else, for a file stored before part 2, the description its `files` row
 * holds: `storedFileCaption`), so a file with no row is described the same
 * way as one with a row.
 *
 * Two readers: the blind-model fallback's reuse (`file-attachment-fallback.ts`)
 * and the context builder's budget probe (`hasPersistedImageDescription`).
 *
 * Server-only.
 *
 * @module photos/persisted-image-description
 */

import { logger } from '@/lib/logger';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import { findStoredFilesByLinkIds } from '@/lib/files/stored-file-records';
import { storedFileCaption } from '@/lib/files/stored-file-caption';

const LOG_CONTEXT = 'photos.persisted-image-description';

/** Where a reused description came from (the fallback logs it). */
export type PersistedImageDescriptionSource = 'generation-revised-prompt' | 'generation-prompt' | 'stored-description';

export interface PersistedImageDescription {
  text: string;
  source: PersistedImageDescriptionSource;
}

/** The slice of the repositories this reads. */
export type PersistedImageDescriptionRepos = Pick<
  RepositoryContainer,
  'docMountFileLinks' | 'docMountLinkMeta' | 'files' | 'docMountLinkAliases'
>;

/**
 * The description on file for the image whose link id is `linkId`, or null
 * when there is none (or the id names no link). Throws only when a read
 * throws; callers treat that as "none".
 */
export async function findPersistedImageDescription(
  linkId: string,
  repos: PersistedImageDescriptionRepos,
): Promise<PersistedImageDescription | null> {
  if (!linkId) return null;
  const record = (await findStoredFilesByLinkIds([linkId], repos))[0];
  if (!record) {
    logger.debug('No stored file behind this id; no persisted description', { context: LOG_CONTEXT, linkId });
    return null;
  }
  const revised = record.meta?.generationRevisedPrompt?.trim();
  if (revised) return found(linkId, revised, 'generation-revised-prompt');
  const prompt = record.meta?.generationPrompt?.trim();
  if (prompt) return found(linkId, prompt, 'generation-prompt');
  const caption = (await storedFileCaption(record.link, repos))?.trim();
  if (caption) return found(linkId, caption, 'stored-description');
  logger.debug('Stored image has no persisted description', { context: LOG_CONTEXT, linkId, hasMeta: !!record.meta });
  return null;
}

function found(linkId: string, text: string, source: PersistedImageDescriptionSource): PersistedImageDescription {
  logger.debug('Persisted image description found', { context: LOG_CONTEXT, linkId, source, length: text.length });
  return { text, source };
}
