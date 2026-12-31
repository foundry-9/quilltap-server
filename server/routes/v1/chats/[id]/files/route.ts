/**
 * Chat Files API v1 Route
 *
 * POST /api/v1/chats/[id]/files - Upload a file for a chat
 * GET /api/v1/chats/[id]/files - List files for a chat
 *
 * Files include both uploaded attachments and generated images.
 * POST uses FormData for file uploads.
 */

import { createContextParamsHandler, dispatchAction, type RequestContext } from '@/lib/api/middleware';
import { uploadChatFile, type ConflictResolution } from '@/lib/chat-files';
import { logger } from '@/lib/logger';
import { notFound, badRequest, refusalResponse, serverError, successResponse, type ApiResponse } from '@/lib/api/responses';
import { documentHiddenFromCharacters, postLibrarianAttachAnnouncement } from '@/lib/services/librarian-notifications/writer';
import { whyOutOfSight } from '@/lib/mount-index/hidden-from-characters';
import { STORE_OUT_OF_SIGHT } from '@/lib/mount-index/capabilities';
import { StoreOutOfSightError } from '@/lib/mount-index/file-op-error';
import { generateImageDescription } from '@/lib/chat/file-attachment-fallback';
import { isInAlbum } from '@/lib/photos/album-places';
import { buildAttachDescriptionFromKeptImage } from '@/lib/photos/keep-image-markdown';
import { isStoredSvgDocument, nativeTextAttachmentMime } from '@/lib/mount-index/path-utils';
import { writeCaption, type CaptionTarget } from '@/lib/mount-index/link-caption';
import type { RepositoryContainer } from '@/lib/database/repositories';
import type { DocMountFileLinkWithContent } from '@/lib/schemas/mount-index.types';
import type { FileAttachment } from '@/lib/llm/base';
import type { ChatMetadata } from '@/lib/schemas/types';
import { resolveMessageAttachmentEntries } from '@/lib/photos/chat-gallery';
import { readStoredFileBytes, storedFileUrl } from '@/lib/files/stored-file-ref';
import { findStoredFilesBySubject, storedFileNameOf, storedMimeTypeOf } from '@/lib/files/stored-file-records';
import { RequestBodyParseError } from '@/lib/api/request-body';
import { API } from '@/lib/api/contract';
import { storeRefusalResponse } from '@/lib/api/stored-file-delete';
import { AttachMountFileSchema } from '@/lib/api/contract/schemas/chats';
import { getErrorMessage } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';
import { buildMountBlobUrl, buildMountFileItemUrl } from '@/lib/files/mount-file-url';
import { readOr } from '@/lib/database/repositories/read-or';

/**
 * POST /api/v1/chats/[id]/files - Upload a file or attach a store file
 *
 * Actions:
 *   ?action=attach-mount-file - Pin a document-store file to this chat
 *                               (JSON body: { mountPointId, relativePath })
 *   (default)                 - Upload a new file via FormData
 */

export const POST = createContextParamsHandler<{ id: string }>(
  async (req: Request, { user, repos }, { id: chatId }) => {
    // Verify chat belongs to user
    const chat = await repos.chats.findById(chatId);

    if (!chat) {
      return notFound('Chat');
    }

    return dispatchAction(
      req,
      API['/api/v1/chats/[id]/files'].POST,
      {
        'attach-mount-file': () => handleAttachMountFile(req, repos, user.id, chatId),
      },
      () => handleUploadFile(req, repos, user.id, chat)
    );
  }
);

/**
 * Default POST: upload a new file via FormData and attach it to the chat.
 */
async function handleUploadFile(
  req: Request,
  repos: RepositoryContainer,
  userId: string,
  chat: ChatMetadata,
): Promise<ApiResponse> {
  const chatId = chat.id;
  try {
      // Get the file from form data
      const formData = await req.formData();
      // Cancelled in the composer, or the page went: nobody waits for the file, so it is not stored (#1026).
      if (req.signal.aborted) return uploadCancelled(chatId);
      const file = formData.get('file') as File | null;

      if (!file) {
        return badRequest('No file provided');
      }

      // Get optional resolution parameters for duplicate handling
      const resolution = formData.get('resolution') as ConflictResolution | null;
      const conflictingFileId = formData.get('conflictingFileId') as string | null;// Upload the file (creates file entry automatically)
      // Pass projectId so files in project chats become project files
      const uploadResult = await uploadChatFile(file, chatId, userId, {
        projectId: chat.projectId,
        resolution: resolution || undefined,
        conflictingFileId: conflictingFileId || undefined,
      });

      // Check if this is a duplicate detection result
      if ('duplicate' in uploadResult && uploadResult.duplicate) {
        return successResponse({
          duplicate: true,
          conflictType: uploadResult.conflictType,
          existingFile: uploadResult.existingFile,
          newFile: uploadResult.newFile,
        });
      }

      // Normal upload result - type is narrowed to ChatFileUploadResult
      const successResult = uploadResult as { id: string; filename: string; filepath: string; mimeType: string; size: number };

      // `id` is the stored file's link id and `filepath` its stable URL
      // (`storedFileUrl`), both from the upload itself.
      const filepath = successResult.filepath;

      logger.info('[Chats v1 Files] File uploaded', {
        chatId,
        fileId: successResult.id,
        filename: successResult.filename,
      });

      return successResponse({
        file: chatFilePayload({
          id: successResult.id,
          filename: successResult.filename,
          filepath,
          mimeType: successResult.mimeType,
          size: successResult.size,
        }),
      });
  } catch (error) {
    if (error instanceof RequestBodyParseError) {
      // A cancel partway through the body breaks its parsing. Any other error
      // is a real one, whether or not the client is still there.
      if (req.signal.aborted) return uploadCancelled(chatId, error);
      // A body that is not multipart form data is the caller's mistake (#221).
      logger.debug('[Chats v1 Files] Upload body is not multipart form data', { chatId });
      return badRequest(error.message);
    }
    const refused = storeRefusalResponse(error, 'upload file', { chatId });
    if (refused) return refused;
    logger.error('[Chats v1 Files] Error uploading chat file', { chatId }, error as Error);

    if (error instanceof Error) {
      // Return validation errors with 400
      if (
        error.message.includes('Invalid file type') ||
        error.message.includes('File size exceeds')
      ) {
        return badRequest(publicErrorMessage(error));
      }
    }

    return serverError('Failed to upload file');
  }
}

/** The end of an upload whose client has gone. No one reads the answer. */
function uploadCancelled(chatId: string, error?: unknown): ApiResponse {
  logger.debug('[Chats v1 Files] Upload cancelled by the client', {
    chatId,
    ...(error === undefined ? {} : { error: getErrorMessage(error) }),
  });
  return badRequest('Upload cancelled');
}

/**
 * The one shape every file this route hands back takes, whether it was
 * uploaded, linked from the library, or attached from a document store.
 * `url` is always the same value as `filepath`; both are kept because clients
 * read both.
 */
function chatFilePayload(entry: {
  id: string;
  filename: string;
  filepath: string;
  mimeType: string;
  size: number;
  type?: 'mountFile';
}) {
  return {
    id: entry.id,
    filename: entry.filename,
    filepath: entry.filepath,
    mimeType: entry.mimeType,
    size: entry.size,
    url: entry.filepath,
    ...(entry.type ? { type: entry.type } : {}),
  };
}

/**
 * Handle a "Librarian announces an attachment" request from the picker.
 *
 * The body is `{ mountPointId, relativePath }`. Resolves to a doc_mount_files
 * row, posts a Librarian announcement message carrying the row's id as a
 * message-level attachment, and returns the file metadata + the announcement
 * message id so the chat UI can refresh.
 *
 * No mount-link table is involved — the announcement message *is* the
 * attachment record. The existing assistant-attachment walker surfaces it to
 * the LLM, and the resolver in `lib/chat-files.ts` turns the id into bytes.
 */
/** A store file attached whole: a blob, or an SVG its store keeps as a document. */
interface AttachedStoreFile extends CaptionTarget {
  storedMimeType: string;
  description: string;
  filename: string;
  sizeBytes: number;
  readBytes: () => Promise<Buffer | null>;
}

/** Where the description in an attach announcement came from (it is logged). */
type AttachDescriptionSource =
  | 'kept-image-markdown'
  | 'stored-caption'
  | 'persisted'
  | 'vision-llm-generated'
  | 'empty';

interface AttachDescription {
  description: string;
  source: AttachDescriptionSource;
}

const NO_DESCRIPTION: AttachDescription = { description: '', source: 'empty' };

/**
 * The description to announce an attached image with: the caption on its link;
 * else one already on file (the prompt that generated it), used as it is and
 * not saved as a caption; else a fresh one from the configured
 * imageDescriptionProfile, saved as the caption. Empty on failure.
 *
 * Reused at every attach so vision providers and non-vision providers can
 * both find the description in the announcement message body.
 */
async function ensureImageDescription(
  repos: RepositoryContainer,
  userId: string,
  chatId: string,
  attached: AttachedStoreFile,
): Promise<AttachDescription> {
  if (!attached.storedMimeType.toLowerCase().startsWith('image/')) {
    return NO_DESCRIPTION;
  }
  const existing = attached.description?.trim();
  const logIds = { linkId: attached.linkId, blobId: attached.blobId };
  if (existing) {
    return { description: existing, source: 'stored-caption' };
  }

  let bytes: Buffer | null = null;
  try {
    bytes = await attached.readBytes();
  } catch (err) {
    logger.warn('[Chats v1 Files] Failed to read blob bytes for description', {
      ...logIds,
      error: getErrorMessage(err),
    });
    return NO_DESCRIPTION;
  }
  if (!bytes) {
    return NO_DESCRIPTION;
  }

  const fileAttachment: FileAttachment = {
    // A link id: the lookup of a description already on file goes by it (#903).
    id: attached.linkId,
    filename: attached.filename,
    mimeType: attached.storedMimeType,
    size: attached.sizeBytes,
    data: bytes.toString('base64'),
  };

  const result = await generateImageDescription(fileAttachment, repos, userId, { chatId });
  if (result.type !== 'image_description' || !result.imageDescription) {
    logger.warn('[Chats v1 Files] Image description generation did not return a description', {
      ...logIds,
      resultType: result.type,
      error: result.error,
    });
    return NO_DESCRIPTION;
  }

  const description = result.imageDescription.trim();
  if (result.processingMetadata?.reusedPersistedDescription) {
    logger.debug('[Chats v1 Files] Using the description already on file; no vision call', {
      ...logIds,
      descriptionLength: description.length,
    });
    return { description, source: 'persisted' };
  }

  try {
    await writeCaption(attached, description, repos);
    logger.info('[Chats v1 Files] Cached generated image description on the file', {
      ...logIds,
      descriptionLength: description.length,
      descriptionProfileId: result.processingMetadata?.descriptionProfileId,
    });
  } catch (err) {
    logger.warn('[Chats v1 Files] Failed to persist generated description', {
      ...logIds,
      error: getErrorMessage(err),
    });
  }
  return { description, source: 'vision-llm-generated' };
}

/**
 * Attach a native-text document (a `.md`/`.txt`/`.json` in a database store,
 * held in doc_mount_documents with no blob). Posts the same Librarian
 * announcement as the blob path — the Librarian catalogue entry, not the bytes,
 * is what rides into chat history — carrying the link id so the assistant
 * attachment walker and loadChatFilesForLLM can resolve it back to text.
 */
async function handleAttachMountDocument(
  repos: RepositoryContainer,
  chatId: string,
  mountPointId: string,
  relativePath: string,
  mountFile: DocMountFileLinkWithContent,
  mimeType: string,
): Promise<ApiResponse> {
  const mountPoint = await repos.docMountPoints.findById(mountPointId);
  const mountPointName = mountPoint?.name ?? null;
  const displayTitle = mountFile.originalFileName || mountFile.fileName;

  const announcement = await postLibrarianAttachAnnouncement({
    chatId,
    displayTitle,
    filePath: relativePath,
    mountPoint: mountPointName,
    mountFileId: mountFile.id,
    mimeType,
    description: '',
  });

  if (!announcement) {
    return serverError('Failed to post Librarian attachment announcement');
  }

  const url = buildMountFileItemUrl(mountPointId, relativePath);

  logger.info('[Chats v1 Files] Mount-point document attached via Librarian', {
    chatId,
    mountFileId: mountFile.id,
    mountPointId,
    relativePath,
    announcementMessageId: announcement.id,
    mimeType,
  });

  return successResponse({
    file: chatFilePayload({
      id: mountFile.id,
      filename: displayTitle,
      filepath: url,
      mimeType,
      size: mountFile.fileSizeBytes,
      type: 'mountFile',
    }),
    announcement: {
      id: announcement.id,
      createdAt: announcement.createdAt,
    },
  });
}

async function handleAttachMountFile(
  req: Request,
  repos: RepositoryContainer,
  userId: string,
  chatId: string,
): Promise<ApiResponse> {
  const { mountPointId, relativePath } = AttachMountFileSchema.parse(await req.json());

  const mountFile = await repos.docMountFiles.findByMountPointAndPath(mountPointId, relativePath);
  if (!mountFile) {
    return notFound('Mount-point file');
  }

  // The door of the store comes before what the file says of itself. What the database
  // holds for a store that is out of sight is not attached either: a model would read it.
  const outOfSight = await whyOutOfSight(mountPointId);
  if (outOfSight) {
    logger.info('[Chats v1 Files] Refused to attach a file of a store that is out of sight', { chatId, mountPointId, outOfSight });
    return refusalResponse(new StoreOutOfSightError(STORE_OUT_OF_SIGHT[outOfSight]));
  }

  // Attaching hands the file to the characters of the chat, and the Librarian's
  // note names its path. The person asked, so they are told why not.
  if (await documentHiddenFromCharacters(mountPointId, relativePath)) {
    logger.info('[Chats v1 Files] Refused to attach a file that is closed to characters', { chatId, mountPointId, linkId: mountFile.id });
    return badRequest(
      'This file is closed to characters, so it cannot be attached to a chat. '
      + 'A file in a Disguises folder is always closed; elsewhere, remove "character_read: false" from the top of the file to open it.',
    );
  }

  const blob = await repos.docMountBlobs.findByMountPointAndPath(mountPointId, relativePath);
  // An SVG its store keeps as a document is attached as the picture it is.
  const svgDocument = !blob && isStoredSvgDocument(mountFile);
  if (!blob && !svgDocument) {
    // Native-text files (.md/.txt/.json) PUT into a database store become
    // documents (doc_mount_documents, no blob row). The picker lists them, so a
    // blob-only attach path 404'd on exactly those documents (Bug 38). Serve the
    // document to the Librarian instead — its text is what the LLM needs, and
    // loadMountFileAsAttachment resolves the same document back to bytes.
    const textMime = nativeTextAttachmentMime(relativePath);
    const document = textMime
      ? await repos.docMountDocuments.findByFileId(mountFile.fileId)
      : null;
    if (document && textMime) {
      return handleAttachMountDocument(repos, chatId, mountPointId, relativePath, mountFile, textMime);
    }
    logger.warn('[Chats v1 Files] Mount file has no blob or document row, refusing to attach', {
      chatId,
      mountPointId,
      relativePath,
    });
    return notFound('Mount-point file blob');
  }

  const attached: AttachedStoreFile = blob
    ? {
        linkId: blob.linkId,
        fileId: blob.fileId,
        blobId: blob.id,
        storedMimeType: blob.storedMimeType,
        description: blob.description,
        filename: blob.originalFileName || mountFile.fileName,
        sizeBytes: blob.sizeBytes,
        readBytes: () => repos.docMountBlobs.readData(blob.id),
      }
    : {
        linkId: mountFile.id,
        fileId: mountFile.fileId,
        blobId: null,
        storedMimeType: storedMimeTypeOf(mountFile),
        description: mountFile.description ?? '',
        filename: storedFileNameOf(mountFile),
        sizeBytes: mountFile.fileSizeBytes,
        readBytes: async () => (await readStoredFileBytes(mountFile))?.bytes ?? null,
      };
  logger.debug('[Chats v1 Files] Attaching a store file whole', {
    chatId,
    linkId: attached.linkId,
    mimeType: attached.storedMimeType,
    svgDocument,
  });

  const mountPoint = await repos.docMountPoints.findById(mountPointId);
  const mountPointName = mountPoint?.name ?? null;

  // For kept images (anything in a `photos/` folder) the link's extractedText
  // already carries the original generation prompt, scene snapshot, and
  // saver caption — built by keep_image / save-image-to-album. Surface that
  // verbatim instead of running the vision LLM on top of what is, by
  // construction, a richer description than vision could produce.
  let described = NO_DESCRIPTION;
  if (await isInAlbum({ mountPointId, relativePath }, repos)) {
    const fromMarkdown = buildAttachDescriptionFromKeptImage(mountFile.extractedText);
    if (fromMarkdown) {
      described = { description: fromMarkdown, source: 'kept-image-markdown' };
    }
  }
  if (!described.description) {
    described = await ensureImageDescription(repos, userId, chatId, attached);
  }
  const { description, source: descriptionSource } = described;

  const announcement = await postLibrarianAttachAnnouncement({
    chatId,
    displayTitle: attached.filename,
    filePath: relativePath,
    mountPoint: mountPointName,
    mountFileId: mountFile.id,
    mimeType: attached.storedMimeType,
    description,
  });

  if (!announcement) {
    return serverError('Failed to post Librarian attachment announcement');
  }

  const url = buildMountBlobUrl(mountPointId, relativePath);

  logger.info('[Chats v1 Files] Mount-point file attached via Librarian', {
    chatId,
    mountFileId: mountFile.id,
    mountPointId,
    relativePath,
    announcementMessageId: announcement.id,
    descriptionIncluded: description.length > 0,
    descriptionSource,
  });

  return successResponse({
    file: chatFilePayload({
      id: mountFile.id,
      filename: attached.filename,
      filepath: url,
      mimeType: attached.storedMimeType,
      size: attached.sizeBytes,
      type: 'mountFile',
    }),
    announcement: {
      id: announcement.id,
      createdAt: announcement.createdAt,
    },
  });
}

/**
 * GET /api/v1/chats/[id]/files - List files for a chat (includes uploaded files and generated images)
 */
export const GET = createContextParamsHandler<{ id: string }>(
  async (req: Request, { repos }, { id: chatId }) => {
    try {
      // Verify chat belongs to user
      const chat = await repos.chats.findById(chatId);

      if (!chat) {
        return notFound('Chat');
      }

      // The stored files filed for this chat (subjects of their links, what
      // `files.linkedTo` held), with their meta (refactor 4.17 Phase 8).
      const chatFiles = await findStoredFilesBySubject(chatId, repos);

      type ChatFilesEntry = {
        id: string;
        filename: string;
        filepath: string;
        mimeType: string;
        size: number;
        url: string;
        createdAt: string;
        type: 'chatFile' | 'generatedImage' | 'mountFile';
      };

      const allFiles: ChatFilesEntry[] = chatFiles.map(({ linkId, link, meta }) => ({
        id: linkId,
        filename: storedFileNameOf(link),
        filepath: storedFileUrl(linkId),
        mimeType: storedMimeTypeOf(link),
        size: link.fileSizeBytes,
        url: storedFileUrl(linkId),
        createdAt: meta?.createdAt ?? link.createdAt,
        type: meta?.source === 'GENERATED' ? 'generatedImage' : 'chatFile',
      }));

      // Mount-file attachments are recorded only on Librarian announcement
      // messages (no link table). The walk that resolves them lives in
      // `lib/photos/chat-gallery.ts` alongside the chat gallery's own passes,
      // so this listing and the gallery can never disagree about which
      // attachments a message carries.
      // A message attachment names the link, so a file filed for the chat and
      // also attached to a message is listed once.
      const seenIds = new Set(chatFiles.map((f) => f.linkId));
      // A message read that fails costs the mount-file attachments and nothing
      // else; the linked files are already in hand and are the better half of
      // the answer. This listing has always degraded rather than 500'd here.
      const events = await readOr(
        [], () => repos.chats.getMessages(chatId), 'the files of the chat are listed without those only a message carries',
      );
      const mountAttachments = await resolveMessageAttachmentEntries(events, repos, {
        skipIds: seenIds,
      });
      for (const attachment of mountAttachments) {
        allFiles.push({
          id: attachment.id,
          filename: attachment.filename,
          filepath: attachment.url,
          mimeType: attachment.mimeType,
          size: attachment.size,
          url: attachment.url,
          createdAt: attachment.createdAt,
          type: 'mountFile',
        });
      }
      logger.debug('[Chats v1 Files] Resolved mount-file attachments', {
        chatId,
        filedFiles: chatFiles.length,
        mountAttachments: mountAttachments.length,
      });

      // Sort by creation time, newest first
      allFiles.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      return successResponse({
        files: allFiles,
      });
    } catch (error) {
      logger.error('[Chats v1 Files] Error listing chat files', { chatId }, error as Error);
      return serverError('Failed to list files');
    }
  }
);
