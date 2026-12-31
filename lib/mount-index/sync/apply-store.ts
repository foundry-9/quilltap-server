/**
 * The store half of the applier.
 *
 * Every write here goes through an existing chokepoint — `linkDocumentContent`
 * / `linkBlobContent`, `ensureFolderRows`, `deleteDatabaseFolder`,
 * `deleteWithGC`, `writeCaption` — and the sync issues no SQL of its own.
 * That is what buys it the store's own post-write behaviour for free: folder
 * rows, hard-link fan-out, the re-chunk pass, and the debounced embedding
 * scheduler all run exactly as they do for any other write, because they *are*
 * the same write.
 *
 * Two deliberate departures from a Scriptorium upload:
 *
 *   - **No transcoding.** `storeMountFile` turns a bitmap into WebP and renames
 *     it; a `.png` pushed from disk must stay a `.png` with the same sha, or
 *     the two sides never converge. The blob writer normalizes images unless
 *     told not to, so the write here says so (`normalizeImages: false`): a
 *     mirror is the byte-fidelity case that switch exists for. The blob route
 *     serves `storedMimeType` as it finds it and the LLM transport shrinker
 *     decodes anything `sharp` can, so nothing downstream minds. For the same
 *     reason a text file that is not valid UTF-8 is stored as a blob: decoding
 *     it would change its bytes.
 *   - **No opinion about metadata.** A byte write passes no `description` /
 *     `extractedText`, which since bug 155 means "keep what is there" rather
 *     than "blank it".
 *
 * Every change is compare-and-swap against what the planner saw (the `expected…`
 * fields of the action): the content's sha for a write or a new date, the
 * caption's for a caption, and for a delete the content row, the caption's time
 * and the path, compared inside the delete's own transaction. A change that
 * landed mid-run is reported rather than undone, and the next run sees it.
 *
 * @module mount-index/sync/apply-store
 */

import path from 'path';
import { getRepositories } from '@/lib/repositories/factory';
import { logger } from '@/lib/logger';
import { sha256OfBuffer, sha256OfString } from '@/lib/utils/sha256';
import { isExtractableBlobPath, mimeForExtension, textDocumentTypeOf } from '@/lib/mount-index/path-utils';
import { assertRoomToSave, ensureFolderRows } from '@/lib/mount-index/folder-paths';
import { deleteDatabaseFolder } from '@/lib/mount-index/database-store';
import { reindexAfterDatabaseWrite } from '@/lib/mount-index/post-write-reindex';
import { emitDocumentWritten } from '@/lib/mount-index/db-store-events';
import { extractBlobText } from '@/lib/mount-index/store-file';
import type { DocumentPolicy } from '@/lib/doc-edit/document-policy';
import type { WatchRemoval } from '@/lib/files/delete-stored-file';
import { flagsToClose } from '@/lib/mount-index/hard-link-names';
import { writeCaption } from '@/lib/mount-index/link-caption';
import { writingThrough } from '@/lib/mount-index/write-through';
import { isSvgFilePath } from '@/lib/mount-index/text-file-types';
import type { DocMountFile } from '@/lib/schemas/mount-index.types';
import { descriptionSha256 } from './sidecar';
import type { SyncAction } from './types';

/** A store-side change whose target moved under the planner's feet. Nothing was changed. */
export class StoreRaceError extends Error {
  /** `sha`: the two that differ, where it was the shas that were compared; undefined for no file. */
  constructor(relativePath: string, ...sha: [] | [expected: string | undefined, found: string | undefined]) {
    const [expected, found] = sha;
    super(
      `${relativePath} changed in the store while the sync was running` +
      (sha.length > 0
        ? ` (expected sha ${expected?.slice(0, 12) ?? 'none'}…, found ${found?.slice(0, 12) ?? 'none'}…)`
        : '. It was left as it is')
    );
    this.name = 'StoreRaceError';
  }
}

/**
 * Confirm the store still holds what the planner saw.
 *
 * `expected` being undefined means the planner saw nothing at this path, so
 * anything there now is a race too.
 */
async function assertUnchanged(
  mountPointId: string,
  relativePath: string,
  expected: string | undefined
): Promise<void> {
  const repos = getRepositories();
  const current = await repos.docMountFileLinks.findByMountPointAndPath(mountPointId, relativePath);
  const found = current?.sha256;
  if (found !== expected) throw new StoreRaceError(relativePath, expected, found);
}

/** Write bytes into the store verbatim, text or binary, and re-chunk. */
export async function writeStoreFile(
  mountPointId: string,
  relativePath: string,
  bytes: Buffer,
  times: { lastModified?: string; createdAt?: string | null },
  closedAs?: DocumentPolicy
): Promise<string> {
  const repos = getRepositories();
  const fileName = path.posix.basename(relativePath);
  await assertRoomToSave(mountPointId, relativePath);
  const folderDir = path.posix.dirname(relativePath);
  const folderId = folderDir !== '.' ? await ensureFolderRows(mountPointId, folderDir) : null;
  const createdAt = times.createdAt ?? undefined;

  const nativeText = textDocumentTypeOf(relativePath, bytes);
  if (nativeText) {
    const content = bytes.toString('utf-8');
    const contentSha256 = sha256OfString(content);
    await repos.docMountFileLinks.linkDocumentContent({
      mountPointId,
      relativePath,
      fileName,
      folderId,
      fileType: nativeText,
      content,
      contentSha256,
      plainTextLength: content.length,
      fileSizeBytes: Buffer.byteLength(content, 'utf-8'),
      lastModified: times.lastModified,
      createdAt,
      ...flagsToClose(relativePath, closedAs),
    });
    await reindexAfterDatabaseWrite(mountPointId, relativePath);
    emitDocumentWritten({ mountPointId, relativePath });
    return contentSha256;
  }

  const ext = path.extname(relativePath).toLowerCase();
  const fileType: DocMountFile['fileType'] =
    ext === '.pdf' ? 'pdf' : ext === '.docx' ? 'docx' : 'blob';
  const mime = mimeForExtension(relativePath);

  // No description / extractedText / extractionStatus: the sync has no opinion
  // about the caption it is writing bytes underneath, and since bug 155 an
  // omitted field on the update branch keeps what the store already holds.
  const { link, blobId, retiredSiblings } = await repos.docMountFileLinks.linkBlobContent({
    mountPointId,
    relativePath,
    fileName,
    folderId,
    fileType,
    originalFileName: fileName,
    originalMimeType: mime,
    storedMimeType: mime,
    sha256: sha256OfBuffer(bytes),  // advisory; the writer recomputes and is authoritative
    data: bytes,
    // A mirror: the bytes go in exactly as they are on disk.
    normalizeImages: false,
    lastModified: times.lastModified,
    createdAt,
    ...flagsToClose(relativePath, closedAs),
  });
  emitDocumentWritten({ mountPointId, relativePath });

  // A PDF, a DOCX or a text file held as a blob carries text the store reads,
  // greps and searches. New bytes retired whatever was extracted from the old
  // ones, so it is extracted again here and chunked like a document; left to
  // the start-up backfill, the file was unsearchable until the next restart.
  // So were its hard links, whose text went with it.
  if (isExtractableBlobPath(relativePath) || retiredSiblings.length > 0) {
    const hasText = await extractBlobText({ blobId, linkId: link.id, relativePath, data: bytes, mountPointId, hardLinks: retiredSiblings });
    logger.debug('Sync wrote an extractable blob', { mountPointId, relativePath, hasText });
    if (hasText) {
      await reindexAfterDatabaseWrite(mountPointId, relativePath);
    }
  }

  return link.sha256;
}

/** Read a store file's bytes back out — text from documents, binaries from blobs. */
export async function readStoreBytes(
  mountPointId: string,
  relativePath: string
): Promise<Buffer | null> {
  const repos = getRepositories();
  const link = await repos.docMountFileLinks.findByMountPointAndPath(mountPointId, relativePath);
  if (!link) return null;

  const doc = await repos.docMountDocuments.findByFileId(link.fileId);
  if (doc) return Buffer.from(doc.content, 'utf-8');

  const bytes = await repos.docMountBlobs.readDataByFileId(link.fileId);
  return bytes ?? null;
}

/**
 * Apply one store-side action.
 *
 * Returns the bytes the action wrote, when it wrote any, so the engine can
 * reuse them for the manifest without a second read.
 */
export async function applyStoreAction(
  mountPointId: string,
  action: SyncAction,
  bytes: Buffer | null,
  { closedAs, watchRemoval }: {
    /** What closes the file on disk, where its name in the store does not say so. */
    closedAs?: DocumentPolicy;
    /** Told of each file that is deleted, to close the documents open on it. */
    watchRemoval?: WatchRemoval;
  } = {}
): Promise<void> {
  const repos = getRepositories();

  switch (action.kind) {
    case 'mkdir':
      await ensureFolderRows(mountPointId, action.relativePath);
      return;

    case 'create':
    case 'modify': {
      if (!bytes) throw new Error(`No bytes supplied for ${action.kind} ${action.relativePath}`);
      await assertUnchanged(mountPointId, action.relativePath, action.expectedStoreSha256);
      await writeStoreFile(mountPointId, action.relativePath, bytes, action, closedAs);
      return;
    }

    case 'touch': {
      if (!action.linkId) throw new Error(`No link to touch at ${action.relativePath}`);
      await assertUnchanged(mountPointId, action.relativePath, action.expectedStoreSha256);
      await repos.docMountFileLinks.setLinkTimestamps(action.linkId, {
        lastModified: action.lastModified,
        createdAt: action.createdAt ?? undefined,
      });
      return;
    }

    case 'describe': {
      // A caption for a file this same run has just adopted has no link id yet
      // — the planner could not know one — so resolve by path when it is absent.
      const link = action.linkId
        ? await repos.docMountFileLinks.findById(action.linkId)
        : await repos.docMountFileLinks.findByMountPointAndPath(mountPointId, action.relativePath);
      if (!link) throw new Error(`No link to describe at ${action.relativePath}`);
      // The three-arg form: the two-arg one picks an arbitrary link off the
      // file row, which for a hard-linked image is the wrong location's caption.
      // An SVG may be a document rather than a blob; its caption is the
      // link's all the same.
      const blobId = isSvgFilePath(link.relativePath)
        ? (await repos.docMountBlobs.findByFileId(link.fileId))?.id ?? null
        : await blobIdFor(link.fileId, action.relativePath);
      // No expectation: the walk saw no caption, or the file came with this run.
      const expected = action.expectedStoreCaptionSha256 ?? descriptionSha256('');
      const found = descriptionSha256(link.description ?? '');
      if (found !== expected) throw new StoreRaceError(`The description of ${action.relativePath}`, expected, found);
      await writingThrough('begun-sync', () => writeCaption({ linkId: link.id, fileId: link.fileId, blobId }, action.description ?? '', repos));
      return;
    }

    case 'delete': {
      const { linkId, relativePath, expectedStoreLink } = action;
      if (!linkId || !expectedStoreLink) throw new Error(`No link to delete at ${relativePath}`);
      const afterwards = await watchRemoval?.({ mountPointId, relativePath });
      const deleted = await repos.docMountFileLinks.deleteWithGC(linkId, undefined, {
        onlyIf: { ...expectedStoreLink, mountPointId, relativePath },
      });
      if (deleted.changed) throw new StoreRaceError(relativePath);
      await afterwards?.();
      return;
    }

    case 'rmdir':
      // Refuses a non-empty folder; the planner has already ordered this
      // after every file deletion beneath it.
      await writingThrough('begun-sync', () => deleteDatabaseFolder(mountPointId, action.relativePath));
      return;

    default:
      logger.debug('[Sync] Store applier ignoring action', { kind: action.kind });
  }
}

async function blobIdFor(fileId: string, relativePath: string): Promise<string> {
  const repos = getRepositories();
  const blob = await repos.docMountBlobs.findByFileId(fileId);
  if (!blob) throw new Error(`No blob row behind ${relativePath}; cannot set its description`);
  return blob.id;
}
