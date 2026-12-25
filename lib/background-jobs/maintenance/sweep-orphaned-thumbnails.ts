/**
 * Orphaned-thumbnail sweep.
 *
 * `files/_thumbnails/{linkId}_{size}_{hash}.webp` is a derived cache: each entry is a
 * WebP thumbnail regenerated on demand from its stored file. In-app deletes call
 * `cleanupThumbnails`, but a file that left by any *other* route — a restore, a
 * delete-all, an out-of-app edit — strands its thumbnails, and nothing ever
 * reaps them, so the directory only grows (Bug 43).
 *
 * This sweep enumerates the cache, parses the id and content hash off each
 * entry, and deletes those nothing will read again: the id names no
 * document-store link (refactor 4.17 Phase 11: a stored file is its link), the
 * hash is not that of the bytes the link holds now (the file was overwritten in
 * place), or there is no hash (a key written before 5.0.1).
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
  thumbnailContentHash,
} from '@/lib/files/thumbnail-utils';
import { getErrorMessage } from '@/lib/error-utils';

const moduleLogger = logger.child({ module: 'sweep-orphaned-thumbnails' });

export interface OrphanedThumbnailSweepResult {
  /** Total cache entries examined. */
  scanned: number;
  /** Entries deleted: the stored file was gone, or its bytes are no longer the ones pictured. */
  deleted: number;
  /** Entries whose name didn't match the canonical shape (skipped, not deleted). */
  unparseable: number;
}

/**
 * Sweep orphaned thumbnails: delete every cache entry whose id names no
 * document-store link, or whose content hash is not that link's. Never throws
 * for a delete — storage errors are logged and the sweep reports what it
 * managed; a failed link read leaves the whole cache alone.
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
  const entries = new Map<string, { linkId: string; contentHash: string | null }>();
  for (const key of keys) {
    const parsed = parseThumbnailStorageKey(key);
    if (!parsed) {
      result.unparseable += 1;
      moduleLogger.debug('Skipping unparseable thumbnail cache entry', { key });
      continue;
    }
    entries.set(key, parsed);
  }

  const uniqueLinkIds = Array.from(new Set(Array.from(entries.values(), (entry) => entry.linkId)));
  if (uniqueLinkIds.length === 0) {
    moduleLogger.debug('Orphaned-thumbnail sweep: no parseable entries', result);
    return result;
  }

  /** Each live link's current content hash, as a thumbnail key carries it. */
  let current: Map<string, string | null>;
  try {
    const links = await getRepositories().docMountFileLinks.findByIdsWithContentOrThrow(uniqueLinkIds);
    current = new Map(links.map((link) => [link.id, thumbnailContentHash(link.sha256)]));
  } catch (error) {
    moduleLogger.warn('Orphaned-thumbnail sweep: could not read the links; deleting nothing', {
      ids: uniqueLinkIds.length,
      error: getErrorMessage(error),
    });
    return result;
  }
  moduleLogger.debug('Orphaned-thumbnail sweep: links found for cached ids', {
    ids: uniqueLinkIds.length,
    live: current.size,
  });

  for (const [key, { linkId, contentHash }] of entries) {
    if (contentHash !== null && current.get(linkId) === contentHash) continue;
    moduleLogger.debug('Deleting a thumbnail nothing reads any more', {
      key,
      reason: !current.has(linkId) ? 'link gone' : contentHash === null ? 'key without a hash' : 'content changed',
    });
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
