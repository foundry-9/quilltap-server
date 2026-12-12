/**
 * Image utility functions for handling uploads, URL imports, and image processing
 * Version 2: Uses repository pattern for metadata storage and file storage manager for file storage
 */

import { extname } from 'node:path';
import { getRepositories } from './repositories/factory';
import { fileStorageManager } from './file-storage/manager';
import { writeUserUploadToMountStore } from './file-storage/user-uploads-bridge';
import { linkMetaFromFileRow } from './files/link-meta-from-row';
import { addSubjectsForFileRow } from './files/row-link-meta';
import type { FileEntry, FileSource, FileCategory } from './schemas/types';
import { logger } from './logger';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import { getInheritedTags, mergeTags } from './files/tag-inheritance';
import { convertToWebP } from './files/webp-conversion';
import { safeFetch, SafeFetchError } from '@/lib/net/safe-fetch';
import { linkIdForFileRow, storedFileUrl } from '@/lib/files/stored-file-ref';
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
 * Allowed image MIME types
 */
const ALLOWED_IMAGE_TYPES = [
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/svg+xml',
];

/**
 * Maximum file size in bytes (10 MB)
 */
const MAX_FILE_SIZE = 10 * 1024 * 1024;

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
 * An upload result for a row, addressed by the stored file's link (refactor
 * 4.17, Phase 3): the link its row records, or for an older deduplicated row
 * the link holding its bytes. The row's own id only when no link holds them.
 */
async function uploadResultOf(fileEntry: FileEntry, extra: { url?: string } = {}): Promise<ImageUploadResult> {
  const linkId = await linkIdForFileRow(fileEntry, getRepositories());
  const id = linkId ?? fileEntry.id;
  logger.debug('Image upload addressed by its link', { fileId: fileEntry.id, linkId });
  return {
    id,
    filename: fileEntry.originalFilename,
    filepath: storedFileUrl(id),
    mimeType: fileEntry.mimeType,
    size: fileEntry.size,
    width: fileEntry.width || undefined,
    height: fileEntry.height || undefined,
    ...(extra.url ? { url: extra.url } : {}),
    sha256: fileEntry.sha256,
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
 * Create a new file - stores bytes to S3 and metadata to repository
 */
async function createFile(params: CreateFileParams): Promise<FileEntry> {
  const {
    source,
    category,
    linkedTo = [],
    tags = [],
    width,
    height,
    generationPrompt,
    generationModel,
    generationRevisedPrompt,
    description,
  } = params;

  let { buffer, originalFilename, mimeType } = params;

  const repos = getRepositories();

  // Auto-convert raster images to WebP (SVGs pass through unchanged)
  if (mimeType.startsWith('image/') && mimeType !== 'image/svg+xml') {
    const converted = await convertToWebP(buffer, mimeType, originalFilename);
    if (converted.wasConverted) {
      buffer = converted.buffer;
      mimeType = converted.mimeType;
      originalFilename = converted.filename;
    }
  }

  const sha256 = sha256OfBuffer(buffer);

  // Check for duplicate by hash
  const existingFiles = await repos.files.findBySha256(sha256);
  if (existingFiles.length > 0) {
    const existing = existingFiles[0];

    // Verify the actual file bytes still exist in storage before returning the cached entry
    let fileExists = false;
    try {
      fileExists = await fileStorageManager.fileExists(existing);
    } catch {
    }

    if (fileExists) {
      // File already exists, just update the linkedTo array if needed
      const updatedLinkedTo = Array.from(new Set([...existing.linkedTo, ...linkedTo]));
      if (updatedLinkedTo.length > existing.linkedTo.length) {
        // The same ids as subjects of the row's link (refactor 4.17 Phase 7).
        await addSubjectsForFileRow(existing, linkedTo, repos);
        const updated = await repos.files.update(existing.id, { linkedTo: updatedLinkedTo });
        if (updated) {
          return updated;
        }
      }
      return existing;
    } else {
      // File bytes are missing - delete the orphaned metadata and proceed with fresh upload
      logger.info('Cleaning up orphaned file metadata before re-upload', { fileId: existing.id, sha256 });
      await repos.files.delete(existing.id);
    }
  }

  // Generate a new file ID
  const fileId = crypto.randomUUID();

  // This module covers paste/drag-drop image uploads and URL imports — neither
  // ever carries a projectId, so route directly into the Quilltap Uploads
  // mount under images/ rather than the catch-all _general/.
  // Inherit tags from linked entities and merge with any explicitly provided tags
  const inheritedTags = await getInheritedTags(linkedTo);
  const finalTags = mergeTags(tags, inheritedTags);
  // What the row records beside its storage fields is also the link's meta,
  // and its `linkedTo` the link's subjects: written beside the link in the
  // parent (refactor 4.17 Phase 7).
  const rowFields = {
    width: width || null,
    height: height || null,
    linkedTo,
    source,
    category,
    generationPrompt: generationPrompt || null,
    generationModel: generationModel || null,
    generationRevisedPrompt: generationRevisedPrompt || null,
    description: description || null,
    tags: finalTags,
  };
  const written = await writeUserUploadToMountStore({
    filename: originalFilename,
    content: buffer,
    contentType: mimeType,
    subfolder: 'images',
    ...linkMetaFromFileRow(rowFields),
  });
  // Create metadata in repository. The bridge may transcode bitmap uploads
  // to WebP; record the stored mime/size, not the input — vision providers
  // reject "media_type X but bytes are Y" mismatches.
  // IMPORTANT: Pass the fileId to ensure metadata matches storage path
  const fileEntry = await repos.files.create({
    sha256,
    originalFilename,
    mimeType: written.storedMimeType,
    size: written.sizeBytes,
    ...rowFields,
    storageKey: written.storageKey,
    mountLinkId: written.linkId,
  }, { id: fileId });
  return fileEntry;
}

/**
 * Read a file as buffer from storage
 */
async function readFile(fileId: string): Promise<Buffer> {
  const repos = getRepositories();
  const entry = await repos.files.findById(fileId);

  if (!entry) {
    throw new Error(`File not found: ${fileId}`);
  }

  if (!entry.storageKey) {
    throw new Error(`File ${fileId} has no storage key - file may need migration`);
  }

  // Download from storage
  const buffer = await fileStorageManager.downloadFile(entry);
  return buffer;
}

/**
 * Find a file entry by ID
 */
async function findFileById(fileId: string): Promise<FileEntry | null> {
  const repos = getRepositories();
  return await repos.files.findById(fileId);
}

/**
 * Validate image file
 */
export function validateImageFile(file: File): void {
  if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
    throw new Error(`Invalid file type. Allowed types: ${ALLOWED_IMAGE_TYPES.join(', ')}`);
  }

  if (file.size > MAX_FILE_SIZE) {
    throw new Error(`File size exceeds maximum allowed size of ${MAX_FILE_SIZE / 1024 / 1024} MB`);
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

  // Create file entry
  const fileEntry = await createFile({
    buffer,
    originalFilename: file.name,
    mimeType: file.type,
    source: 'UPLOADED',
    category: 'IMAGE',
    userId,
    linkedTo,
    ...dimensions,
  });

  return uploadResultOf(fileEntry);
}

/**
 * Import an image from a URL
 */
export async function importImageFromUrl(url: string, userId: string, linkedTo: string[] = []): Promise<ImageUploadResult> {
  // Fetch the image (public destinations only, body capped at the upload limit)
  let response;
  try {
    response = await safeFetch(url, { maxBytes: MAX_FILE_SIZE, timeoutMs: 30_000 });
  } catch (err) {
    if (err instanceof SafeFetchError && err.code === 'TOO_LARGE') {
      throw new Error(`Image size exceeds maximum allowed size of ${MAX_FILE_SIZE / 1024 / 1024} MB`);
    }
    throw new Error(`Failed to fetch image from URL: ${getErrorMessage(err)}`);
  }

  if (!response.ok) {
    throw new Error(`Failed to fetch image from URL: ${response.statusText}`);
  }

  const contentType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();

  if (!ALLOWED_IMAGE_TYPES.includes(contentType)) {
    throw new Error(`Invalid image type from URL. Allowed types: ${ALLOWED_IMAGE_TYPES.join(', ')}`);
  }

  const buffer = response.body;

  // Get image dimensions
  const dimensions = await getImageDimensions(buffer, contentType);

  // Determine original filename from URL
  const urlPath = new URL(url).pathname;
  const urlFilename = urlPath.split('/').pop() || 'imported-image';
  const ext = contentType.split('/')[1] || 'jpg';
  const originalFilename = urlFilename.includes('.') ? urlFilename : `${urlFilename}.${ext}`;

  // Create file entry
  const fileEntry = await createFile({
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

  return uploadResultOf(fileEntry, { url });
}

/**
 * Ingest an in-memory image buffer as a FileEntry. Used by recovery paths that
 * have raw bytes from a source other than this module (e.g. a mount-file blob whose
 * original sister row from this module was reaped) and need a synthesized FileEntry to
 * carry on with downstream flows.
 */
export async function ingestImageBuffer(params: {
  buffer: Buffer;
  originalFilename: string;
  mimeType: string;
  userId: string;
  linkedTo?: string[];
  source?: FileSource;
  description?: string;
}): Promise<FileEntry> {
  const dimensions = await getImageDimensions(params.buffer, params.mimeType);
  return createFile({
    buffer: params.buffer,
    originalFilename: params.originalFilename,
    mimeType: params.mimeType,
    source: params.source ?? 'IMPORTED',
    category: 'IMAGE',
    userId: params.userId,
    linkedTo: params.linkedTo ?? [],
    description: params.description,
    ...dimensions,
  });
}

/**
 * Get image file entry by ID
 */
export async function getImageById(fileId: string): Promise<FileEntry | null> {
  return await findFileById(fileId);
}

/**
 * Read image file as buffer
 */
export async function readImageBuffer(fileId: string): Promise<Buffer> {
  return await readFile(fileId);
}
