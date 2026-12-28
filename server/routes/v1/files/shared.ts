import type { RequestContext } from '@/lib/api/middleware';
import { storedFileUrl } from '@/lib/files/stored-file-ref';
import { fileStorageManager } from '@/lib/file-storage/manager';
import { writeUserUploadToMountStore } from '@/lib/file-storage/user-uploads-bridge';
import { normalizeFolderPath, validateFolderPath } from '@/lib/files/folder-utils';
import { findOverwritten } from '@/lib/files/overwrite-utils';
import { replaceStoredFile } from '@/lib/files/replace-stored-file';
import { linkMetaFromFileRow } from '@/lib/files/link-meta-from-row';
import { folderPathOfLink } from '@/lib/files/refiled-folder';
import { storedFileNameOf, storedMimeTypeOf, type StoredFileRecord } from '@/lib/files/stored-file-records';
import { logger } from '@/lib/logger';
import type { FileCategory, LinkMetaCategory } from '@/lib/schemas/mount-index.types';
import type { StoredFileEntry } from '@/lib/api/contract/responses/files';
import type { ArchiveBundleSidecar } from '@/lib/characters/archive-bundles';

/**
 * A stored file as the Files API answers with it (refactor 4.17 Phase 8 part
 * 2): its link and meta. `id` and `fileId` are both the link id (no `files`
 * row describes a file stored from then on). `projectId` is the project whose
 * own store holds it (null elsewhere); `folderPath` is its folder in its
 * store unless the caller knows better; `description` its caption.
 */
export function serializeStoredFile(
  record: StoredFileRecord,
  extras: { projectId: string | null; folderPath?: string; description?: string | null },
): StoredFileEntry {
  const { link, meta } = record;
  const name = storedFileNameOf(link);
  return {
    id: record.linkId,
    fileId: record.linkId,
    originalFilename: name,
    filename: name,
    filepath: storedFileUrl(record.linkId),
    mimeType: storedMimeTypeOf(link),
    size: link.fileSizeBytes,
    category: meta?.category ?? (storedMimeTypeOf(link).startsWith('image/') ? 'IMAGE' : 'DOCUMENT'),
    description: extras.description !== undefined ? extras.description : (link.description || null),
    projectId: extras.projectId,
    folderPath: extras.folderPath ?? folderPathOfLink(link.relativePath),
    width: meta?.width ?? null,
    height: meta?.height ?? null,
    fileStatus: 'ok',
    createdAt: link.createdAt,
    updatedAt: link.updatedAt,
  };
}

/** The folder an archive bundle is listed under (where its `files` row was filed before 4.18). */
export const ARCHIVE_BUNDLE_FOLDER = '/archives/';

/**
 * An archive bundle as the Files API answers with it, from its `bundle.json`
 * sidecar (refactor 4.17 file identity spec §5.7): `id` and `fileId` are the
 * bundle's id (`characters.archiveFileId`), its bytes are served at
 * `/api/v1/files/<id>`, `size` is the encrypted size on disk.
 */
export function serializeArchiveBundle(bundle: ArchiveBundleSidecar): StoredFileEntry {
  return {
    id: bundle.id,
    fileId: bundle.id,
    originalFilename: bundle.originalFilename,
    filename: bundle.originalFilename,
    filepath: storedFileUrl(bundle.id),
    mimeType: bundle.mimeType,
    size: bundle.size,
    category: 'ARCHIVE',
    description: null,
    projectId: null,
    folderPath: ARCHIVE_BUNDLE_FOLDER,
    width: null,
    height: null,
    fileStatus: 'ok',
    createdAt: bundle.createdAt,
    updatedAt: bundle.updatedAt,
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
  category: LinkMetaCategory;
  linkedTo: string[];
  tags: string[];
  overwriteLogMessage: string;
  createLogMessage: string;
}

export async function saveFileEntry(options: SaveFileEntryOptions): Promise<{
  fileEntry: StoredFileEntry;
  statusCode: number;
}> {
  const sanitizedFilename = sanitizeFilename(options.filename);

  // A same-named file already filed where this upload lands is replaced, and
  // the upload answers 200. It keeps its id. Null when it went meanwhile: the
  // upload is then a new file.
  const overwritten = await findOverwritten(options.ctx.repos, {
    projectId: options.projectId,
    folderPath: options.folderPath,
    filename: sanitizedFilename,
    category: options.category,
  });
  const replaced = overwritten && await replaceStoredFile(overwritten.linkId, {
    content: options.contentBuffer,
    contentType: options.mimeType,
    filename: sanitizedFilename,
    category: options.category,
    addSubjects: options.linkedTo,
    addTags: options.tags,
  });

  // Project-bound files keep flowing through FSM (which resolves to the
  // project-store-bridge), filed under the chosen folder. Project-less
  // uploads land in the Quilltap Uploads mount under the chosen folder (at
  // the root: uploads/, images under images/), not the catch-all _general/. The bridges transcode bitmap
  // uploads to WebP; the answer reports what was stored, not what came in.
  // The file's record is its link's meta and subjects, written beside it in
  // the parent (refactor 4.17 Phase 7); no `files` row (Phase 8 part 2).
  const linkMeta = linkMetaFromFileRow({ source: 'UPLOADED', category: options.category, linkedTo: options.linkedTo, tags: options.tags });
  let storedMimeType: string;
  let storedSize: number;
  let mountLinkId: string;
  if (replaced) {
    storedMimeType = replaced.storedMimeType;
    storedSize = replaced.sizeBytes;
    mountLinkId = replaced.linkId;
  } else if (options.projectId) {
    const uploaded = await fileStorageManager.uploadFile({
      filename: sanitizedFilename,
      content: options.contentBuffer,
      contentType: options.mimeType,
      projectId: options.projectId,
      folderPath: options.folderPath,
      ...linkMeta,
    });
    storedMimeType = uploaded.storedMimeType;
    storedSize = uploaded.sizeBytes;
    mountLinkId = uploaded.linkId;
  } else {
    // A project-less upload is filed under the folder it names, from the
    // Uploads root; at the root it goes to `images/` or `uploads/` as before.
    const subfolder = options.category === 'IMAGE' ? 'images' : 'uploads';
    const written = await writeUserUploadToMountStore({
      filename: sanitizedFilename,
      content: options.contentBuffer,
      contentType: options.mimeType,
      subfolder,
      folder: options.folderPath,
      ...linkMeta,
    });
    storedMimeType = written.storedMimeType;
    storedSize = written.sizeBytes;
    mountLinkId = written.linkId;
  }

  const now = new Date().toISOString();
  const fileEntry: StoredFileEntry = {
    id: mountLinkId,
    fileId: mountLinkId,
    originalFilename: sanitizedFilename,
    filename: sanitizedFilename,
    filepath: storedFileUrl(mountLinkId),
    mimeType: storedMimeType,
    size: storedSize,
    category: options.category,
    description: replaced && !replaced.changed ? overwritten?.link.description || null : null,
    projectId: options.projectId,
    // The folder asked for: the folder the link is filed under.
    folderPath: options.folderPath,
    width: null,
    height: null,
    fileStatus: 'ok',
    createdAt: replaced && overwritten ? overwritten.link.createdAt : now,
    updatedAt: now,
  };

  logger.info(replaced ? options.overwriteLogMessage : options.createLogMessage, {
    linkId: mountLinkId,
    filename: sanitizedFilename,
    mimeType: storedMimeType,
    size: storedSize,
    userId: options.ctx.user.id,
  });

  return {
    fileEntry,
    statusCode: replaced ? 200 : 201,
  };
}

function sanitizeFilename(filename: string): string {
  return filename.replace(/[/\\:*?"<>|]/g, '_');
}