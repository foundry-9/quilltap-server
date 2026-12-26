/**
 * Photo link summary — reverse-index from an image's sha256 to every
 * `doc_mount_file_links` row that hard-links those bytes.
 *
 * An image is "hard-linkable" when it has been written into the mount-index
 * (kept into a character album, written to the Quilltap Uploads mount as a
 * chat attachment, etc.). All callers of the bridges go through
 * `linkBlobContent`, which dedupes by sha256, so any two writes of the same
 * image share a single `doc_mount_files` row and the link table tells us
 * everywhere it surfaces.
 *
 * The chat GET resolver attaches the result to each image in a message so
 * the UI can render link counts and a "linked by" list. Phase 1's
 * `keep_image` markdown carries the saver's identity in YAML frontmatter,
 * and that's the primary source of "linkedBy" — for non-kept links
 * (chat-upload, project store, avatars) we fall back to the mount point's
 * own name + storeType.
 *
 * @module photos/photo-link-summary
 */

import { getRepositories } from '@/lib/repositories/factory';
import { parseKeptImageFrontmatter } from './keep-image-markdown';
import { albumPathTester } from './album-places';
import type { PhotoLinker, PhotoLinkSummary } from './photo-link-summary.types';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';

export type { PhotoLinker, PhotoLinkSummary } from './photo-link-summary.types';

const EMPTY_SUMMARY: PhotoLinkSummary = { count: 0, linkers: [] };

/**
 * Resolve every mount-index hard link for an image by its content hash.
 *
 * Returns `{ count: 0, linkers: [] }` when no `doc_mount_files` row matches
 * the sha256 (the image has never been written to the mount-index).
 */
export async function getPhotoLinkSummaryBySha256(
  sha256: string,
  repos: ReturnType<typeof getRepositories> = getRepositories()
): Promise<PhotoLinkSummary> {
  if (!sha256) return EMPTY_SUMMARY;

  try {
    const file = await repos.docMountFiles.findBySha256(sha256);
    if (!file) return EMPTY_SUMMARY;

    const links = await repos.docMountFileLinks.findByFileId(file.id);
    if (links.length === 0) return EMPTY_SUMMARY;

    const mountPointCache = new Map<string, {
      name: string; storeType: 'character' | 'documents'; isInAlbum: (relativePath: string) => boolean;
    }>();

    const linkers: PhotoLinker[] = [];
    for (const link of links) {
      let mp = mountPointCache.get(link.mountPointId);
      if (!mp) {
        const row = await repos.docMountPoints.findById(link.mountPointId);
        if (!row) continue;
        mp = { name: row.name, storeType: row.storeType, isInAlbum: await albumPathTester(row) };
        mountPointCache.set(link.mountPointId, mp);
      }

      const frontmatter = parseKeptImageFrontmatter(link.extractedText ?? null);

      linkers.push({
        linkId: link.id,
        mountPointId: link.mountPointId,
        mountPointName: mp.name,
        mountStoreType: mp.storeType,
        relativePath: link.relativePath,
        isPhotoAlbum: mp.isInAlbum(link.relativePath),
        linkedAt: link.createdAt,
        linkedBy: frontmatter.linkedBy,
        linkedById: frontmatter.linkedById,
        caption: frontmatter.caption,
        tags: frontmatter.tags,
      });
    }

    return { count: linkers.length, linkers };
  } catch (error) {
    logger.warn('[photo-link-summary] Failed to resolve link summary', {
      sha256,
      error: getErrorMessage(error),
    });
    return EMPTY_SUMMARY;
  }
}
