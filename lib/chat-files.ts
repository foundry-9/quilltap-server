/**
 * Chat file utility functions for handling file uploads in chat messages
 * Version 2: Uses repository pattern for metadata storage and centralized file storage manager
 */

import { guardLinkStore } from '@/lib/files/link-store-guard';
import { extname } from 'node:path';
import { transcodeToWebP } from './mount-index/blob-transcode';
import { FileAttachment } from './llm/base';
import { getRepositories } from './repositories/factory';
import { writeLibraryFileBytes } from './file-storage/library-file-writer';
import { CHAT_UPLOADS_FOLDER } from './file-storage/bridge-path-helpers';
import { linkMetaFromFileRow } from './files/link-meta-from-row';
import { detectTextContent, getBestMimeType } from './files/text-detection';
import type { Provider } from './schemas/types';
import type { LinkMetaCategory } from './schemas/mount-index.types';
import { logger } from '@/lib/logger';
import { getInheritedTags } from './files/tag-inheritance';
import { resizeImageForProvider, canResizeImage, calculateBase64Size, getProviderMaxBase64Size } from './files/image-processing';
import { shrinkImageForLlmTransport } from './files/llm-image-budget';
import { autoDescribeChatImageAttachment } from './photos/auto-describe-attachment';
import { nativeTextAttachmentMime } from './mount-index/path-utils';
import { getUserUploadsStore } from './file-storage/user-uploads-bridge';
import {
  findLinkByContentId,
  resolveStoredFile,
  storedFileUrl,
} from './files/stored-file-ref';
import {
  findStoredFilesByLinkIds,
  findStoredFilesBySha256,
  findStoredFilesBySubject,
  storedFileNameOf,
  storedMimeTypeOf,
  type StoredFileRecord,
} from './files/stored-file-records';
import { replaceStoredFile } from './files/replace-stored-file';
import { withStrictRepositoryFailures } from './database/repositories/strict-failures';
import { projectOwnStoreId } from './projects/project-file-stats';
import type { DocMountFileLinkWithContent } from './schemas/mount-index.types';
import { getErrorMessage } from '@/lib/error-utils';
import { buildMountBlobUrl, buildMountFileItemUrl } from '@/lib/files/mount-file-url';
import { runDetached } from '@/lib/process/stoppable-runs';
import { documentHiddenFromCharacters, whyOutOfSight } from './mount-index/hidden-from-characters';

export interface ChatFileUploadResult {
  id: string;
  filename: string;
  filepath: string;
  mimeType: string;
  size: number;
  sha256: string;
  width?: number;
  height?: number;
}

/**
 * Result when a duplicate file is detected in project uploads
 */
export interface ChatFileDuplicateResult {
  duplicate: true;
  conflictType: 'filename' | 'content' | 'both';
  existingFile: {
    id: string;
    filename: string;
    size: number;
    createdAt: string;
    sha256: string;
  };
  newFile: {
    filename: string;
    size: number;
    sha256: string;
  };
}

/**
 * Resolution action for duplicate file conflicts
 */
export type ConflictResolution = 'replace' | 'keepBoth' | 'skip';

/**
 * Options for chat file upload
 */
export interface ChatFileUploadOptions {
  /** Message ID to link the file to */
  messageId?: string;
  /** Project ID if this chat belongs to a project */
  projectId?: string | null;
  /** Resolution action for duplicate conflicts */
  resolution?: ConflictResolution;
  /** ID of the conflicting file (for replace action) */
  conflictingFileId?: string;
}

/**
 * Maximum file size in bytes (10 MB)
 */
const MAX_FILE_SIZE = 10 * 1024 * 1024;

/**
 * Generate a unique filename by appending (1), (2), etc.
 * @param filename - Original filename
 * @param existingFilenames - Set of filenames that already exist
 */
function generateUniqueFilename(
  filename: string,
  existingFilenames: Set<string>
): string {
  if (!existingFilenames.has(filename)) {
    return filename;
  }

  const ext = extname(filename);
  const basename = ext ? filename.slice(0, -ext.length) : filename;

  let counter = 1;
  let newName = `${basename} (${counter})${ext}`;

  while (existingFilenames.has(newName)) {
    counter++;
    newName = `${basename} (${counter})${ext}`;
  }

  return newName;
}

/** An upload result for a stored file, addressed by its link. */
function uploadResultOfRecord(record: StoredFileRecord): ChatFileUploadResult {
  const { link, meta } = record;
  return {
    id: record.linkId,
    filename: storedFileNameOf(link),
    filepath: storedFileUrl(record.linkId),
    mimeType: storedMimeTypeOf(link),
    size: link.fileSizeBytes,
    sha256: link.sha256,
    width: meta?.width || undefined,
    height: meta?.height || undefined,
  };
}

/**
 * Reuse an existing stored file for this chat upload: it gains the chat (and
 * the message) as subjects, and the upload answers with its link. Refused, as a new
 * upload into that store is, while it takes no write.
 */
async function reuseStoredFile(record: StoredFileRecord, subjects: readonly string[]): Promise<ChatFileUploadResult> {
  await guardLinkStore(record.linkId, 'chat-files.reuseStoredFile');
  const added = await getRepositories().docMountLinkMeta.addSubjects(record.linkId, subjects);
  logger.debug('Chat upload reuses a stored file; it is filed for this chat', {
    context: 'chat-files',
    linkId: record.linkId,
    subjectsAdded: added,
  });
  return uploadResultOfRecord(record);
}

/**
 * The stored file a conflict resolution names: the link id the client was
 * handed. Null when it names no link (refactor 4.17 Phase 11: a retired row
 * id names nothing here).
 */
async function findConflictingStoredFile(id: string): Promise<StoredFileRecord | null> {
  const repos = getRepositories();
  const resolved = await resolveStoredFile(id, repos);
  const record = resolved ? (await findStoredFilesByLinkIds([resolved.linkId], repos))[0] ?? null : null;
  logger.debug('Resolved the stored file a chat upload conflict names', {
    context: 'chat-files',
    id,
    linkId: record?.linkId ?? null,
  });
  return record;
}

/**
 * An earlier upload of the same bytes that a project-less chat upload may
 * reuse: a live link with this content in Quilltap Uploads, where such an
 * upload would land, that Quilltap filed with meta (what a `files` row
 * recorded before refactor 4.17 Phase 8 part 2). A link elsewhere (a Lantern
 * picture, a project's store) is not reused; the upload writes a link of its
 * own, and the store shares the content.
 */
async function findReusableUpload(sha256: string): Promise<StoredFileRecord | null> {
  const repos = getRepositories();
  const records = await findStoredFilesBySha256(sha256, repos);
  if (records.length === 0) return null;
  const uploads = await getUserUploadsStore();
  if (!uploads) return null;
  const reusable = records.find((record) => record.meta && record.link.mountPointId === uploads.mountPointId) ?? null;
  logger.debug(reusable
    ? 'Chat upload reuses an existing link in Quilltap Uploads'
    : 'No earlier upload of these bytes lives in Quilltap Uploads; storing anew', {
    context: 'chat-files',
    sha256,
    linksWithHash: records.length,
    linkId: reusable?.linkId ?? null,
  });
  return reusable;
}

/**
 * What a project already holds that a chat upload to it may conflict with:
 * the files filed in the project's own store (live links with meta there)
 * and the files filed for the project by subject wherever they are (what an
 * older `files` row's `projectId` named; refactor 4.17 Phase 11 moved it onto
 * the link as a subject). One file under both is listed once.
 */
async function findProjectHoldings(projectId: string): Promise<StoredFileRecord[]> {
  const repos = getRepositories();
  const storeId = await projectOwnStoreId(projectId, repos);
  const filed = storeId ? await repos.docMountLinkMeta.findInMountPoints([storeId]) : [];
  const inStore = await findStoredFilesByLinkIds(filed.map(({ meta }) => meta.linkId), repos);
  const bySubject = await findStoredFilesBySubject(projectId, repos);
  const holdings = new Map<string, StoredFileRecord>();
  for (const record of [...inStore, ...bySubject]) {
    if (!holdings.has(record.linkId)) holdings.set(record.linkId, record);
  }
  logger.debug('Read what a project holds for a chat upload\'s conflict check', {
    context: 'chat-files',
    projectId,
    storeId,
    inStore: inStore.length,
    bySubject: bySubject.length,
    holdings: holdings.size,
  });
  return Array.from(holdings.values());
}

/** A conflicting file, as the conflict answer describes it. */
function describeConflicting(record: StoredFileRecord): ChatFileDuplicateResult['existingFile'] {
  const { link } = record;
  return {
    id: record.linkId,
    filename: storedFileNameOf(link),
    size: link.fileSizeBytes,
    createdAt: link.createdAt,
    sha256: link.sha256,
  };
}

/**
 * Validate chat file (size only - no type restrictions)
 */
export function validateChatFile(file: File): void {
  if (file.size > MAX_FILE_SIZE) {
    throw new Error(
      `File size exceeds maximum allowed size of ${MAX_FILE_SIZE / 1024 / 1024} MB`
    );
  }
}

/**
 * Upload a chat file to the server
 * When projectId is provided, the file is stored as a project file with duplicate detection
 */
export async function uploadChatFile(
  file: File,
  chatId: string,
  userId: string,
  options: ChatFileUploadOptions = {}
): Promise<ChatFileUploadResult | ChatFileDuplicateResult> {
  const { messageId, projectId, resolution, conflictingFileId } = options;

  validateChatFile(file);

  const bytes = await file.arrayBuffer();
  const inputBuffer = Buffer.from(bytes);

  // Detect text content and infer better MIME type if needed. This reads the
  // *input* bytes, before any transcode, which is the only thing it can mean.
  const textDetection = detectTextContent(inputBuffer, file.name, file.type);
  const inputMimeType = getBestMimeType(textDetection, file.type);

  // Bug 117: run the transcode the storage bridge is about to run, here,
  // before anything is hashed — the same shape `lib/images.ts` has always
  // had, and the reason all 2541 of its generated rows join cleanly while
  // 118 of 239 chat uploads did not.
  //
  // `transcodeToWebP` is the bridge's own function (`storeMountFile` calls it
  // with these exact arguments) and is a no-op for anything already WebP or
  // not an image, so handing it the result a second time changes nothing: the
  // bytes we hash here are the bytes that land on disk. That makes one hash
  // serve both jobs — dedup against other uploads, *and* the join to
  // `doc_mount_files.sha256` that carries a description into the search index
  // and lets describe_image/show_image resolve a mount link back to its
  // stored file.
  //
  // The residual: sharp's WebP encoding has to be deterministic for dedup to
  // keep working across two uploads of the same source file. It is, for a
  // given sharp version; a version bump can cost a missed duplicate (a second
  // row, nothing worse), which is the same bargain `lib/images.ts` has always made.
  const stored = await transcodeToWebP(inputBuffer, inputMimeType);
  const buffer = stored.data;
  const mimeType = stored.storedMimeType;
  const sha256 = stored.sha256;

  // Determine category based on MIME type
  const category: LinkMetaCategory = mimeType.startsWith('image/') ? 'IMAGE' : 'ATTACHMENT';

  // Build linkedTo array
  const linkedTo: string[] = [chatId];
  if (messageId) {
    linkedTo.push(messageId);
  }

  // For project files, check for duplicates within the project: the files
  // filed in its own store and those filed for it by subject.
  if (projectId) {
    const holdings = await findProjectHoldings(projectId);

    // Content duplicate (same SHA256) in the project
    const contentDuplicate = holdings.find((record) => record.link.sha256 === sha256) ?? null;

    // Filename duplicate in the project
    const filenameDuplicate = holdings.find((record) => storedFileNameOf(record.link) === file.name) ?? null;

    // Determine conflict type
    const hasContentConflict = !!contentDuplicate;
    const hasFilenameConflict = !!filenameDuplicate;

    if ((hasContentConflict || hasFilenameConflict) && !resolution) {
      // Duplicate detected and no resolution provided - return conflict info
      const conflictType: 'filename' | 'content' | 'both' =
        hasContentConflict && hasFilenameConflict ? 'both' :
        hasContentConflict ? 'content' : 'filename';

      // Use the more relevant duplicate for the response
      const existingFile = describeConflicting(hasFilenameConflict ? filenameDuplicate! : contentDuplicate!);
      logger.debug('Chat upload to a project conflicts with a file it holds', {
        context: 'chat-files',
        projectId,
        conflictType,
        existingId: existingFile.id,
      });
      return {
        duplicate: true,
        conflictType,
        existingFile,
        newFile: {
          filename: file.name,
          size: buffer.length,
          sha256,
        },
      };
    }

    // Handle resolution
    if (resolution) {
      if (resolution === 'skip') {
        // User chose to skip: file the existing file for this chat (and
        // message) so the context loader finds it by subject, and answer
        // with it. The conflicting id is the link id the client was handed.
        const existing = conflictingFileId
          ? await findConflictingStoredFile(conflictingFileId)
          : filenameDuplicate || contentDuplicate;

        if (existing) {
          return await reuseStoredFile(existing, linkedTo);
        }
        logger.debug('Skip names no stored file; uploading anew', { context: 'chat-files', conflictingFileId: conflictingFileId ?? null });
      }

      if (resolution === 'replace' && conflictingFileId) {
        // The upload is written onto the file that is there, where it is, so the
        // other chats that use it show the new one. A read that fails is an error:
        // taken for "no such file", it would file the upload beside the old one.
        const existing = await withStrictRepositoryFailures(() => findConflictingStoredFile(conflictingFileId));
        // The bytes as they came: a folder on disk keeps those, and a database
        // store makes the same picture of them again.
        const replaced = existing && await replaceStoredFile(existing.linkId, {
          content: inputBuffer,
          contentType: inputMimeType,
          filename: file.name,
          category,
          addSubjects: linkedTo,
          addTags: await getInheritedTags(linkedTo),
        });
        logger.debug(replaced ? 'Replaced a conflicting chat file' : 'Replace names no stored file; uploading anew', {
          context: 'chat-files',
          conflictingFileId,
          linkId: replaced?.linkId ?? null,
        });
        if (replaced) {
          if (replaced.changed && category === 'IMAGE') describeInBackground(replaced.linkId, userId, chatId);
          return {
            id: replaced.linkId,
            filename: replaced.filename,
            filepath: storedFileUrl(replaced.linkId),
            mimeType: replaced.storedMimeType,
            size: replaced.sizeBytes,
            sha256: replaced.sha256,
          };
        }
      }

      // For 'keepBoth', generate a unique filename
      let finalFilename = file.name;
      if (resolution === 'keepBoth') {
        const existingFilenames = new Set(holdings.map((record) => storedFileNameOf(record.link)));
        finalFilename = generateUniqueFilename(file.name, existingFilenames);
      }

      // Proceed with upload using the final filename
      return await uploadFileToProject(
        buffer,
        finalFilename,
        mimeType,
        sha256,
        category,
        userId,
        projectId,
        linkedTo,
        chatId,
      );
    }
  }

  // Non-project files: the same bytes uploaded before into Quilltap Uploads
  // are reused — the existing link, filed for this chat too.
  if (!projectId) {
    const existing = await findReusableUpload(sha256);
    if (existing) {
      return await reuseStoredFile(existing, linkedTo);
    }
  }

  // No project - upload as before (general file)
  return await uploadFileToProject(
    buffer,
    file.name,
    mimeType,
    sha256,
    category,
    userId,
    projectId || undefined,
    linkedTo,
    chatId,
  );
}

/**
 * Fire-and-forget vision-describe for image uploads. The describe call
 * takes 5-15s; running it inline would block the upload response. Failures
 * are logged inside the orchestrator — the upload still succeeds.
 */
function describeInBackground(linkId: string, userId: string, chatId: string): void {
  logger.debug('Auto-describing chat image upload', { module: 'chat-files', linkId, chatId });
  runDetached('chat-image-description', () => autoDescribeChatImageAttachment({ linkId, userId, chatId, repos: getRepositories() })
    .catch(err => {
      logger.warn('Auto-describe failed for chat image upload', {
        module: 'chat-files',
        linkId,
        error: getErrorMessage(err),
      });
    }));
}

/**
 * Internal helper: store the upload's bytes, with its meta and subjects, in
 * the project's store or Quilltap Uploads.
 *
 * `buffer` / `mimeType` / `sha256` all describe the *stored* bytes — the
 * caller has already run the bridge's transcode (bug 117). The hash is passed
 * in only so a bridge that disagrees can be caught below; the bridge's own
 * answer is what reaches the row.
 *
 * `chatId` is the chat the file was uploaded to. It rides down to the image
 * auto-describe so that chat's Concierge state governs the uncensored vision
 * fallback: without it a Locked or exempt chat was treated as Moderated and
 * the image could be sent to the desk's vision profile (#381).
 */
async function uploadFileToProject(
  buffer: Buffer,
  filename: string,
  mimeType: string,
  sha256: string,
  category: LinkMetaCategory,
  userId: string,
  projectId: string | undefined,
  linkedTo: string[],
  chatId: string,
): Promise<ChatFileUploadResult> {
  // Route project-bound attachments through the project mount (via FSM, which
  // resolves to project-store-bridge). Project-less attachments land in the
  // Quilltap Uploads mount under chat/, not the catch-all _general/.
  // The bridges may transcode bitmap uploads to WebP; the result reports the
  // stored mimeType/size/sha256 — all three — never the input's (bug 117: a
  // hash of bytes that were never stored joins to nothing).
  // Inherit tags from the chat (and any other linked entities)
  const inheritedTags = await getInheritedTags(linkedTo);
  // The upload's record is its link's meta, and its subjects the chat (and
  // the message when there is one): written beside the link in the parent
  // (refactor 4.17 Phases 7 and 8).
  const {
    storedMimeType,
    sizeBytes: storedSize,
    sha256: storedSha256,
    linkId: mountLinkId,
  } = await writeLibraryFileBytes({
    filename,
    content: buffer,
    contentType: mimeType,
    projectId,
    folderPath: '/',
    subfolder: CHAT_UPLOADS_FOLDER,
    ...linkMetaFromFileRow({ source: 'UPLOADED', category, linkedTo, tags: inheritedTags }),
  });

  // The caller pre-ran the bridge's own transcode, so these agree by
  // construction. If they ever stop agreeing, a bridge has changed its
  // storage policy and the dedup hash computed upstream is stale — say so
  // rather than let the join rot silently a second time. The bridge wins.
  if (storedSha256 !== sha256) {
    logger.warn('Stored-bytes hash differs from the pre-upload hash; recording the stored one', {
      context: 'chat-files',
      filename,
      preUploadSha256: sha256,
      storedSha256,
      storedMimeType,
    });
  }
  // No `files` row (refactor 4.17 Phase 8 part 2): the link, its meta and
  // its subjects are the upload's only record.

  if (category === 'IMAGE') describeInBackground(mountLinkId, userId, chatId);

  // The chat references the upload by the link the write created (refactor
  // 4.17, Phase 3).
  logger.debug('Chat upload stored; referenced by its link', {
    context: 'chat-files',
    linkId: mountLinkId,
    chatId,
    projectId: projectId ?? null,
  });
  return {
    id: mountLinkId,
    filename,
    filepath: storedFileUrl(mountLinkId),
    mimeType: storedMimeType,
    size: storedSize,
    sha256: storedSha256,
  };
}

/**
 * Options for loading chat files for LLM
 */
export interface LoadChatFilesOptions {
  /** The provider being used (for size limit calculation) */
  provider?: Provider
  /** Whether to automatically resize images that exceed limits (default: true) */
  autoResize?: boolean
  /**
   * The reader is one of the operator's own consoles (Brahma, Calliope), which
   * has no character and reads what the operator reads. Everywhere else a file
   * closed to characters is left out.
   */
  operatorReach?: boolean
}

/**
 * Trim an image's bytes for one request to a model; anything else passes
 * through. The transport budget first — a character's avatar lives in their
 * vault, so this is the path every generated portrait takes to a model, and
 * it is the path bug 151 put 4.52 MB of base64 on the wire through — then the
 * provider ceiling as a backstop, which fires only for a format the budget had
 * to pass through. The stored file keeps its full resolution; only this
 * request's copy is trimmed. `provider` undefined (an `autoResize: false`
 * caller) leaves the bytes verbatim.
 */
async function fitImageForModel(
  bytes: Buffer,
  mimeType: string,
  filename: string,
  fileId: string,
  provider: Provider | undefined,
): Promise<{ buffer: Buffer; mimeType: string }> {
  let buffer = bytes;
  let outputMimeType = mimeType;
  if (!provider || !outputMimeType.startsWith('image/')) {
    return { buffer, mimeType: outputMimeType };
  }

  const shrunk = await shrinkImageForLlmTransport({ buffer, mimeType: outputMimeType, provider, filename });
  if (shrunk.wasShrunk) {
    buffer = shrunk.buffer;
    outputMimeType = shrunk.mimeType;
  }

  if (canResizeImage(outputMimeType)) {
    const maxBase64Size = getProviderMaxBase64Size(provider);
    const base64Size = calculateBase64Size(buffer);
    if (base64Size > maxBase64Size) {
      logger.info('[chat-files] Image exceeds provider limits, resizing', {
        fileId,
        originalSize: buffer.length,
        base64Size,
        maxBase64Size,
        provider,
      });
      const resizeResult = await resizeImageForProvider({ provider, buffer, mimeType: outputMimeType, filename });
      if (resizeResult.wasResized) {
        buffer = resizeResult.buffer;
        outputMimeType = resizeResult.mimeType;
      }
    }
  }
  return { buffer, mimeType: outputMimeType };
}

/**
 * Load a stored file's link as a FileAttachment for the LLM. `requestedId` is
 * the id the message holds (a link id, or an older chat's content id), kept
 * as the attachment's `id`. Returns
 * null when its bytes are unreachable.
 */
async function loadMountFileAsAttachment(
  mountLink: DocMountFileLinkWithContent,
  requestedId: string,
  options: LoadChatFilesOptions = {}
): Promise<FileAttachment | null> {
  const { provider, autoResize = true } = options;
  const repos = getRepositories();
  const mountFileId = requestedId;

  const blob = await repos.docMountBlobs.findByLinkId(mountLink.id);
  if (!blob) {
    // Native-text documents (.md/.txt/.json in a database store) have no blob;
    // their bytes live in doc_mount_documents. Serve the document text so an
    // attached markdown document actually reaches the LLM (Bug 38).
    const textMime = nativeTextAttachmentMime(mountLink.relativePath);
    if (textMime) {
      const document = await repos.docMountDocuments.findByFileId(mountLink.fileId);
      if (document) {
        const buffer = Buffer.from(document.content, 'utf-8');
        // `filepath` only, never `url`: see the note on the blob branch below.
        return {
          id: requestedId,
          filepath: buildMountFileItemUrl(mountLink.mountPointId, mountLink.relativePath),
          filename: mountLink.originalFileName ?? mountLink.fileName,
          mimeType: textMime,
          size: buffer.length,
          data: buffer.toString('base64'),
        };
      }
    }
    logger.warn('[chat-files] Mount file has no blob or document row', {
      mountFileId,
      mountPointId: mountLink.mountPointId,
      relativePath: mountLink.relativePath,
    });
    return null;
  }

  const bytes = await repos.docMountBlobs.readData(blob.id);
  if (!bytes) {
    logger.warn('[chat-files] Mount blob bytes unreadable', {
      mountFileId,
      blobId: blob.id,
    });
    return null;
  }

  const fitted = await fitImageForModel(
    bytes,
    blob.storedMimeType,
    mountLink.originalFileName ?? mountLink.fileName,
    mountFileId,
    autoResize ? provider : undefined,
  );
  const buffer = fitted.buffer;
  const outputMimeType = fitted.mimeType;

  // The server path goes in `filepath` and never in `url`. `FileAttachment.url`
  // means "a URL the provider can fetch", and a plugin that honours it sends
  // it in place of the bytes — so a server-relative path there reached Z.AI
  // and NanoGPT as an unfetchable image and the turn died with a 400 (bug 174).
  return {
    id: requestedId,
    filepath: buildMountBlobUrl(mountLink.mountPointId, mountLink.relativePath),
    filename: mountLink.originalFileName ?? mountLink.fileName,
    mimeType: outputMimeType,
    size: buffer.length,
    data: buffer.toString('base64'),
  };
}

/**
 * Convert attachment ids to FileAttachment format for LLM.
 * Loads file data as base64, optionally resizing images for provider limits.
 *
 * Each id resolves through `resolveStoredFile` (a link id); an older chat's
 * content id (`doc_mount_files.id`) through its oldest link. Uploads,
 * generated pictures and mount-linked documents therefore all load the same
 * way. An id that names nothing (bytes since deleted, a retired `files.id`)
 * is skipped with a warning; the other attachments still load.
 */
export async function loadChatFilesForLLM(
  fileIds: string[],
  options: LoadChatFilesOptions = {}
): Promise<FileAttachment[]> {
  const attachments: FileAttachment[] = [];
  const repos = getRepositories();

  for (const fileId of fileIds) {
    try {
      const mountLink =
        (await resolveStoredFile(fileId, repos))?.link ??
        (await findLinkByContentId(fileId, repos));
      // Closed since it was attached, or attached by a path that did not ask:
      // `character_read: false` and `Disguises/` hold for bytes as for text.
      if (mountLink && !options.operatorReach
        && await documentHiddenFromCharacters(mountLink.mountPointId, mountLink.relativePath)) {
        logger.info('[chat-files] Left an attachment out: its file is closed to characters', {
          fileId, linkId: mountLink.id, mountPointId: mountLink.mountPointId,
        });
        continue;
      }
      // Nor is anything of a store that is out of sight, for the operator's consoles either:
      // a model is what reads it.
      if (mountLink && await whyOutOfSight(mountLink.mountPointId)) {
        logger.info('[chat-files] Left an attachment out: its store is out of sight', { fileId, linkId: mountLink.id, mountPointId: mountLink.mountPointId });
        continue;
      }
      if (mountLink) {
        const attachment = await loadMountFileAsAttachment(mountLink, fileId, options);
        if (attachment) {
          attachments.push(attachment);
          continue;
        }
      }

      logger.warn(`Attachment names no stored file: ${fileId}`, { fileId, linkFound: !!mountLink });
    } catch (error) {
      logger.error(`Failed to load chat file ${fileId}:`, {}, error instanceof Error ? error : new Error(String(error)));
      // Skip files that can't be loaded
    }
  }
  return attachments;
}
