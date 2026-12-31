/**
 * Image utility functions for handling uploads, URL imports, and image processing
 * Version 2: Uses repository pattern for metadata storage and file storage manager for file storage
 */

import { storeTakesWrites } from '@/lib/mount-index/store-write-guard';
import { extname } from 'node:path';
import { getRepositories } from './repositories/factory';
import { writeUserUploadToMountStore } from './file-storage/user-uploads-bridge';
import { linkMetaFromFileRow } from './files/link-meta-from-row';
import { findStoredFilesByLinkIds, findStoredFilesBySha256, storedFileNameOf, storedMimeTypeOf, type StoredFileRecord } from './files/stored-file-records';
import type { FileSource, FileCategory } from './schemas/types';
import { logger } from './logger';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import { getInheritedTags, mergeTags } from './files/tag-inheritance';
import { ACCEPTED_IMAGE_FORMATS, isAcceptedImageType } from './files/accepted-image-types';
import { convertToWebP } from './files/webp-conversion';
import { safeFetch, SafeFetchError } from '@/lib/net/safe-fetch';
import { storedFileUrl } from '@/lib/files/stored-file-ref';
import { getErrorMessage } from '@/lib/error-utils';

export interface ImageUploadResult {
  id: string;
  filename: string;
  filepath: string;
  mimeType: string;
  size: number;
  width?: number;
  height?: number;
  url?: string;
  sha256: string;
}

/**
 * Maximum file size in bytes (10 MB)
 */
const MAX_FILE_SIZE = 10 * 1024 * 1024;

/**
 * A picture the caller gave that cannot be taken: the wrong type, too large,
 * or an address that did not answer with one. Its message is written for the
 * person who gave it, so a route answers it as a 400. A failure to store the
 * picture is never one of these; that stays a plain error.
 */
export class ImageRefusedError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ImageRefusedError';
  }
}

/**
 * Get image dimensions from buffer using sharp
 */
async function getImageDimensions(buffer: Buffer, _mimeType: string): Promise<{ width?: number; height?: number }> {
  try {
    const sharp = (await import('sharp')).default;
    const metadata = await sharp(buffer).metadata();
    return { width: metadata.width, height: metadata.height };
  } catch (error) {
    return { width: undefined, height: undefined };
  }
}

/**
 * An upload result for a stored file, addressed by its link (refactor 4.17,
 * Phase 3): the link and its meta are its only record from Phase 8 part 2.
 */
function uploadResultOf(record: StoredFileRecord, extra: { url?: string } = {}): ImageUploadResult {
  const { link, meta } = record;
  logger.debug('Image upload addressed by its link', { linkId: record.linkId });
  return {
    id: record.linkId,
    filename: storedFileNameOf(link),
    filepath: storedFileUrl(record.linkId),
    mimeType: storedMimeTypeOf(link),
    size: link.fileSizeBytes,
    width: meta?.width || undefined,
    height: meta?.height || undefined,
    ...(extra.url ? { url: extra.url } : {}),
    sha256: link.sha256,
  };
}

interface CreateFileParams {
  buffer: Buffer;
  originalFilename: string;
  mimeType: string;
  source: FileSource;
  category: FileCategory;
  userId: string;
  linkedTo?: string[];
  tags?: string[];
  width?: number;
  height?: number;
  generationPrompt?: string;
  generationModel?: string;
  generationRevisedPrompt?: string;
  description?: string;
}

/**
 * Store an image: its bytes in Quilltap Uploads `images/`, its meta and
 * subjects beside the link (refactor 4.17 Phase 7), and no `files` row (Phase
 * 8 part 2). The same bytes already stored with meta anywhere (what a `files`
 * row recorded before) are reused instead: the existing stored file gains the
 * new subjects.
 */
async function createFile(params: CreateFileParams): Promise<StoredFileRecord> {
  const {
    source,
    category,
    linkedTo = [],
    tags = [],
    generationPrompt,
    generationModel,
    generationRevisedPrompt,
    description,
  } = params;

  let { buffer, originalFilename, mimeType, width, height } = params;

  const repos = getRepositories();

  // Auto-convert raster images to WebP (SVGs pass through unchanged)
  if (mimeType.startsWith('image/') && mimeType !== 'image/svg+xml') {
    const converted = await convertToWebP(buffer, mimeType, originalFilename);
    if (converted.wasConverted) {
      buffer = converted.buffer;
      mimeType = converted.mimeType;
      originalFilename = converted.filename;
      // The size recorded is the stored picture's: a photograph the
      // conversion turned upright has its sides the other way round.
      width = converted.width ?? width;
      height = converted.height ?? height;
    }
  }

  const sha256 = sha256OfBuffer(buffer);

  // Check for a duplicate by hash: the same bytes already stored (a live
  // link, so its bytes exist) with meta, the record a `files` row was before
  // Phase 8 part 2. A link with no meta (a document, a store-browser upload)
  // never counted, and still does not.
  let existing: StoredFileRecord | null = null;
  for (const record of await findStoredFilesBySha256(sha256, repos)) {
    // One whose store takes no write cannot be filed for anything more; a copy of its own is stored then.
    if (!record.meta || (linkedTo.length > 0 && !(await storeTakesWrites(record.link.mountPointId, 'images.reuse')))) continue;
    existing = record;
    break;
  }
  if (existing) {
    const added = linkedTo.length > 0 ? await repos.docMountLinkMeta.addSubjects(existing.linkId, linkedTo) : 0;
    logger.debug('Image upload reuses a stored file with the same bytes', {
      linkId: existing.linkId,
      sha256,
      subjectsAdded: added,
    });
    return existing;
  }

  // This module covers paste/drag-drop image uploads and URL imports — neither
  // ever carries a projectId, so route directly into the Quilltap Uploads
  // mount under images/ rather than the catch-all _general/.
  // Inherit tags from linked entities and merge with any explicitly provided tags
  const inheritedTags = await getInheritedTags(linkedTo);
  const finalTags = mergeTags(tags, inheritedTags);
  // The image's record is its link's meta and its subjects, written beside
  // the link in the parent; a description is the link's caption (§5.5).
  const written = await writeUserUploadToMountStore({
    filename: originalFilename,
    content: buffer,
    contentType: mimeType,
    subfolder: 'images',
    ...(description ? { description } : {}),
    ...linkMetaFromFileRow({
      width: width || null,
      height: height || null,
      linkedTo,
      source,
      category,
      generationPrompt: generationPrompt || null,
      generationModel: generationModel || null,
      generationRevisedPrompt: generationRevisedPrompt || null,
      tags: finalTags,
    }),
  });
  const [record] = await findStoredFilesByLinkIds([written.linkId], repos);
  if (!record) {
    throw new Error(`Stored image ${originalFilename} has no link after its write`);
  }
  logger.debug('Image stored with its meta; no file row', {
    linkId: written.linkId,
    storedMimeType: written.storedMimeType,
    sizeBytes: written.sizeBytes,
    subjects: linkedTo.length,
  });
  return record;
}

/**
 * Validate image file. Throws `ImageRefusedError` for a type or size not taken.
 */
export function validateImageFile(file: File): void {
  if (!isAcceptedImageType(file.type)) {
    logger.debug('Image upload refused: type not taken', { mimeType: file.type, sizeBytes: file.size });
    throw new ImageRefusedError(`Invalid file type. Choose a ${ACCEPTED_IMAGE_FORMATS} picture.`);
  }

  if (file.size > MAX_FILE_SIZE) {
    logger.debug('Image upload refused: too large', { mimeType: file.type, sizeBytes: file.size });
    throw new ImageRefusedError(`File size exceeds maximum allowed size of ${MAX_FILE_SIZE / 1024 / 1024} MB`);
  }
}

/**
 * Upload an image file to the server
 */
export async function uploadImage(file: File, userId: string, linkedTo: string[] = []): Promise<ImageUploadResult> {
  validateImageFile(file);

  const bytes = await file.arrayBuffer();
  const buffer = Buffer.from(bytes);

  // Get image dimensions
  const dimensions = await getImageDimensions(buffer, file.type);

  // Store it (or reuse the same bytes stored before)
  const stored = await createFile({
    buffer,
    originalFilename: file.name,
    mimeType: file.type,
    source: 'UPLOADED',
    category: 'IMAGE',
    userId,
    linkedTo,
    ...dimensions,
  });

  return uploadResultOf(stored);
}

/**
 * Import an image from a URL. Throws `ImageRefusedError` when the address does
 * not answer with a picture that can be taken.
 */
export async function importImageFromUrl(url: string, userId: string, linkedTo: string[] = []): Promise<ImageUploadResult> {
  // Fetch the image (public destinations only, body capped at the upload limit)
  let response;
  try {
    response = await safeFetch(url, { maxBytes: MAX_FILE_SIZE, timeoutMs: 30_000 });
  } catch (err) {
    if (err instanceof SafeFetchError && err.code === 'TOO_LARGE') {
      throw new ImageRefusedError(`Image size exceeds maximum allowed size of ${MAX_FILE_SIZE / 1024 / 1024} MB`, { cause: err });
    }
    throw new ImageRefusedError(`Failed to fetch image from URL: ${getErrorMessage(err)}`, { cause: err });
  }

  if (!response.ok) {
    // Many servers send no reason phrase, so the status number always goes with it.
    throw new ImageRefusedError(`Failed to fetch image from URL: ${`${response.status} ${response.statusText}`.trim()}`);
  }

  const contentType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();

  if (!isAcceptedImageType(contentType)) {
    logger.debug('Image import refused: type not taken', { contentType });
    throw new ImageRefusedError(`That address did not answer with a picture Quilltap can use. It must be a ${ACCEPTED_IMAGE_FORMATS}.`);
  }

  const buffer = response.body;

  // Get image dimensions
  const dimensions = await getImageDimensions(buffer, contentType);

  // Determine original filename from URL
  const urlPath = new URL(url).pathname;
  const urlFilename = urlPath.split('/').pop() || 'imported-image';
  const ext = contentType.split('/')[1] || 'jpg';
  const originalFilename = urlFilename.includes('.') ? urlFilename : `${urlFilename}.${ext}`;

  // Store it (or reuse the same bytes stored before)
  const stored = await createFile({
    buffer,
    originalFilename,
    mimeType: contentType,
    source: 'IMPORTED',
    category: 'IMAGE',
    userId,
    linkedTo,
    description: `Imported from ${url}`,
    ...dimensions,
  });

  return uploadResultOf(stored, { url });
}
