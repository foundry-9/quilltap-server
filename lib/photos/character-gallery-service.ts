/**
 * Character photo gallery service.
 *
 * Phase 3 of the photo-albums work moves the Aurora gallery onto each
 * character's vault `photos/` folder. This service is the backend for
 * the new `GET / POST / DELETE /api/v1/characters/[id]/photos` REST
 * surface that the Aurora `EmbeddedPhotoGallery` consumes. It's the
 * per-character sibling of {@link saveToUserGallery} — same content-
 * addressed hard-link plumbing, same kept-image Markdown contract, just
 * scoped to a character vault instead of the global Uploads mount.
 *
 * The save path here writes a fresh upload directly into the vault
 * (no `files` row involved). The list path returns every
 * link in the vault's `photos/` folder. The remove path goes through
 * `deleteStoredFile`, the one delete door: what uses the photo is asked
 * first, and the last reference to the bytes drops the content row and its
 * blob.
 *
 * @module photos/character-gallery-service
 */

import path from 'path';
import { logger } from '@/lib/logger';
import { deleteStoredFile, type WatchRemoval } from '@/lib/files/delete-stored-file';
import type { FileAssociation } from '@/lib/files/get-file-associations';
import { getCharacterVaultStore } from '@/lib/file-storage/character-vault-bridge';
import { ensureFolderPath } from '@/lib/mount-index/folder-paths';
import { emitDocumentWritten } from '@/lib/mount-index/db-store-events';
import { invalidateMountPoint } from '@/lib/mount-index/mount-chunk-cache';
import { enqueueEmbeddingJobsForMountPoint } from '@/lib/mount-index/embedding-scheduler';
import type { getRepositories } from '@/lib/database/repositories';
import { readOr } from '@/lib/database/repositories/read-or';
import { refreshStatsInBackground } from '@/lib/mount-index/refresh-stats';
import {
  buildKeptImageMarkdown,
  buildSlugAndFilename,
  parseKeptImageFrontmatter,
  sha256OfString,
  basenameOfRelativePath,
} from './keep-image-markdown';
import { chunkAndInsertExtractedText } from './chunk-extracted-text';
import { albumPictureFor, findPhotoLinkerByHashes, runAlbumSave, withAlbumPath } from './album-picture';
import { isCharacterAlbumRelativePath } from './photos-paths';
import { getPhotoLinkSummaryBySha256, type PhotoLinkSummary } from './photo-link-summary';
import type { GenerationModeration } from '@/lib/schemas/mount-index.types';
import { withGenerationModeration } from './uncensored-images';
import { readStoredFileBytes } from '@/lib/files/stored-file-ref';
import { buildMountBlobUrl } from '@/lib/files/mount-file-url';
import { findStoredFilesByLinkIds, storedFileNameOf, storedMimeTypeOf } from '@/lib/files/stored-file-records';
import type { CharacterPhotoSavedResponse } from '@/lib/api/contract/responses/characters';
import { getErrorMessage } from '@/lib/error-utils';

export interface SaveToCharacterGalleryInput {
  characterId: string;
  /** Raw bytes of the uploaded image. */
  data: Buffer;
  /** Original filename (used for slug + storage hint). */
  filename: string;
  /** MIME type of the bytes (e.g. `image/png`). */
  mimeType: string;
  caption?: string | null;
  tags?: string[];
  repos: ReturnType<typeof getRepositories>;
}

/** Where a saved photo now lives; the photos route answers it as it is (`lib/api/contract/responses/characters.ts`). */
export type SaveToCharacterGalleryOutput = CharacterPhotoSavedResponse;

export interface CharacterGalleryEntry {
  /** doc_mount_file_links.id — pass to delete or set-as-avatar. */
  linkId: string;
  mountPointId: string;
  relativePath: string;
  fileName: string;
  /** mount-blob URL the UI uses as `<img src>`. */
  blobUrl: string;
  mimeType: string | null;
  sha256: string;
  fileSizeBytes: number;
  keptAt: string;
  caption: string | null;
  tags: string[];
  /** Reverse-index summary: every hard link to these bytes. */
  linkSummary: PhotoLinkSummary;
  /**
   * Set when an uncensored profile drew these bytes (`findUncensoredBadges`,
   * by sha256); null otherwise. Drives the gallery's Uncensored badge.
   */
  generationModeration?: GenerationModeration | null;
}

export interface ListCharacterGalleryInput {
  characterId: string;
  limit?: number;
  offset?: number;
  repos: ReturnType<typeof getRepositories>;
}

export interface ListCharacterGalleryOutput {
  entries: CharacterGalleryEntry[];
  total: number;
  hasMore: boolean;
}

const DEFAULT_LIMIT = 60;

/**
 * Hard-link a freshly-uploaded image into the character's vault `photos/`
 * folder. The bytes are written via {@link linkBlobContent}, deduped by
 * sha256; a re-upload of the same image into the same character's vault is
 * refused.
 */
export async function saveToCharacterGallery(
  input: SaveToCharacterGalleryInput
): Promise<SaveToCharacterGalleryOutput> {
  const { characterId, data, filename, mimeType, caption, tags, repos } = input;

  const character = await repos.characters.findByIdRaw(characterId);
  if (!character) {
    throw new Error(`Character not found: ${characterId}`);
  }

  const vault = await getCharacterVaultStore(characterId);
  if (!vault) {
    throw new Error(`Character ${characterId} has no linked database-backed vault`);
  }

  if (!data || data.length === 0) {
    throw new Error('Uploaded image is empty');
  }
  if (!mimeType.startsWith('image/')) {
    throw new Error(`Unsupported MIME type for character gallery: ${mimeType}`);
  }

  const picture = await albumPictureFor(vault.mountPointId, data, mimeType);

  const keptAt = new Date().toISOString();
  const markdown = buildKeptImageMarkdown({
    generationPrompt: null,
    generationRevisedPrompt: null,
    generationModel: null,
    sceneState: null,
    linkedByName: character.name,
    linkedById: character.id,
    linkedByRole: 'character',
    tags: tags ?? [],
    caption: caption ?? null,
    keptAt,
  });
  const extractedTextSha256 = sha256OfString(markdown);

  const { filename: slugFilename } = buildSlugAndFilename({
    caption: caption ?? null,
    generationPrompt: null,
    mimeType,
    keptAt,
  });
  // Prefer the uploader's filename when it carries the right extension;
  // otherwise fall back to the timestamped slug.
  const albumFilename = filename && filename.includes('.') ? sanitizeLeafName(filename) : slugFilename;

  const { link } = await runAlbumSave(vault.mountPointId, { door: 'photos.saveToCharacterGallery', allowDisabled: true }, async () => {
    // Re-upload guard: refuse a second copy of the same picture in this
    // character's photos/ folder.
    const existingInVault = await findPhotoLinkerByHashes(
      picture.knownHashes,
      vault.mountPointId,
      repos
    );
    if (existingInVault) {
      throw new Error(
        `Image already in ${character.name}'s photo album at ${existingInVault.relativePath}`
      );
    }

    return withAlbumPath(vault.mountPointId, albumFilename, picture, async (requestedPath) => {
      const folderId = await ensureFolderPath(vault.mountPointId, path.posix.dirname(requestedPath));
      return repos.docMountFileLinks.linkBlobContent({
        mountPointId: vault.mountPointId,
        relativePath: requestedPath,
        fileName: basenameOfRelativePath(requestedPath),
        folderId,
        originalFileName: filename || basenameOfRelativePath(requestedPath),
        originalMimeType: mimeType,
        storedMimeType: picture.storedMimeType,
        sha256: picture.sha256,
        data: picture.data,
        description: caption ?? '',
        extractedText: markdown,
        extractedTextSha256,
        extractionStatus: 'converted',
        createOnly: true,
      });
    });
  });
  // Where the picture really is, and the hash of the bytes really stored.
  const { relativePath, sha256 } = link;

  await chunkAndInsertExtractedText({
    linkId: link.id,
    mountPointId: vault.mountPointId,
    relativePath,
    extractedText: markdown,
    repos,
  });

  invalidateMountPoint(vault.mountPointId);
  emitDocumentWritten({ mountPointId: vault.mountPointId, relativePath });
  refreshStatsInBackground(repos, vault.mountPointId, "a picture saved to a character's album");
  enqueueEmbeddingJobsForMountPoint(vault.mountPointId).catch(err => {
    logger.warn('Failed to enqueue embedding after saveToCharacterGallery', {
      mountPointId: vault.mountPointId,
      error: getErrorMessage(err),
    });
  });

  logger.info('Saved image to character gallery', {
    characterId,
    sha256,
    linkId: link.id,
    mountPointId: vault.mountPointId,
    relativePath,
  });

  return {
    linkId: link.id,
    mountPointId: vault.mountPointId,
    relativePath,
    keptAt,
    sha256,
  };
}

/**
 * List every photo in a character's vault `photos/` folder, plus the
 * historic `images/avatar.webp` portrait when one exists so the gallery
 * always surfaces the character's current avatar even when it predates
 * the photos/ folder convention. Most-recent first.
 *
 * Avatar rolls (`images/history/`) are not part of the album — see
 * {@link listAvatarRolls} in `lib/photos/avatar-rolls-service.ts`.
 */
export async function listCharacterGallery(
  input: ListCharacterGalleryInput
): Promise<ListCharacterGalleryOutput> {
  const { characterId, limit, offset, repos } = input;

  const character = await repos.characters.findByIdRaw(characterId);
  if (!character) {
    throw new Error(`Character not found: ${characterId}`);
  }
  const vault = await getCharacterVaultStore(characterId);
  if (!vault) {
    return { entries: [], total: 0, hasMore: false };
  }

  const effectiveLimit = Math.max(1, Math.min(limit ?? DEFAULT_LIMIT, 200));
  const effectiveOffset = Math.max(0, offset ?? 0);

  const allLinks = await repos.docMountFileLinks.findByMountPointId(vault.mountPointId);
  // `isCharacterAlbumRelativePath` is the single source of album membership —
  // the character-detail `photos` figure counts through the same predicate, so
  // the grid and the count cannot disagree.
  const galleryLinks = allLinks.filter(l => isCharacterAlbumRelativePath(l.relativePath));

  const sortedLinks = galleryLinks
    .slice()
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  const total = sortedLinks.length;
  const page = sortedLinks.slice(effectiveOffset, effectiveOffset + effectiveLimit);

  const entries: CharacterGalleryEntry[] = [];
  for (const link of page) {
    const meta = parseKeptImageFrontmatter(link.extractedText ?? null);
    const linkSummary = await getPhotoLinkSummaryBySha256(link.sha256, repos);
    entries.push({
      linkId: link.id,
      mountPointId: vault.mountPointId,
      relativePath: link.relativePath,
      fileName: link.fileName,
      blobUrl: buildMountBlobUrl(vault.mountPointId, link.relativePath),
      mimeType: link.originalMimeType ?? null,
      sha256: link.sha256,
      fileSizeBytes: link.fileSizeBytes,
      keptAt: link.createdAt,
      caption: meta.caption ?? (link.description?.trim() ? link.description : null),
      tags: meta.tags,
      linkSummary,
    });
  }

  return {
    entries: await withGenerationModeration(repos, entries),
    total,
    hasMore: effectiveOffset + page.length < total,
  };
}

export interface RemoveFromCharacterGalleryInput {
  characterId: string;
  linkId: string;
  /**
   * Take the photo out of what uses it first (the portrait, a per-chat
   * override, a message it is attached to). Without it, a photo in use is
   * not removed and the answer carries `inUse`.
   */
  dissociate?: boolean;
  /** What closes the documents open on the picture (`DeleteStoredFileOptions.watchRemoval`). */
  watchRemoval?: WatchRemoval;
  repos: ReturnType<typeof getRepositories>;
}

/**
 * Remove a photo from a character's gallery, through `deleteStoredFile`
 * (refactor 4.17 file identity spec §5.8), the one delete door. A photo that
 * is the character's portrait (or is in `avatarOverrides`, or attached to a
 * message) is in use: without `dissociate` nothing is removed and `inUse`
 * names the uses; with it, those pointers are cleared before the link goes.
 * The bytes go only when no other link holds them.
 */
export async function removeFromCharacterGallery(
  input: RemoveFromCharacterGalleryInput
): Promise<{ deleted: boolean; fileGC: boolean; inUse?: FileAssociation }> {
  const { characterId, linkId, repos } = input;

  const character = await repos.characters.findByIdRaw(characterId);
  if (!character) {
    throw new Error(`Character not found: ${characterId}`);
  }

  const vault = await getCharacterVaultStore(characterId);
  if (!vault) {
    throw new Error(`Character ${characterId} has no linked database-backed vault`);
  }

  const link = await repos.docMountFileLinks.findByIdWithContent(linkId);
  if (!link || link.mountPointId !== vault.mountPointId) {
    return { deleted: false, fileGC: false };
  }

  const result = await deleteStoredFile(linkId, { dissociate: input.dissociate, watchRemoval: input.watchRemoval }, repos);
  if (result.status === 'in-use') {
    logger.debug('Character gallery photo in use; nothing removed', { characterId, linkId });
    return { deleted: false, fileGC: false, inUse: result.associations };
  }
  if (result.status === 'not-found') {
    return { deleted: false, fileGC: false };
  }
  const left = await readOr(null, () => repos.docMountFileLinks.count({ fileId: link.fileId }), 'the picture is out of the album; whether its bytes went is not claimed');
  const fileGC = left === 0;
  invalidateMountPoint(vault.mountPointId);

  logger.info('Removed image from character gallery', {
    characterId,
    linkId,
    relativePath: link.relativePath,
    fileGC,
    dissociated: result.dissociated,
  });

  return { deleted: true, fileGC };
}

export interface SaveFileToCharacterGalleryInput {
  characterId: string;
  /** The stored picture's link id (a generated preview, an upload). */
  linkId: string;
  caption?: string | null;
  tags?: string[];
  repos: ReturnType<typeof getRepositories>;
}

/**
 * Save a stored picture into a character's vault `photos/` folder. Reads the
 * link, its meta and its bytes (refactor 4.17 Phase 8 part 2: whether or not
 * a `files` row describes it) and delegates to {@link saveToCharacterGallery}.
 */
export async function saveFileToCharacterGallery(
  input: SaveFileToCharacterGalleryInput
): Promise<SaveToCharacterGalleryOutput> {
  const { characterId, linkId, caption, tags, repos } = input;

  const record = (await findStoredFilesByLinkIds([linkId], repos))[0];
  if (!record) {
    throw new Error(`Image not found: ${linkId}`);
  }
  const { link, meta } = record;
  const mimeType = storedMimeTypeOf(link);
  if (meta?.category !== 'IMAGE' && !mimeType.startsWith('image/')) {
    throw new Error(`File ${linkId} is not an image`);
  }

  const stored = await readStoredFileBytes(link);
  if (!stored || stored.bytes.length === 0) {
    throw new Error(`Image ${linkId} has empty bytes`);
  }
  logger.debug('Saving a stored picture to a character gallery', {
    characterId,
    linkId,
    mimeType,
    hasMeta: !!meta,
    sizeBytes: stored.bytes.length,
  });

  return saveToCharacterGallery({
    characterId,
    data: stored.bytes,
    filename: storedFileNameOf(link),
    mimeType,
    caption,
    tags,
    repos,
  });
}

export interface SaveLinkToCharacterGalleryInput {
  characterId: string;
  /** Existing doc_mount_file_links.id to hard-link into this character's vault. */
  sourceLinkId: string;
  caption?: string | null;
  tags?: string[];
  repos: ReturnType<typeof getRepositories>;
}

/**
 * Save an existing vault link (from any character or user gallery) into the
 * target character's vault `photos/` folder. Reads the bytes from the source
 * link (a blob, or an SVG kept as a document) and delegates to {@link saveToCharacterGallery}, which
 * dedup-guards against re-uploading into the same vault.
 *
 * This is the gallery-to-gallery path: photos live as
 * `doc_mount_file_links`, addressed by their link id.
 */
export async function saveLinkToCharacterGallery(
  input: SaveLinkToCharacterGalleryInput
): Promise<SaveToCharacterGalleryOutput> {
  const { characterId, sourceLinkId, caption, tags, repos } = input;

  const sourceLink = await repos.docMountFileLinks.findByIdWithContent(sourceLinkId);
  if (!sourceLink) {
    throw new Error(`Image link not found: ${sourceLinkId}`);
  }

  const mimeType = storedMimeTypeOf(sourceLink);
  if (!mimeType.startsWith('image/')) {
    throw new Error(`Link ${sourceLinkId} is not an image`);
  }

  const stored = await readStoredFileBytes(sourceLink);
  if (!stored || stored.bytes.length === 0) {
    throw new Error(`Image link ${sourceLinkId} has empty bytes`);
  }
  logger.debug('Saving a linked picture to a character gallery', {
    characterId,
    sourceLinkId,
    mimeType,
    sizeBytes: stored.bytes.length,
  });

  return saveToCharacterGallery({
    characterId,
    data: stored.bytes,
    filename: storedFileNameOf(sourceLink),
    mimeType,
    caption,
    tags,
    repos,
  });
}

const UNSAFE_LEAF_CHARS = /[\/\\:*?"<>|\x00-\x1f\x7f]/g;
function sanitizeLeafName(name: string): string {
  const basename = name.split(/[\\/]/).pop() ?? name;
  const cleaned = basename.replace(UNSAFE_LEAF_CHARS, '_').replace(/_{2,}/g, '_');
  return cleaned.replace(/^[_.]+/, '').replace(/[_.]+$/, '') || 'image';
}
