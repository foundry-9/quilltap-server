/**
 * Orphaned-thumbnail sweep.
 *
 * `files/_thumbnails/{linkId}_{size}.webp` is a derived cache: each entry is a
 * WebP thumbnail regenerated on demand from its stored file. In-app deletes call
 * `cleanupThumbnails`, but a file that left by any *other* route — a restore, a
 * delete-all, an out-of-app edit — strands its thumbnails, and nothing ever
 * reaps them, so the directory only grows (Bug 43).
 *
 * This sweep enumerates the cache, parses the leading id off each entry, and
 * deletes those whose stored file no longer exists: the id names no
 * document-store link (refactor 4.17 Phase 11: a stored file is its link).
 * Because the cache is derived and regenerated on demand, deletion is always
 * safe; but when the links cannot be read the sweep deletes nothing, rather
 * than take "could not read" for "none left". Unparseable names are skipped
 * and logged (never deleted blind). Runs on the parent inside the daily
 * maintenance pass.
 *
 * @module lib/background-jobs/maintenance/sweep-orphaned-thumbnails
 */

import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { fileStorageManager } from '@/lib/file-storage/manager';
import {
  THUMBNAIL_KEY_PREFIX,
  parseThumbnailStorageKey,
} from '@/lib/files/thumbnail-utils';
import { getErrorMessage } from '@/lib/error-utils';

const moduleLogger = logger.child({ module: 'sweep-orphaned-thumbnails' });

export interface OrphanedThumbnailSweepResult {
  /** Total cache entries examined. */
  scanned: number;
  /** Entries whose stored file was gone and were deleted. */
  deleted: number;
  /** Entries whose name didn't match the canonical shape (skipped, not deleted). */
  unparseable: number;
}

/**
 * Sweep orphaned thumbnails: delete every `_thumbnails/{id}_{size}.webp`
 * whose `id` names no document-store link. Never throws for a delete — storage
 * errors are logged and the sweep reports what it managed; a failed link read
 * leaves the whole cache alone.
 */
export async function sweepOrphanedThumbnails(): Promise<OrphanedThumbnailSweepResult> {
  const result: OrphanedThumbnailSweepResult = { scanned: 0, deleted: 0, unparseable: 0 };

  const keys = await fileStorageManager.listRaw(THUMBNAIL_KEY_PREFIX);
  result.scanned = keys.length;
  if (keys.length === 0) {
    moduleLogger.debug('Orphaned-thumbnail sweep: cache empty, nothing to do');
    return result;
  }

  // Parse every key up front so we can batch the DB existence check.
  const keyToLinkId = new Map<string, string>();
  for (const key of keys) {
    const parsed = parseThumbnailStorageKey(key);
    if (!parsed) {
      result.unparseable += 1;
      moduleLogger.debug('Skipping unparseable thumbnail cache entry', { key });
      continue;
    }
    keyToLinkId.set(key, parsed.linkId);
  }

  const uniqueLinkIds = Array.from(new Set(keyToLinkId.values()));
  if (uniqueLinkIds.length === 0) {
    moduleLogger.debug('Orphaned-thumbnail sweep: no parseable entries', result);
    return result;
  }

  let existing: Set<string>;
  try {
    const links = await getRepositories().docMountFileLinks.findByIdsWithContentOrThrow(uniqueLinkIds);
    existing = new Set(links.map((link) => link.id));
  } catch (error) {
    moduleLogger.warn('Orphaned-thumbnail sweep: could not read the links; deleting nothing', {
      ids: uniqueLinkIds.length,
      error: getErrorMessage(error),
    });
    return result;
  }
  moduleLogger.debug('Orphaned-thumbnail sweep: links found for cached ids', {
    ids: uniqueLinkIds.length,
    live: existing.size,
  });

  for (const [key, linkId] of keyToLinkId) {
    if (existing.has(linkId)) continue;
    try {
      await fileStorageManager.deleteRaw(key);
      result.deleted += 1;
    } catch (error) {
      moduleLogger.warn('Failed to delete orphaned thumbnail — continuing', {
        key,
        error: getErrorMessage(error),
      });
    }
  }

  moduleLogger.debug('Orphaned-thumbnail sweep complete', result);
  return result;
}
