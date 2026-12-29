/**
 * Which gallery pictures were drawn by an uncensored profile.
 *
 * Every gallery (the chat gallery, a character's album, avatar rolls and
 * wardrobe pictures, the `/photos` album, the image picker) asks the same
 * question here, by content hash: a picture is uncensored when any live link
 * whose content has its bytes carries an uncensored `generationModeration` in
 * its meta (`doc_mount_link_meta`; refactor 4.17 Phase 8, one mount-index
 * query joining meta, links and content). Asking by sha256 rather than by
 * link is what lets a kept album photo wear the badge of the picture it was
 * kept from — the same bytes, the same verdict (a copy made since 4.18 also
 * carries the verdict in its own meta).
 *
 * The value itself is written only at generation time
 * (`generationModerationOf`); this module only reads it.
 *
 * @module photos/uncensored-images
 */

import { logger } from '@/lib/logger';
import { UNCENSORED_GENERATION_MODERATIONS, type GenerationModeration } from '@/lib/schemas/mount-index.types';
import type { DocMountLinkMetaRepository } from '@/lib/database/repositories/doc-mount-link-meta.repository';
import { readOr } from '@/lib/database/repositories/read-or';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';

const log = logger.child({ module: 'photos.uncensored-images' });

/** The slice of the repositories this needs. */
export interface UncensoredImagesRepos {
  docMountLinkMeta: Pick<DocMountLinkMetaRepository, 'findModerationBySha256s'>;
}

/**
 * sha256 → the uncensored `generationModeration` recorded for those bytes.
 * Hashes with no uncensored record are absent.
 *
 * @throws when the records cannot be read, for a caller that decides by them
 *   whether a picture is shown. A gallery's badge is {@link findUncensoredBadges}.
 */
export async function findUncensoredImages(
  repos: UncensoredImagesRepos,
  sha256s: Iterable<string | null | undefined>,
): Promise<Map<string, GenerationModeration>> {
  const hashes = Array.from(new Set(Array.from(sha256s).filter((s): s is string => !!s)));
  const out = new Map<string, GenerationModeration>();
  if (hashes.length === 0) return out;
  const rows = await withStrictRepositoryFailures(() =>
    repos.docMountLinkMeta.findModerationBySha256s(hashes, UNCENSORED_GENERATION_MODERATIONS));
  for (const row of rows) {
    if (row.generationModeration && !out.has(row.sha256)) {
      out.set(row.sha256, row.generationModeration as GenerationModeration);
    }
  }
  log.debug('Resolved uncensored gallery pictures', { asked: hashes.length, uncensored: out.size });
  return out;
}

/** {@link findUncensoredImages} for a gallery's badges: a failed read leaves every picture without one. */
export function findUncensoredBadges(
  repos: UncensoredImagesRepos,
  sha256s: Iterable<string | null | undefined>,
): Promise<Map<string, GenerationModeration>> {
  return readOr(new Map(), () => findUncensoredImages(repos, sha256s), 'the pictures are shown without the Uncensored badge');
}

/**
 * Stamp `generationModeration` onto each entry from its sha256. Entries
 * without an uncensored record get `null`.
 */
export async function withGenerationModeration<T extends { sha256?: string | null }>(
  repos: UncensoredImagesRepos,
  entries: T[],
): Promise<Array<T & { generationModeration: GenerationModeration | null }>> {
  const found = await findUncensoredBadges(repos, entries.map((e) => e.sha256));
  return entries.map((e) => ({
    ...e,
    generationModeration: (e.sha256 && found.get(e.sha256)) || null,
  }));
}
