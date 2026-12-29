/**
 * Photo link summary — reverse-index from an image's sha256 to every
 * `doc_mount_file_links` row that hard-links those bytes.
 *
 * An image is "hard-linkable" when it has been written into the mount-index
 * (kept into a character album, written to the Quilltap Uploads mount as a
 * chat attachment, etc.), and stays so when its store is moved out to a folder.
 * Two copies share a `doc_mount_files` row only when both are in the database,
 * or both on disk, and of one kind, so the links are asked for by the hash itself
 * (`docMountFileLinks.findBySha256`), which reaches every row.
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

import { readOr } from '@/lib/database/repositories/read-or';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { getRepositories } from '@/lib/repositories/factory';
import { parseKeptImageFrontmatter } from './keep-image-markdown';
import { albumPathTester } from './album-places';
import type { PhotoLinker, PhotoLinkSummary } from './photo-link-summary.types';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';

export type { PhotoLinker, PhotoLinkSummary } from './photo-link-summary.types';

const EMPTY_SUMMARY: PhotoLinkSummary = { count: 0, linkers: [] };

/**
 * Resolve every mount-index hard link for an image by its content hash, for
 * display: when the links cannot be read, the reason is logged and the summary
 * is empty. A caller that acts on "no album holds it" asks
 * {@link readPhotoLinkSummaryBySha256}.
 *
 * Returns `{ count: 0, linkers: [] }` when no store holds a link to these
 * bytes.
 */
export async function getPhotoLinkSummaryBySha256(
  sha256: string,
  repos: ReturnType<typeof getRepositories> = getRepositories()
): Promise<PhotoLinkSummary> {
  try {
    return await resolveLinkSummary(sha256, repos, { strict: false, onNoStore: async () => undefined });
  } catch (error) {
    logger.warn('[photo-link-summary] Failed to resolve link summary', {
      sha256,
      error: getErrorMessage(error),
    });
    return EMPTY_SUMMARY;
  }
}

/**
 * {@link getPhotoLinkSummaryBySha256} for a caller that decides by it (the
 * stale-chat sweep, before it deletes): the summary names every link, or this
 * throws. With `onlyIn` it names, and asks about, the links in that store alone.
 *
 * @throws when the links or their stores cannot be read, a store that holds
 *   one is there and its row does not validate, or the disk does not say where
 *   the album of a store kept in a folder is (`linkedAlbumFolder`)
 */
export async function readPhotoLinkSummaryBySha256(
  sha256: string,
  repos: ReturnType<typeof getRepositories> = getRepositories(),
  { onlyIn }: { onlyIn?: string } = {},
): Promise<PhotoLinkSummary> {
  return withStrictRepositoryFailures(() => resolveLinkSummary(sha256, repos, { strict: true, onlyIn, onNoStore: async (mountPointId) => {
    const existing = await repos.docMountPoints.findExistingIds([mountPointId]);
    if (existing?.has(mountPointId) === false) return;
    throw new Error(`Store ${mountPointId} holds the picture and could not be read`);
  } }));
}

/**
 * The links to these bytes. `onNoStore` is told of a link whose store was not
 * found; the link is then left out. `strict` is `albumPathTester`'s.
 */
async function resolveLinkSummary(
  sha256: string,
  repos: ReturnType<typeof getRepositories>,
  { strict, onlyIn, onNoStore }: { strict: boolean; onlyIn?: string; onNoStore: (mountPointId: string) => Promise<void> },
): Promise<PhotoLinkSummary> {
  if (!sha256) return EMPTY_SUMMARY;

  // By the hash and not by one content row: the same bytes have a row for each
  // place they are kept (on disk, in the database) and each kind.
  const links = (await repos.docMountFileLinks.findBySha256(sha256)).filter((link) => onlyIn === undefined || link.mountPointId === onlyIn);
  logger.debug('[photo-link-summary] Links to these bytes', {
    sha256,
    links: links.length,
    contentRows: new Set(links.map((link) => link.fileId)).size,
    strict,
    onlyIn,
  });
  if (links.length === 0) return EMPTY_SUMMARY;

  const mountPointCache = new Map<string, {
    name: string; storeType: 'character' | 'documents'; isInAlbum: (relativePath: string) => boolean;
  }>();

  const linkers: PhotoLinker[] = [];
  for (const link of links) {
    let mp = mountPointCache.get(link.mountPointId);
    if (!mp) {
      // For display, one damaged store costs its own link, also when the caller's scope is strict.
      const readStore = () => repos.docMountPoints.findById(link.mountPointId);
      const row = strict ? await readStore() : await readOr(null, readStore, 'a link in a store that cannot be read is left out');
      if (!row) {
        await onNoStore(link.mountPointId);
        continue;
      }
      mp = { name: row.name, storeType: row.storeType, isInAlbum: await albumPathTester(row, { strict }) };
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
}
