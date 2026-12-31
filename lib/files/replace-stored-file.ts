/**
 * Replacing a stored file by an upload.
 *
 * The one door for "this upload takes the place of that file": the Files API's
 * upload under a name already filed in the folder, and a chat upload's
 * "Replace". The new bytes are written onto the link that is there, in the store
 * where that link is, so a write that fails has changed nothing, and every
 * message, chat, character and project that names the file shows the new one.
 *
 * - **Kept:** the id, the subjects, the tags, the hard links and the folder.
 * - **Added:** the upload's own subjects and tags. Its category is the file's now.
 * - **Gone:** the caption, the dimensions, the generation record and the text
 *   that described the old bytes. They describe another file. They go from the
 *   file's hard links too, which hold the new bytes as well.
 *
 * When the bytes are the same, only the subjects and tags are added.
 *
 * The name in the store changes only when the new bytes need another extension
 * (`StoreFileInput.onto`). A file on disk is replaced where it stands and cannot
 * change its name this way, and nor can a hard link: both are refused. A file on
 * disk that has hard links is written in place (`writeOverFile`), so that all its
 * names have the new bytes, one that another program made included.
 *
 * Parent process only, like `storeMountFile`.
 *
 * @module files/replace-stored-file
 */

import { guardStoreWriteById } from '@/lib/mount-index/store-write-guard';
import path from 'path';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { getRepositories } from '@/lib/repositories/factory';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import type { RefiledAs } from '@/lib/database/repositories/doc-mount-link-meta.repository';
import { sanitizeLeafName } from '@/lib/file-storage/bridge-path-helpers';
import { writeStoreBlob, type StoredBlob } from '@/lib/file-storage/store-blob';
import { linkMetaFromFileRow } from '@/lib/files/link-meta-from-row';
import { storedFileNameOf, storedMimeTypeOf } from '@/lib/files/stored-file-records';
import { FileOpError } from '@/lib/mount-index/file-op-error';
import { transcodeBlobForStore } from '@/lib/mount-index/normalize-blob-image';
import { otherEntriesOfFile } from '@/lib/mount-index/hard-link-names';
import { detectNativeText } from '@/lib/mount-index/path-utils';
import { storeMountFile } from '@/lib/mount-index/store-file';
import type { DocMountFileLinkWithContent } from '@/lib/schemas/mount-index.types';
import { sha256OfBuffer } from '@/lib/utils/sha256';

const LOG_CONTEXT = 'files:replace-stored-file';

/** How often a file that is moved while it is being replaced is looked for again. */
const ATTEMPTS = 3;

export interface ReplaceStoredFileInput extends RefiledAs {
  /** The bytes as uploaded; the store converts a picture itself, and a folder keeps them as they are. */
  content: Buffer;
  contentType: string;
  filename: string;
}

/** The file after the replace. A file on disk has no blob, so unlike `StoredBlob` this names none. */
export interface ReplacedFile extends Omit<StoredBlob, 'storageKey' | 'blobId'> {
  /** The name it goes by now. */
  filename: string;
  /** False when the upload held the bytes the file already had. */
  changed: boolean;
}

/**
 * Write an upload onto the stored file `linkId`. Null when there is no such file
 * (any more): the caller then stores the upload as a new one.
 *
 * @throws FileOpError `CONFLICT` when the store takes no writes, the file cannot
 *   take the type of the new one. Nothing has changed then.
 */
export async function replaceStoredFile(linkId: string, input: ReplaceStoredFileInput): Promise<ReplacedFile | null> {
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    // The strict read: one that failed must not pass for a file that is gone.
    const link = await withStrictRepositoryFailures(() => getRepositories().docMountFileLinks.findByIdWithContent(linkId));
    if (!link) {
      logger.debug('The file to replace is gone', { context: LOG_CONTEXT, linkId });
      return null;
    }
    try {
      return await replaceLink(link, input);
    } catch (error) {
      if (!(error instanceof FileOpError) || error.code !== 'SOURCE_NOT_FOUND') throw error;
      logger.debug('The file to replace was moved or deleted meanwhile; looking again', { context: LOG_CONTEXT, linkId, attempt });
    }
  }
  throw new FileOpError('The file to replace is being moved. Try again.', 'CONFLICT');
}

async function replaceLink(link: DocMountFileLinkWithContent, input: ReplaceStoredFileInput): Promise<ReplacedFile> {
  const onDisk = link.source === 'filesystem';
  const sha256 = onDisk
    ? sha256OfBuffer(input.content)
    : (await transcodeBlobForStore({
        mountPointId: link.mountPointId, relativePath: link.relativePath, data: input.content, mimeType: input.contentType,
      })).sha256;
  if (sha256 === link.sha256) return refileOnly(link, input);

  const written = onDisk ? await replaceOnDisk(link, input) : await replaceInDatabase(link, input);
  await dropThumbnails(link);
  logger.info('Replaced a stored file by an upload', {
    context: LOG_CONTEXT, linkId: written.linkId, mountPointId: written.mountPointId, onDisk, renamed: written.relativePath !== link.relativePath,
  });
  return written;
}

/** The upload holds what the file holds: it is filed for the upload's subjects and tags too. */
async function refileOnly(link: DocMountFileLinkWithContent, { category, addSubjects, addTags }: RefiledAs): Promise<ReplacedFile> {
  await guardStoreWriteById(link.mountPointId, 'write', { door: 'replaceStoredFile.refileOnly', relativePath: link.relativePath });
  const { docMountLinkMeta } = getRepositories();
  const filed = linkMetaFromFileRow({ source: 'UPLOADED', category, linkedTo: [...addSubjects], tags: [...addTags] });
  // Meta the file has stands; the tags are then added to it.
  await docMountLinkMeta.addLinkMeta(link.id, filed ?? { subjects: addSubjects });
  for (const tag of addTags) await docMountLinkMeta.addTag(link.id, tag);
  logger.debug('An upload holds the bytes of the file it replaces; only its subjects and tags are added', {
    context: LOG_CONTEXT, linkId: link.id, subjects: addSubjects.length, tags: addTags.length,
  });
  return {
    mountPointId: link.mountPointId,
    linkId: link.id,
    relativePath: link.relativePath,
    storedMimeType: storedMimeTypeOf(link),
    sizeBytes: link.fileSizeBytes,
    sha256: link.sha256,
    filename: storedFileNameOf(link),
    changed: false,
  };
}

async function replaceInDatabase(link: DocMountFileLinkWithContent, input: ReplaceStoredFileInput): Promise<ReplacedFile> {
  const { openDocumentsBeforeMove, sweepChatDocumentsAfterMove } = await import('@/lib/documents/core');
  const store = { scope: 'document_store' as const, mountPoint: link.mountPointId, mountPointId: link.mountPointId };
  const before = await openDocumentsBeforeMove({ ...store, filePath: link.relativePath });
  const filename = sanitizeLeafName(input.filename);
  const stored = await writeStoreBlob({
    mountPointId: link.mountPointId,
    relativePath: path.posix.join(path.posix.dirname(link.relativePath), filename),
    content: input.content,
    contentType: input.contentType,
    originalFileName: filename,
    collision: 'overwrite',
    onto: { linkId: link.id, filedAs: filedAsOf(input) },
    indexText: true,
    svgAsDocument: true,
  });
  if (stored.relativePath !== link.relativePath) {
    await sweepChatDocumentsAfterMove({ ...store, oldFilePath: link.relativePath, newFilePath: stored.relativePath, before });
  }
  const { mountPointId, linkId, relativePath, storedMimeType, sizeBytes, sha256 } = stored;
  return { mountPointId, linkId, relativePath, storedMimeType, sizeBytes, sha256, filename, changed: true };
}

async function replaceOnDisk(link: DocMountFileLinkWithContent, input: ReplaceStoredFileInput): Promise<ReplacedFile> {
  const extensionOf = (name: string) => path.posix.extname(name).toLowerCase();
  if (extensionOf(sanitizeLeafName(input.filename)) !== extensionOf(link.relativePath)) {
    logger.debug('Refused to replace a file on disk by one of another type', { context: LOG_CONTEXT, linkId: link.id });
    throw new FileOpError(
      `${link.fileName} is a file in a folder on disk, and it cannot be replaced by a file of another type. Keep both files instead.`,
      'CONFLICT',
    );
  }
  // Asked before the write, and strictly: a read that failed must not pass for a file with one name.
  const others = await withStrictRepositoryFailures(async () => {
    const store = await getRepositories().docMountPoints.findById(link.mountPointId);
    return store ? otherEntriesOfFile(store, link.relativePath) : [];
  });
  logger.debug('Replacing a file on disk', { context: LOG_CONTEXT, linkId: link.id, otherNames: others.length });
  const closed = { embed: link.allowEmbed !== false, characterRead: link.allowCharacterRead !== false, characterWrite: link.allowCharacterWrite !== false };
  const stored = await storeMountFile({
    mountPointId: link.mountPointId,
    relativePath: link.relativePath,
    data: input.content,
    originalMimeType: input.contentType,
    force: true,
    // Text says itself what closes it; the bytes of anything else cannot.
    ...(detectNativeText(link.relativePath) === null ? { closedAs: closed } : {}),
  });
  // The new bytes are there. The entry kept its id unless the file had just gone from the disk.
  const linkId = stored.linkId ?? link.id;
  await getRepositories().docMountFileLinks.updateReplacedFile(linkId, filedAsOf(input), others.map((other) => other.id));
  return {
    mountPointId: link.mountPointId,
    linkId,
    relativePath: link.relativePath,
    storedMimeType: stored.storedMimeType,
    sizeBytes: stored.sizeBytes,
    sha256: stored.sha256,
    filename: storedFileNameOf(link),
    changed: true,
  };
}

const filedAsOf = ({ category, addSubjects, addTags }: RefiledAs): RefiledAs => ({ category, addSubjects, addTags });

/** The old picture's cached thumbnails. Never throws: the file is replaced already. */
async function dropThumbnails(old: DocMountFileLinkWithContent): Promise<void> {
  try {
    // Loaded on use: it drags in the image tooling, and chat-files (so the
    // context builder) imports this module.
    const { canGenerateThumbnail, cleanupThumbnails } = await import('@/lib/files/thumbnail-utils');
    if (canGenerateThumbnail(storedMimeTypeOf(old))) await cleanupThumbnails(old.id, old.sha256);
  } catch (error) {
    logger.warn('Failed to clean up the thumbnails of a replaced file — continuing', {
      context: LOG_CONTEXT, linkId: old.id, error: getErrorMessage(error),
    });
  }
}
