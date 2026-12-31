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

import path from 'path';
import { z } from 'zod';
import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { refreshStatsInBackground } from '@/lib/mount-index/refresh-stats';
import { SceneStateSchema } from '@/lib/schemas/chat.types';
import { ensureFolderPath } from '@/lib/mount-index/folder-paths';
import { DatabaseStoreError } from '@/lib/mount-index/database-store-error';
import { emitDocumentWritten } from '@/lib/mount-index/db-store-events';
import { invalidateMountPoint } from '@/lib/mount-index/mount-chunk-cache';
import { enqueueEmbeddingJobsForMountPoint } from '@/lib/mount-index/embedding-scheduler';
import {
  buildKeptImageMarkdown,
  buildSlugAndFilename,
  sha256OfString,
  basenameOfRelativePath,
  type KeptImageAttributionRole,
} from './keep-image-markdown';
import { chunkAndInsertExtractedText } from './chunk-extracted-text';
import { albumPictureFor, runAlbumSave, withAlbumPath } from './album-picture';
import { albumPathTester } from './album-places';
import { readStoredFileBytes, resolveStoredFile } from '@/lib/files/stored-file-ref';
import { findStoredFilesBySha256, storedFileNameOf, storedMimeTypeOf } from '@/lib/files/stored-file-records';
import type { DocMountLinkMeta } from '@/lib/schemas/mount-index.types';
import { getErrorMessage } from '@/lib/error-utils';
import { isJobChild } from '@/lib/process/runtime';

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
  /**
   * Links the caller has already deleted, or moved out of the album, whose rows
   * are still as they were because its writes are applied later (a job's
   * buffered writes, #1100). They do not count as "already saved". Set by `saveImageToAlbumInParent` only.
   */
  leavingLinkIds?: readonly string[];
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
  /** The id the save was asked for (mirrors the input: a link id, or a retired `files.id` from text). */
  fileId: string;
  /** SHA-256 of the image binary. */
  sha256: string;
}

export type SaveImageErrorCode =
  | 'IMAGE_NOT_FOUND'
  | 'NOT_AN_IMAGE'
  | 'EMPTY_BYTES'
  | 'MOUNT_NOT_FOUND'
  /** The store has a file where the album's folder is to be (`photos`), so it can hold no album. */
  | 'NO_ROOM'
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

/**
 * The link the album already holds the picture by, or null.
 *
 * @throws when the store's links or the place of its album cannot be read: the
 *   picture would be saved a second time
 */
async function findExistingPhotosLink(
  mountPointId: string,
  hashes: readonly string[],
  leavingLinkIds: readonly string[]
): Promise<{ id: string; relativePath: string; createdAt: string } | null> {
  const repos = getRepositories();
  const [links, isInAlbum] = await withStrictRepositoryFailures(async () => [
    await repos.docMountFileLinks.findByMountPointId(mountPointId),
    await albumPathTester(await repos.docMountPoints.findById(mountPointId), { strict: true }),
  ] as const);
  const copies = links.filter(l => hashes.includes(l.sha256) && isInAlbum(l.relativePath));
  const collision = copies.find(l => !leavingLinkIds.includes(l.id));
  if (copies.length > 0 && !collision) {
    logger.debug('[saveImageToAlbum] The caller has already deleted or moved every copy out of the album; saving again', {
      mountPointId,
      leavingLinkIds: copies.map(l => l.id),
    });
  }
  if (!collision) return null;
  return {
    id: collision.id,
    relativePath: collision.relativePath,
    createdAt: collision.createdAt,
  };
}

/**
 * Where a save's provenance (category, generation record) comes from: the
 * link's own meta when it has some, else the meta of another link to the same
 * bytes, an IMAGE one first. Null when no link to these bytes has meta.
 */
async function findAlbumSaveProvenance(
  linkId: string,
  sha256: string,
  repos: ReturnType<typeof getRepositories>,
): Promise<DocMountLinkMeta | null> {
  const own = (await repos.docMountLinkMeta.findByLinkIds([linkId])).get(linkId);
  if (own) return own;
  const sisters = (await findStoredFilesBySha256(sha256, repos))
    .map((record) => record.meta)
    .filter((meta): meta is DocMountLinkMeta => !!meta);
  const sister = sisters.find((meta) => meta.category === 'IMAGE') ?? sisters[0] ?? null;
  logger.debug('[saveImageToAlbum] Link has no meta of its own; looked to other links to its bytes', {
    linkId,
    sisters: sisters.length,
    sisterLinkId: sister?.linkId ?? null,
  });
  return sister;
}

/**
 * Save an image into the `photos/` folder of any mount point.
 *
 * Parent only: a caller the job child can reach (`keep_image`) goes through
 * `saveImageToAlbumInParent` (`lib/background-jobs/album-save-bridge.ts`).
 *
 * Throws `SaveImageToAlbumError` for the expected failure modes
 * (missing image, missing mount, dedup collision, empty bytes, no room for the
 * album's folder), and `FileOpError` `CONFLICT` when the store is switched off
 * or being converted (`runAlbumSave`). The caller decides whether to surface
 * those as user-facing errors.
 */
export async function saveImageToAlbum(
  input: SaveImageToAlbumInput
): Promise<SaveImageToAlbumOutput> {
  // Refused before anything is buffered: the child would file the picture and
  // then fail for want of its link.
  if (isJobChild()) {
    throw new Error('saveImageToAlbum runs in the parent; the job child goes through saveImageToAlbumInParent');
  }
  const { mountPointId, fileId, caption = null, tags = [], chatId = null, attribution, leavingLinkIds = [] } = input;

  // `fileId` is a stored file's link id (what every writer binds from 4.17,
  // and what the Librarian attach announcement surfaces), or, from a model's
  // text, a retired `files.id` its alias still names. The provenance for the
  // new save is the link's meta (refactor 4.17 Phase 8 part 2: whether or not
  // a `files` row describes it); a link with no generation record of its own
  // (a copy filed where Quilltap wrote no meta) borrows it from another link
  // to the same bytes that has one, as the "sister row" by sha256 did.
  const repos = getRepositories();
  const resolved = await resolveStoredFile(fileId, repos, { fromText: input.idFromText === true });
  if (!resolved) {
    throw new SaveImageToAlbumError('IMAGE_NOT_FOUND', `Image not found: ${fileId}`);
  }
  const sourceLink = resolved.link;
  const provenance = await findAlbumSaveProvenance(resolved.linkId, sourceLink.sha256, repos);
  const mimeType = storedMimeTypeOf(sourceLink);
  logger.debug('[saveImageToAlbum] Resolved the picture to save', {
    fileId,
    linkId: resolved.linkId,
    via: resolved.via,
    provenanceFrom: provenance?.linkId ?? null,
    category: provenance?.category ?? null,
    mimeType,
  });
  if (provenance ? provenance.category !== 'IMAGE' : !mimeType.startsWith('image/')) {
    throw new SaveImageToAlbumError(
      'NOT_AN_IMAGE',
      `File ${fileId} is not an image (category=${provenance?.category ?? mimeType})`
    );
  }

  const mountPoint = await repos.docMountPoints.findById(mountPointId);
  if (!mountPoint) {
    throw new SaveImageToAlbumError('MOUNT_NOT_FOUND', `Mount point not found: ${mountPointId}`);
  }

  // Read the bytes first, then dedup on the hash of what the album will
  // really hold of them, and reuse that for both the re-save guard and the
  // link write.
  const stored = await readStoredFileBytes(sourceLink);
  if (!stored) {
    throw new SaveImageToAlbumError('EMPTY_BYTES', `Failed to read image bytes: ${fileId}`);
  }
  const buffer = stored.bytes;
  if (!buffer || buffer.length === 0) {
    throw new SaveImageToAlbumError('EMPTY_BYTES', `Image ${fileId} has empty bytes`);
  }
  const picture = await albumPictureFor(mountPointId, buffer, mimeType);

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
    generationPrompt: provenance?.generationPrompt ?? null,
    generationRevisedPrompt: provenance?.generationRevisedPrompt ?? null,
    generationModel: provenance?.generationModel ?? null,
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
    generationPrompt: provenance?.generationPrompt ?? null,
    mimeType,
    keptAt,
  });

  const { link } = await runAlbumSave(mountPointId, { door: 'photos.saveImageToAlbum' }, async () => {
    const collision = await findExistingPhotosLink(mountPointId, picture.knownHashes, leavingLinkIds);
    if (collision) {
      throw new SaveImageToAlbumError(
        'ALREADY_SAVED',
        `Image already saved to ${mountPoint.name} on ${collision.createdAt} as ${collision.relativePath}`,
        { existingRelativePath: collision.relativePath, existingCreatedAt: collision.createdAt }
      );
    }

    return withAlbumPath(mountPointId, filename, picture, async (requestedPath) => {
      const folderId = await ensureFolderPath(mountPointId, path.posix.dirname(requestedPath));
      return repos.docMountFileLinks.linkBlobContent({
        mountPointId,
        relativePath: requestedPath,
        fileName: basenameOfRelativePath(requestedPath),
        folderId,
        originalFileName: storedFileNameOf(sourceLink),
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
  }).catch((error: unknown): never => {
    // Said by every door in the store's words: a bare 409 would be read as "already in this album".
    if (!(error instanceof DatabaseStoreError && error.code === 'PATH_TAKEN')) throw error;
    logger.debug('[saveImageToAlbum] Refused: the store has a file where its album is to be', { mountPointId, error: error.message });
    throw new SaveImageToAlbumError('NO_ROOM', error.message);
  });
  // Where the picture really is, and the hash of the bytes really stored.
  const { relativePath, sha256 } = link;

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
      error: getErrorMessage(err),
    });
  });
  refreshStatsInBackground(repos, mountPointId, 'a picture saved to an album');

  logger.info('[saveImageToAlbum] saved', {
    sourceLinkId: resolved.linkId,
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
    fileId,
    sha256,
  };
}
