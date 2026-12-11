/**
 * Shared "save an image into a photo album" service.
 *
 * One service backs both the `keep_image` LLM tool and the Salon's
 * Save-Image toolbar button. Given any `doc_mount_point` id, an image-v2
 * file id, and an attribution (who is saving it), it:
 *
 *   - dedupes by sha256 within the target mount's `photos/` folder
 *   - reads the image bytes
 *   - builds the kept-image Markdown sidecar (prompt, scene snapshot, attribution)
 *   - hard-links the binary into `<mount>/photos/<ts>-<slug>.<ext>` via `linkBlobContent`
 *   - chunks the markdown for vault search
 *   - invalidates caches, emits events, enqueues embeddings
 *
 * Character-vault saves (`keep_image`) and ad-hoc UI saves (project album,
 * linked document store, Quilltap General) all flow through this single
 * codepath so the on-disk artifact is identical regardless of origin.
 *
 * @module photos/save-image-to-album
 */

import { extname } from 'node:path';
import { z } from 'zod';
import { logger } from '@/lib/logger';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user';
import { SceneStateSchema } from '@/lib/schemas/chat.types';
import { ensureFolderPath } from '@/lib/mount-index/folder-paths';
import { emitDocumentWritten } from '@/lib/mount-index/db-store-events';
import { invalidateMountPoint } from '@/lib/mount-index/mount-chunk-cache';
import { enqueueEmbeddingJobsForMountPoint } from '@/lib/mount-index/embedding-scheduler';
import { resolveUniqueRelativePath } from '@/lib/file-storage/bridge-path-helpers';
import {
  buildKeptImageMarkdown,
  buildSlugAndFilename,
  sha256OfString,
  basenameOfRelativePath,
  type KeptImageAttributionRole,
} from './keep-image-markdown';
import { chunkAndInsertExtractedText } from './chunk-extracted-text';
import { buildPhotosRelativePath, isPhotosRelativePath, PHOTOS_FOLDER } from './photos-paths';
import { findFileRowForId, resolveStoredFile } from '@/lib/files/stored-file-ref';

/**
 * The request body both Salon save-image routes accept — the message-scoped
 * one on the ribbon and the chat-scoped one on the gallery. One schema, so the
 * two doors onto {@link saveImageToAlbum} cannot drift.
 *
 * `fileId` is deliberately a plain string rather than a uuid: it may be a
 * `files.id` *or* a `doc_mount_file_links.id`, and the service resolves either.
 */
export const SaveImageRequestSchema = z.object({
  fileId: z.string().min(1, 'fileId is required'),
  mountPointId: z.string().min(1, 'mountPointId is required'),
  caption: z.string().optional(),
  tags: z.array(z.string()).optional(),
});

export type SaveImageRequest = z.infer<typeof SaveImageRequestSchema>;

export interface SaveImageAttribution {
  /** Display name of whoever is saving (character name, user persona name, or "Quilltap"). */
  name: string;
  /** Optional id matching `name` — characterId, participantId, userId, or null. */
  id: string | null;
  role: KeptImageAttributionRole;
}

export interface SaveImageToAlbumInput {
  /** Any `doc_mount_point` id — character vault, project store, Quilltap General, etc. */
  mountPointId: string;
  /** The picture to save: a stored file's link id, or a `files.id`. */
  fileId: string;
  /**
   * The id came from a model's text (`keep_image`'s `uuid`), which may quote
   * an id from old chat history (`resolveStoredFile`'s `fromText`).
   */
  idFromText?: boolean;
  caption?: string | null;
  tags?: string[];
  /** When provided, the chat's `sceneState` is snapshotted into the markdown sidecar. */
  chatId?: string | null;
  attribution: SaveImageAttribution;
}

export interface SaveImageToAlbumOutput {
  /** Mount-point display name where the photo now lives. */
  mountPointName: string;
  /** Final path inside that mount, e.g. "photos/2026-05-14T07-22-33.000Z-foo.webp". */
  relativePath: string;
  /** UUID of the new doc_mount_file_links row. */
  linkId: string;
  /** ISO timestamp of the save. */
  keptAt: string;
  /** Image-v2 FileEntry id that was saved (mirrors the input). */
  fileId: string;
  /** SHA-256 of the image binary. */
  sha256: string;
}

export type SaveImageErrorCode =
  | 'IMAGE_NOT_FOUND'
  | 'NOT_AN_IMAGE'
  | 'EMPTY_BYTES'
  | 'MOUNT_NOT_FOUND'
  | 'ALREADY_SAVED';

export class SaveImageToAlbumError extends Error {
  readonly code: SaveImageErrorCode;
  /** Existing relativePath when `code === 'ALREADY_SAVED'`. */
  readonly existingRelativePath?: string;
  /** Existing createdAt when `code === 'ALREADY_SAVED'`. */
  readonly existingCreatedAt?: string;
  constructor(code: SaveImageErrorCode, message: string, extras?: { existingRelativePath?: string; existingCreatedAt?: string }) {
    super(message);
    this.code = code;
    this.existingRelativePath = extras?.existingRelativePath;
    this.existingCreatedAt = extras?.existingCreatedAt;
  }
}

function inferImageMimeFromFilename(filename: string): string | null {
  const ext = extname(filename).toLowerCase();
  switch (ext) {
    case '.webp': return 'image/webp';
    case '.png': return 'image/png';
    case '.jpg':
    case '.jpeg': return 'image/jpeg';
    case '.gif': return 'image/gif';
    case '.avif': return 'image/avif';
    case '.svg': return 'image/svg+xml';
    default: return null;
  }
}

async function findExistingPhotosLinkBySha(
  mountPointId: string,
  sha256: string
): Promise<{ id: string; relativePath: string; createdAt: string } | null> {
  const repos = getRepositories();
  const links = await repos.docMountFileLinks.findByMountPointId(mountPointId);
  const collision = links.find(
    l => l.sha256 === sha256 && isPhotosRelativePath(l.relativePath)
  );
  if (!collision) return null;
  return {
    id: collision.id,
    relativePath: collision.relativePath,
    createdAt: collision.createdAt,
  };
}

/**
 * Save an image into the `photos/` folder of any mount point.
 *
 * Throws `SaveImageToAlbumError` for the expected failure modes
 * (missing image, missing mount, dedup collision, empty bytes). The
 * caller decides whether to surface those as user-facing errors.
 */
export async function saveImageToAlbum(
  input: SaveImageToAlbumInput
): Promise<SaveImageToAlbumOutput> {
  const { mountPointId, fileId, caption = null, tags = [], chatId = null, attribution } = input;

  // Lazy-import `lib/images.ts` so the photos module doesn't pull sharp/webp into
  // unrelated consumers' module load (mirrors the pattern in keep_image).
  const { readImageBuffer, ingestImageBuffer } = await import('@/lib/images');

  // `fileId` is a stored file's link id (what every writer binds from 4.17,
  // and what the Librarian attach announcement surfaces) or a `files.id`. The
  // `files` row that describes it — by its own id, or by the link it records
  // — carries the generation metadata for the new save. A link no row
  // records resolves to its bytes (`resolveStoredFile`) and to a row for the
  // same bytes by sha256; with none at all, the bytes are ingested so the
  // save can still proceed — we lose the original generation metadata, but
  // the photo itself survives.
  const reposEarly = getRepositories();
  // By its id, the link it records, or the link its alias names.
  let fileEntry = await findFileRowForId(fileId, reposEarly);
  if (!fileEntry) {
    const resolved = await resolveStoredFile(fileId, reposEarly, { fromText: input.idFromText === true });
    const sourceLink = resolved?.link ?? null;
    logger.debug('[saveImageToAlbum] Resolved a picture with no row of its own', {
      fileId,
      linkId: sourceLink?.id ?? null,
      via: resolved?.via ?? null,
    });
    if (sourceLink) {
      const sisters = await reposEarly.files.findBySha256(sourceLink.sha256);
      const sister = sisters.find(f => f.category === 'IMAGE') ?? sisters[0] ?? null;
      if (sister) {
        fileEntry = sister;
      } else {
        const bytes = await reposEarly.docMountBlobs.readDataByFileId(sourceLink.fileId);
        if (bytes && bytes.length > 0) {
          const mimeType = sourceLink.originalMimeType
            ?? inferImageMimeFromFilename(sourceLink.fileName)
            ?? 'application/octet-stream';
          fileEntry = await ingestImageBuffer({
            buffer: bytes,
            originalFilename: sourceLink.originalFileName ?? sourceLink.fileName,
            mimeType,
            userId: SINGLE_USER_ID,
          });
          logger.info('[saveImageToAlbum] synthesized FileEntry from mount-blob fallback', {
            linkId: sourceLink.id,
            mountFileId: sourceLink.fileId,
            sha256: sourceLink.sha256,
            mimeType,
            newFileEntryId: fileEntry.id,
          });
        }
      }
    }
  }
  if (!fileEntry) {
    throw new SaveImageToAlbumError('IMAGE_NOT_FOUND', `Image not found: ${fileId}`);
  }
  if (fileEntry.category !== 'IMAGE') {
    throw new SaveImageToAlbumError(
      'NOT_AN_IMAGE',
      `File ${fileId} is not an image (category=${fileEntry.category})`
    );
  }

  const repos = getRepositories();
  const mountPoint = await repos.docMountPoints.findById(mountPointId);
  if (!mountPoint) {
    throw new SaveImageToAlbumError('MOUNT_NOT_FOUND', `Mount point not found: ${mountPointId}`);
  }

  // Read the bytes first, then dedup on the hash of those actual bytes. The
  // FileEntry's sha256 is an upload-time *input* hash (computed before the
  // storage bridge's transcode); it can diverge from the stored bytes, so
  // keying the re-save guard off it would let duplicates slip through and
  // record a hash that won't match what we store. Hash the real bytes once
  // and reuse that value for both the guard and the link write.
  let buffer: Buffer;
  try {
    buffer = await readImageBuffer(fileEntry.id);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new SaveImageToAlbumError('EMPTY_BYTES', `Failed to read image bytes: ${msg}`);
  }
  if (!buffer || buffer.length === 0) {
    throw new SaveImageToAlbumError('EMPTY_BYTES', `Image ${fileId} has empty bytes`);
  }
  const sha256 = sha256OfBuffer(buffer);

  const collision = await findExistingPhotosLinkBySha(mountPointId, sha256);
  if (collision) {
    throw new SaveImageToAlbumError(
      'ALREADY_SAVED',
      `Image already saved to ${mountPoint.name} on ${collision.createdAt} as ${collision.relativePath}`,
      { existingRelativePath: collision.relativePath, existingCreatedAt: collision.createdAt }
    );
  }

  let parsedSceneState = null;
  let sceneStateMalformed = false;
  if (chatId) {
    const chat = await repos.chats.findById(chatId);
    const raw = chat?.sceneState;
    if (raw !== null && raw !== undefined) {
      const parseResult = SceneStateSchema.safeParse(raw);
      if (parseResult.success) {
        parsedSceneState = parseResult.data;
      } else {
        sceneStateMalformed = true;
        logger.warn('[saveImageToAlbum] sceneState failed schema validation; using placeholder', {
          chatId,
          error: parseResult.error.message,
        });
      }
    }
  }

  const keptAt = new Date().toISOString();
  const markdown = buildKeptImageMarkdown({
    generationPrompt: fileEntry.generationPrompt ?? null,
    generationRevisedPrompt: fileEntry.generationRevisedPrompt ?? null,
    generationModel: fileEntry.generationModel ?? null,
    sceneState: parsedSceneState,
    sceneStateMalformed,
    linkedByName: attribution.name,
    linkedById: attribution.id,
    linkedByRole: attribution.role,
    tags,
    caption,
    keptAt,
  });
  const extractedTextSha256 = sha256OfString(markdown);

  const { filename } = buildSlugAndFilename({
    caption,
    generationPrompt: fileEntry.generationPrompt ?? null,
    mimeType: fileEntry.mimeType,
    keptAt,
  });
  const desiredPath = buildPhotosRelativePath(filename);
  const relativePath = await resolveUniqueRelativePath(mountPointId, desiredPath);
  const folderId = await ensureFolderPath(mountPointId, PHOTOS_FOLDER);

  const { link } = await repos.docMountFileLinks.linkBlobContent({
    mountPointId,
    relativePath,
    fileName: basenameOfRelativePath(relativePath),
    folderId,
    originalFileName: fileEntry.originalFilename,
    originalMimeType: fileEntry.mimeType,
    storedMimeType: fileEntry.mimeType,
    sha256,
    data: buffer,
    description: caption ?? '',
    extractedText: markdown,
    extractedTextSha256,
    extractionStatus: 'converted',
  });

  await chunkAndInsertExtractedText({
    linkId: link.id,
    mountPointId,
    relativePath,
    extractedText: markdown,
    repos,
  });

  invalidateMountPoint(mountPointId);
  emitDocumentWritten({ mountPointId, relativePath });
  enqueueEmbeddingJobsForMountPoint(mountPointId).catch(err => {
    logger.warn('[saveImageToAlbum] failed to enqueue embedding jobs', {
      mountPointId,
      error: err instanceof Error ? err.message : String(err),
    });
  });
  repos.docMountPoints.refreshStats(mountPointId).catch(() => { /* best-effort */ });

  logger.info('[saveImageToAlbum] saved', {
    fileEntryId: fileEntry.id,
    sha256,
    linkId: link.id,
    mountPointId,
    mountPointName: mountPoint.name,
    relativePath,
    role: attribution.role,
    attributionId: attribution.id,
  });

  return {
    mountPointName: mountPoint.name,
    relativePath,
    linkId: link.id,
    keptAt,
    fileId: fileEntry.id,
    sha256,
  };
}
