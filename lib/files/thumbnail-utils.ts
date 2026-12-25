/**
 * Thumbnail Generation Utilities
 *
 * Shared utility for generating, caching, and managing image thumbnails.
 * Centralizes thumbnail storage key generation and Sharp processing to
 * ensure consistent caching across the application.
 *
 * @module lib/files/thumbnail-utils
 */

import sharp from 'sharp';
import { createLogger } from '@/lib/logging/create-logger';
import { fileStorageManager } from '@/lib/file-storage/manager';
import { canResizeImage } from '@/lib/files/image-processing';
import { getErrorMessage } from '@/lib/error-utils';

const logger = createLogger('files:thumbnails');

// ============================================================================
// CONSTANTS
// ============================================================================

/** Default thumbnail size in pixels */
export const DEFAULT_THUMBNAIL_SIZE = 150;

/** Maximum allowed thumbnail size in pixels */
export const MAX_THUMBNAIL_SIZE = 300;

/** WebP quality for thumbnails (1-100) */
export const THUMBNAIL_QUALITY = 80;

/** Common thumbnail sizes to clean up on file deletion */
export const COMMON_THUMBNAIL_SIZES = [120, 150, 300];

// ============================================================================
// KEY BUILDING
// ============================================================================

/** The storage-key prefix (directory) every cached thumbnail lives under. */
export const THUMBNAIL_KEY_PREFIX = '_thumbnails';

/**
 * The part of a content's sha256 a thumbnail key carries (its first 16 hex
 * digits), or null when there is no usable hash. The one place it is cut, so
 * the key builder and the orphan sweep agree.
 */
export function thumbnailContentHash(sha256: string | null | undefined): string | null {
  return /^[0-9a-f]{16}/.exec(sha256?.toLowerCase() ?? '')?.[0] ?? null;
}

/**
 * Build the canonical storage key for a cached thumbnail.
 *
 * Format: `_thumbnails/{id}_{size}_{hash}.webp`, where `id` is a stored file's
 * link id and `hash` is {@link thumbnailContentHash} of its bytes. A link's
 * bytes can change in place (an overwriting upload, a sync, an edit on disk),
 * so the hash is what keeps an old picture's thumbnail from being served for
 * the new one. Null without a usable hash: such a thumbnail is not cached.
 *
 * This MUST be the single source of truth for thumbnail cache keys.
 * Both cache reads and cache writes must use this function.
 *
 * @param id - The stored file's link id
 * @param size - Thumbnail size in pixels
 * @param sha256 - The sha256 of the bytes the thumbnail is made from
 */
export function buildThumbnailStorageKey(id: string, size: number, sha256: string): string | null {
  const hash = thumbnailContentHash(sha256);
  return hash ? `${THUMBNAIL_KEY_PREFIX}/${id}_${size}_${hash}.webp` : null;
}

/**
 * Inverse of {@link buildThumbnailStorageKey}: pull the link id, size and
 * content hash back out of a thumbnail storage key. A key written before 5.0.1
 * (`_thumbnails/{uuid}_{size}.webp`) carries no hash and answers
 * `contentHash: null`; nothing reads those any more, and the sweep clears them.
 * Returns null for anything of neither shape, so the orphan sweep can skip
 * (rather than blindly delete) unexpected entries.
 */
export function parseThumbnailStorageKey(
  storageKey: string,
): { linkId: string; size: number; contentHash: string | null } | null {
  const match = /^_thumbnails\/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})_(\d+)(?:_([0-9a-f]{16}))?\.webp$/.exec(
    storageKey,
  );
  if (!match) return null;
  return { linkId: match[1], size: Number(match[2]), contentHash: match[3] ?? null };
}

// ============================================================================
// TYPE CHECKING
// ============================================================================

/**
 * Check if a file's MIME type supports thumbnail generation.
 */
export function canGenerateThumbnail(mimeType: string): boolean {
  return mimeType.startsWith('image/') && canResizeImage(mimeType);
}

// ============================================================================
// GENERATION
// ============================================================================

export interface ThumbnailResult {
  /** The generated thumbnail buffer */
  buffer: Buffer;
  /** Whether this was served from cache */
  fromCache: boolean;
}

/**
 * What a thumbnail is made from: the stored file's link id and the sha256 of
 * its bytes, which together it is cached under, and how to read the full-size
 * bytes on a cache miss.
 */
export interface ThumbnailSource {
  id: string;
  /** Empty when unknown: the thumbnail is then made afresh and not cached. */
  sha256: string;
  read(): Promise<Buffer>;
}

/**
 * Generate a thumbnail, using cache when available.
 *
 * 1. Checks if a cached thumbnail exists at the canonical storage key
 *    (`_thumbnails/<id>_<size>_<hash>.webp`), so a file whose bytes changed
 *    under the same id is a cache miss
 * 2. If cached, returns it immediately
 * 3. If not, reads the original, generates a thumbnail via Sharp,
 *    caches it at the canonical key, and returns it
 *
 * @param source - The id and content hash to cache under and the original's reader
 * @param size - Desired thumbnail size in pixels (width & height, cover fit)
 * @returns The thumbnail buffer and cache status
 * @throws If the original cannot be read or Sharp processing fails
 */
export async function generateThumbnail(
  source: ThumbnailSource,
  size: number = DEFAULT_THUMBNAIL_SIZE
): Promise<ThumbnailResult> {
  const clampedSize = Math.min(size, MAX_THUMBNAIL_SIZE);
  const thumbnailKey = buildThumbnailStorageKey(source.id, clampedSize, source.sha256);

  // Check cache
  const cached = thumbnailKey ? await fileStorageManager.readRaw(thumbnailKey) : null;
  if (cached) {
    logger.debug('Thumbnail served from cache', { id: source.id, size: clampedSize });
    return { buffer: cached, fromCache: true };
  }

  // Cache miss — generate
  const imageBuffer = await source.read();

  const thumbnailBuffer = await sharp(imageBuffer)
    .autoOrient()
    .resize(clampedSize, clampedSize, {
      fit: 'cover',
      position: 'center',
    })
    .webp({ quality: THUMBNAIL_QUALITY })
    .toBuffer();

  // Cache the thumbnail at the canonical key (fire-and-forget)
  if (thumbnailKey) {
    fileStorageManager.uploadRaw({
      storageKey: thumbnailKey,
      content: thumbnailBuffer,
      contentType: 'image/webp',
    }).catch((cacheError) => {
      logger.warn('Failed to cache thumbnail', {
        id: source.id,
        error: getErrorMessage(cacheError),
      });
    });
  }

  logger.debug('Thumbnail generated', { id: source.id, size: clampedSize, thumbnailKey });
  return { buffer: thumbnailBuffer, fromCache: false };
}

// ============================================================================
// CLEANUP
// ============================================================================

/**
 * Delete a stored file's cached thumbnails, by its link id and the sha256 of
 * its bytes, across all common sizes. Thumbnails left from bytes the link held
 * earlier are not looked for (that would list the whole cache on every
 * delete); the daily sweep takes them.
 *
 * Called during file deletion to clean up thumbnail cache entries. A size
 * never cached is no failure; a real failure is logged and does not throw.
 */
export async function cleanupThumbnails(linkId: string, sha256: string): Promise<void> {
  for (const size of COMMON_THUMBNAIL_SIZES) {
    const key = buildThumbnailStorageKey(linkId, size, sha256);
    if (!key) {
      logger.debug('No content hash, so no cached thumbnails to clean up', { linkId });
      return;
    }
    try {
      await fileStorageManager.deleteRaw(key);
    } catch (error) {
      logger.warn('Failed to remove a cached thumbnail', { linkId, size, error: getErrorMessage(error) });
    }
  }
  logger.debug('Cleaned up cached thumbnails', { linkId });
}
