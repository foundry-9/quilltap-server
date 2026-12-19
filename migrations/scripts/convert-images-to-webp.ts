/**
 * Migration: Convert All Images to WebP
 *
 * Converts every non-WebP, non-SVG image in the instance's file storage to
 * WebP format. Updates the database record (storageKey, mimeType,
 * originalFilename, size, sha256) and deletes the old file only after
 * verifying the new WebP file exists on disk.
 *
 * Cached thumbnails for converted files are also cleaned up since they will
 * be regenerated on demand in WebP format (which they already were).
 *
 * What a conversion must not cost (#719):
 *   - An image sharp cannot decode (truncated, empty, mislabelled, over the
 *     pixel limit) is skipped with its row and bytes untouched. It used to
 *     fail the migration, which stopped every later start on the same file.
 *   - The target name is one nothing else holds: `cover.png` and `cover.jpg`
 *     in one folder become `cover.webp` and `cover (2).webp`, and an existing
 *     `cover.webp` is never written over. The one exception is a `.webp` no
 *     row holds whose bytes are the ones about to be written: what a run cut
 *     off before its row update left, which the retry takes back. A failure
 *     after the write and before the row update removes the new file.
 *   - Every frame of an animated image is kept, and a still image is turned
 *     upright by its EXIF orientation before the tag is dropped with the
 *     rest of the metadata.
 *
 * Migration ID: convert-images-to-webp-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import { reportProgress } from '../lib/progress';
import fs from 'fs';
import path from 'path';
import { createHash } from 'node:crypto';
import { getFilesDir } from '../../lib/paths';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  querySQLite,
  executeSQLite,
  sqliteTableExists,
} from '../lib/database-utils';

// ============================================================================
// Constants
// ============================================================================

/** WebP quality setting — matches the runtime conversion utility */
const WEBP_QUALITY = 90;

/** Common thumbnail sizes to clean up */
const COMMON_THUMBNAIL_SIZES = [120, 150, 300];

/** MIME types that should be converted to WebP */
const CONVERTIBLE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/gif',
  'image/avif',
]);

// ============================================================================
// Types
// ============================================================================

interface ImageFileRecord {
  id: string;
  storageKey: string;
  originalFilename: string;
  mimeType: string;
  size: number;
  sha256: string;
}

// ============================================================================
// Helpers
// ============================================================================

/**
 * Replace a file extension with .webp
 */
function replaceExtension(filename: string): string {
  const dotIndex = filename.lastIndexOf('.');
  if (dotIndex > 0) {
    return `${filename.slice(0, dotIndex)}.webp`;
  }
  return `${filename}.webp`;
}

/**
 * Convert a buffer to WebP using sharp.
 * Sharp is imported dynamically since it's a native module.
 *
 * An animated input keeps all its frames. A still one is rotated to its EXIF
 * orientation first, because the WebP carries no orientation tag.
 */
export async function convertBufferToWebP(buffer: Buffer): Promise<Buffer> {
  const sharp = (await import('sharp')).default;
  const metadata = await sharp(buffer, { animated: true }).metadata();
  if ((metadata.pages ?? 1) > 1) {
    return sharp(buffer, { animated: true })
      .webp({ quality: WEBP_QUALITY })
      .toBuffer();
  }
  return sharp(buffer)
    .rotate()
    .webp({ quality: WEBP_QUALITY })
    .toBuffer();
}

/** The sha256 of a file's bytes, hex. */
function sha256OfFile(fullPath: string): string {
  return createHash('sha256').update(new Uint8Array(fs.readFileSync(fullPath))).digest('hex');
}

/**
 * A storage key for the converted file that nothing else holds: not a file
 * on disk and not another row's key. `desired` itself when it is the row's
 * own key (a `.webp` name under a non-WebP MIME type is rewritten in place).
 */
export function pickFreeStorageKey(
  desired: string,
  ownKey: string,
  isTaken: (key: string) => boolean,
): string {
  if (desired === ownKey || !isTaken(desired)) return desired;
  const dotIndex = desired.lastIndexOf('.');
  const stem = desired.slice(0, dotIndex);
  const ext = desired.slice(dotIndex);
  for (let n = 2; n < 10_000; n++) {
    const candidate = `${stem} (${n})${ext}`;
    if (!isTaken(candidate)) return candidate;
  }
  throw new Error(`No free name for ${desired} after 10000 attempts`);
}

// ============================================================================
// Migration
// ============================================================================

export const convertImagesToWebPMigration: Migration = {
  id: 'convert-images-to-webp-v1',
  description: 'Convert all non-WebP, non-SVG images to WebP format',
  // First shipped in 4.2.0 (the label used to say 2.14.0, a release that never existed).
  introducedInVersion: '4.2.0',
  dependsOn: [
    'restructure-file-storage-v1',
    'restructure-file-storage-cleanup-v1',
  ],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    if (!sqliteTableExists('files')) return false;

    // Check if there are any convertible images
    const mimeList = Array.from(CONVERTIBLE_MIME_TYPES).map(m => `'${m}'`).join(',');
    const rows = querySQLite<{ count: number }>(
      `SELECT COUNT(*) as count FROM files WHERE mimeType IN (${mimeList})`
    );
    return rows.length > 0 && rows[0].count > 0;
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    let converted = 0;
    let skipped = 0;
    let undecodable = 0;
    let failed = 0;
    const errors: string[] = [];

    const filesDir = getFilesDir();

    // Query all convertible images
    const mimeList = Array.from(CONVERTIBLE_MIME_TYPES).map(m => `'${m}'`).join(',');
    const imageFiles = querySQLite<ImageFileRecord>(
      `SELECT id, storageKey, originalFilename, mimeType, size, sha256
       FROM files
       WHERE mimeType IN (${mimeList})
       ORDER BY size ASC`
    );

    logger.info('[WebP Migration] Found images to convert', {
      context: 'migrations.convert-images-to-webp',
      totalImages: imageFiles.length,
    });

    const keyHeldByAnotherRow = getSQLiteDatabase().prepare(
      'SELECT 1 FROM files WHERE storageKey = ? AND id != ? LIMIT 1'
    );

    let processed = 0;
    for (const file of imageFiles) {
      processed++;
      reportProgress(processed, imageFiles.length, 'images');
      // The .webp this iteration wrote, until the row points at it: a failure
      // in between removes it rather than leave it with no row.
      let writtenPath: string | null = null;
      try {
        // 1. Resolve the full path on disk
        if (!file.storageKey) {
          logger.warn('[WebP Migration] File has no storageKey, skipping', {
            fileId: file.id,
          });
          skipped++;
          continue;
        }

        const oldFullPath = path.join(filesDir, file.storageKey);

        // 2. Verify original file exists
        if (!fs.existsSync(oldFullPath)) {
          logger.warn('[WebP Migration] Original file not found on disk, skipping', {
            fileId: file.id,
            storageKey: file.storageKey,
          });
          skipped++;
          continue;
        }

        // 3. Read the original file
        const originalBuffer = fs.readFileSync(oldFullPath);

        // 4. Convert to WebP. An image that cannot be decoded is left as it
        // is: its row and bytes are untouched and the migration goes on.
        let webpBuffer: Buffer;
        try {
          webpBuffer = await convertBufferToWebP(originalBuffer);
        } catch (decodeError) {
          logger.warn('[WebP Migration] Image could not be decoded, leaving it as it is', {
            context: 'migrations.convert-images-to-webp',
            fileId: file.id,
            storageKey: file.storageKey,
            bytes: originalBuffer.length,
            error: decodeError instanceof Error ? decodeError.message : String(decodeError),
          });
          undecodable++;
          skipped++;
          continue;
        }

        // 5. Compute new hash, filename and storage key. The key is one no
        // other row holds, and no file on disk holds unless it is these very
        // bytes: a run cut off between writing the .webp and updating the row
        // left that file with no row, and the retry takes it back rather than
        // write `name (2).webp` beside it.
        const newSha256 = createHash('sha256').update(new Uint8Array(webpBuffer)).digest('hex');
        const newStorageKey = pickFreeStorageKey(
          replaceExtension(file.storageKey),
          file.storageKey,
          (key) => {
            if (keyHeldByAnotherRow.get(key, file.id) !== undefined) return true;
            const fullPath = path.join(filesDir, key);
            if (!fs.existsSync(fullPath)) return false;
            if (sha256OfFile(fullPath) === newSha256) {
              logger.debug('[WebP Migration] Reusing a .webp an earlier cut-off run left with no row', {
                context: 'migrations.convert-images-to-webp',
                fileId: file.id,
                storageKey: key,
              });
              return false;
            }
            return true;
          },
        );
        const newFilename = replaceExtension(file.originalFilename);
        const newFullPath = path.join(filesDir, newStorageKey);

        // 6. Ensure the target directory exists
        const targetDir = path.dirname(newFullPath);
        if (!fs.existsSync(targetDir)) {
          fs.mkdirSync(targetDir, { recursive: true });
        }

        // 7. Write the WebP file
        fs.writeFileSync(newFullPath, webpBuffer);
        if (newStorageKey !== file.storageKey) writtenPath = newFullPath;

        // 8. Verify the new file exists and has correct size
        if (!fs.existsSync(newFullPath)) {
          throw new Error('WebP file not found after write');
        }
        const stat = fs.statSync(newFullPath);
        if (stat.size !== webpBuffer.length) {
          throw new Error(`WebP file size mismatch: expected ${webpBuffer.length}, got ${stat.size}`);
        }

        // 9. Update the database record
        executeSQLite(
          `UPDATE files SET
            storageKey = ?,
            originalFilename = ?,
            mimeType = 'image/webp',
            size = ?,
            sha256 = ?
          WHERE id = ?`,
          [newStorageKey, newFilename, webpBuffer.length, newSha256, file.id]
        );
        writtenPath = null;

        // 10. Delete the old file (only if the storage key changed)
        if (newStorageKey !== file.storageKey && fs.existsSync(oldFullPath)) {
          fs.unlinkSync(oldFullPath);
        }

        // 11. Clean up cached thumbnails (they reference the old content hash)
        for (const size of COMMON_THUMBNAIL_SIZES) {
          const thumbKey = `_thumbnails/${file.id}_${size}.webp`;
          const thumbPath = path.join(filesDir, thumbKey);
          if (fs.existsSync(thumbPath)) {
            try {
              fs.unlinkSync(thumbPath);
            } catch {
              // Thumbnail cleanup is best-effort
            }
          }
        }

        converted++;
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        logger.error('[WebP Migration] Failed to convert image', {
          context: 'migrations.convert-images-to-webp',
          fileId: file.id,
          storageKey: file.storageKey,
          error: errorMessage,
        });
        errors.push(`${file.id}: ${errorMessage}`);
        failed++;
        if (writtenPath) {
          try {
            fs.unlinkSync(writtenPath);
            logger.debug('[WebP Migration] Removed the .webp written before the row update failed', {
              context: 'migrations.convert-images-to-webp',
              fileId: file.id,
              path: writtenPath,
            });
          } catch (unlinkError) {
            logger.warn('[WebP Migration] Could not remove the .webp written before the failure', {
              context: 'migrations.convert-images-to-webp',
              fileId: file.id,
              path: writtenPath,
              error: unlinkError instanceof Error ? unlinkError.message : String(unlinkError),
            });
          }
        }
      }
    }

    const durationMs = Date.now() - startTime;
    const success = failed === 0;

    const message =
      `Converted ${converted} images to WebP, skipped ${skipped}` +
      (undecodable > 0 ? ` (${undecodable} could not be decoded and were left as they are)` : '') +
      `, failed ${failed}`;
    logger.info('[WebP Migration] Complete', {
      context: 'migrations.convert-images-to-webp',
      converted,
      skipped,
      undecodable,
      failed,
      durationMs,
    });

    return {
      id: 'convert-images-to-webp-v1',
      success,
      itemsAffected: converted,
      message: failed > 0 ? `${message}. Errors: ${errors.slice(0, 5).join('; ')}` : message,
      error: failed > 0 ? `${failed} images failed to convert` : undefined,
      durationMs,
      timestamp: new Date().toISOString(),
    };
  },
};
