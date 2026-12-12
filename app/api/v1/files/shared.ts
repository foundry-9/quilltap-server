import { randomUUID } from 'crypto';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import type { RequestContext } from '@/lib/api/middleware';
import { storedFileUrl } from '@/lib/files/stored-file-ref';
import { fileStorageManager } from '@/lib/file-storage/manager';
import { writeUserUploadToMountStore } from '@/lib/file-storage/user-uploads-bridge';
import { resolveEffectiveFolderPath, normalizeFolderPath, validateFolderPath } from '@/lib/files/folder-utils';
import { findAndPrepareOverwrite } from '@/lib/files/overwrite-utils';
import { linkMetaFromFileRow } from '@/lib/files/link-meta-from-row';
import { logger } from '@/lib/logger';
import type { FileCategory } from '@/lib/schemas/file.types';
import type { StoredFileEntry } from '@/lib/api/contract/responses/files';

/**
 * A `files` row as the Files API answers with it. `id` is the stored file's
 * link id and `fileId` the row's own id. The link is the one the row records
 * (`mountLinkId`, which every write since 4.17's Phase 3 records), else
 * `linkId` when the caller resolved it (`linkIdsForFileRows`: a row written
 * before then, through its alias). A row no link holds answers with its row
 * id in both.
 */
export function serializeFileEntry(file: any, linkId?: string | null): StoredFileEntry {
  const id: string = file.mountLinkId || linkId || file.id;
  return {
    id,
    fileId: file.id,
    originalFilename: file.originalFilename,
    filename: file.originalFilename,
    filepath: storedFileUrl(id),
    mimeType: file.mimeType,
    size: file.size,
    category: file.category,
    description: file.description,
    projectId: file.projectId,
    folderPath: resolveEffectiveFolderPath(file.folderPath, file.storageKey),
    width: file.width,
    height: file.height,
    fileStatus: file.fileStatus || 'ok',
    createdAt: file.createdAt,
    updatedAt: file.updatedAt,
  };
}

export function normalizeAndValidateFolderPath(rawFolderPath?: string | null):
  | { success: true; folderPath: string }
  | { success: false; error: string } {
  // Validate what the caller sent before normalizing, so a `..` segment is
  // refused rather than silently dropped (#537).
  const validation = validateFolderPath(rawFolderPath || '/');

  if (!validation.isValid) {
    return {
      success: false,
      error: validation.error || 'Invalid folder path',
    };
  }

  return {
    success: true,
    folderPath: normalizeFolderPath(rawFolderPath || '/'),
  };
}

export function inferMimeType(filename: string, detectedMimeType?: string | null): string {
  if (detectedMimeType && detectedMimeType !== 'application/octet-stream') {
    return detectedMimeType;
  }

  const extension = sanitizeFilename(filename).toLowerCase().split('.').pop();
  const mimeMap: Record<string, string> = {
    txt: 'text/plain',
    md: 'text/markdown',
    markdown: 'text/markdown',
    pdf: 'application/pdf',
    json: 'application/json',
    csv: 'text/csv',
  };

  return mimeMap[extension || ''] || 'application/octet-stream';
}

interface SaveFileEntryOptions {
  ctx: RequestContext;
  filename: string;
  contentBuffer: Buffer;
  mimeType: string;
  projectId: string | null;
  folderPath: string;
  category: FileCategory;
  linkedTo: string[];
  tags: string[];
  overwriteLogMessage: string;
  createLogMessage: string;
}

export async function saveFileEntry(options: SaveFileEntryOptions): Promise<{
  fileEntry: any;
  statusCode: number;
}> {
  const sanitizedFilename = sanitizeFilename(options.filename);
  const sha256 = sha256OfBuffer(options.contentBuffer);

  const overwrite = await findAndPrepareOverwrite(options.ctx.repos, {
    userId: options.ctx.user.id,
    projectId: options.projectId,
    folderPath: options.folderPath,
    filename: sanitizedFilename,
  });

  // Project-bound files keep flowing through FSM (which resolves to the
  // project-store-bridge). Project-less uploads land in the Quilltap Uploads
  // mount under uploads/, not the catch-all _general/. The user's chosen
  // folderPath is preserved on the files row for the Files-tab tree UI.
  // The bridges transcode bitmap uploads to WebP; we propagate the stored
  // mime/size so the FileEntry reflects what's on disk, not what came in.
  let storageKey: string;
  let storedMimeType: string;
  let storedSize: number;
  // The link the write created: the row's own path in the store (#401).
  let mountLinkId: string;
  // The new link's meta and subjects, written beside it in the parent
  // (refactor 4.17 Phase 7): an overwritten row keeps its own fields and is
  // repointed at the new link, so its meta is the row's; a new row's is what
  // it is created with below.
  const linkMeta = linkMetaFromFileRow(
    overwrite
      ? overwrite.existingFile
      : { source: 'UPLOADED', category: options.category, linkedTo: options.linkedTo, tags: options.tags },
  );
  if (options.projectId) {
    const uploaded = await fileStorageManager.uploadFile({
      filename: sanitizedFilename,
      content: options.contentBuffer,
      contentType: options.mimeType,
      projectId: options.projectId,
      folderPath: options.folderPath,
      ...linkMeta,
    });
    storageKey = uploaded.storageKey;
    storedMimeType = uploaded.storedMimeType;
    storedSize = uploaded.sizeBytes;
    mountLinkId = uploaded.linkId;
  } else {
    const subfolder = options.category === 'IMAGE' ? 'images' : 'uploads';
    const written = await writeUserUploadToMountStore({
      filename: sanitizedFilename,
      content: options.contentBuffer,
      contentType: options.mimeType,
      subfolder,
      ...linkMeta,
    });
    storageKey = written.storageKey;
    storedMimeType = written.storedMimeType;
    storedSize = written.sizeBytes;
    mountLinkId = written.linkId;
  }

  const fileId = overwrite ? overwrite.fileId : randomUUID();

  if (overwrite) {
    const fileEntry = await options.ctx.repos.files.update(fileId, {
      sha256,
      mimeType: storedMimeType,
      size: storedSize,
      storageKey,
      mountLinkId,
    });

    logger.info(options.overwriteLogMessage, {
      fileId,
      filename: sanitizedFilename,
      mimeType: storedMimeType,
      size: storedSize,
      userId: options.ctx.user.id,
    });

    return {
      fileEntry,
      statusCode: 200,
    };
  }

  const fileEntry = await options.ctx.repos.files.create({
    originalFilename: sanitizedFilename,
    mimeType: storedMimeType,
    size: storedSize,
    sha256,
    source: 'UPLOADED',
    category: options.category,
    storageKey,
    mountLinkId,
    projectId: options.projectId,
    folderPath: options.folderPath,
    linkedTo: options.linkedTo,
    tags: options.tags,
  }, { id: fileId });

  logger.info(options.createLogMessage, {
    fileId,
    filename: sanitizedFilename,
    mimeType: storedMimeType,
    size: storedSize,
    userId: options.ctx.user.id,
  });

  return {
    fileEntry,
    statusCode: 201,
  };
}

function sanitizeFilename(filename: string): string {
  return filename.replace(/[/\\:*?"<>|]/g, '_');
}