/**
 * Library File Byte Writer
 *
 * The one routing rule for bytes that are about to become a `files` row:
 * project-bound files land in their project's own document store (via
 * `FileStorageManager.uploadFile` → project-store-bridge); project-less files
 * land in the Quilltap Uploads mount under the caller's subfolder, never the
 * legacy `_general/` catch-all on disk.
 *
 * Chat attachments, `.qtap` file-library imports, and backup restore all
 * follow it, and all three must record what the bridge *stored* — MIME type,
 * size, sha256 — rather than what they handed in: either bridge may transcode
 * bitmaps to WebP, and a `files.sha256` naming bytes that were never stored is
 * bug 117 (a FileEntry that cannot be joined to the mount blob it points at).
 *
 * @module file-storage/library-file-writer
 */

import type { DocumentPolicy } from '@/lib/doc-edit/document-policy';
import { logger as baseLogger } from '@/lib/logger';
import { fileStorageManager } from './manager';
import { writeUserUploadToMountStore, type UserUploadsSubfolder } from './user-uploads-bridge';
import type { LinkMetaWrite } from '@/lib/schemas/mount-index.types';
import { linkMetaWriteOf } from './link-meta-write';

const logger = baseLogger.child({ module: 'file-storage:library-file-writer' });

export interface WriteLibraryFileBytesInput extends LinkMetaWrite {
  filename: string;
  content: Buffer;
  /** The caller's best guess at the MIME type; the bridge may transcode. */
  contentType: string;
  /** Owning project, or null/undefined for a project-less file. */
  projectId?: string | null;
  /** Folder inside the project store (defaults to `/`); ignored when project-less. */
  folderPath?: string | null;
  /** Quilltap Uploads subfolder for a project-less file. */
  subfolder: UserUploadsSubfolder;
  /**
   * File a project-less file under `subfolder/<folderPath>` instead of
   * `subfolder/` alone, so the folder it was filed under lives on its link's
   * path (the `.qtap` import, refactor 4.17 Phase 8 part 2). Off: the folder
   * is used for a project file only, as before.
   */
  keepFolderInUploads?: boolean;
  /** The link's caption (an imported or restored file's description). */
  description?: string;
  /** What closed an imported file where it came from (`StoreFileInput.closedAs`); its link is made closed. */
  closedAs?: DocumentPolicy;
}

/** What the bridge actually persisted — the values a `files` row must carry. */
export interface WriteLibraryFileBytesResult {
  storageKey: string;
  storedMimeType: string;
  sizeBytes: number;
  sha256: string;
  /** The link the write created; a `files` row records it as `mountLinkId`. */
  linkId: string;
}

/**
 * `subfolder/<folder>` for a project-less file filed under a folder, or null
 * at the root (the file goes to `subfolder/` alone). The folder is made safe
 * by the bridge.
 */
function uploadsSubfolderPath(subfolder: UserUploadsSubfolder, folderPath: string | null | undefined): string | null {
  const folder = (folderPath ?? '').replace(/^\/+|\/+$/g, '');
  return folder ? `${subfolder}/${folder}` : null;
}

/**
 * Write file bytes through whichever bridge owns them and report the stored
 * identity. Throws whatever the bridge throws (a missing project store, an
 * unprovisioned uploads mount) — callers decide whether that fails the row or
 * the whole operation.
 */
export async function writeLibraryFileBytes(
  input: WriteLibraryFileBytesInput
): Promise<WriteLibraryFileBytesResult> {
  const { filename, content, contentType, projectId, subfolder } = input;

  logger.debug('Writing library file bytes', {
    filename,
    projectId: projectId ?? null,
    subfolder,
    keepFolderInUploads: input.keepFolderInUploads === true,
    folderPath: input.folderPath ?? null,
    sizeBytes: content.length,
  });

  // The link's meta and subjects ride with the bytes; the bridge writes them
  // beside the link in the parent (refactor 4.17 Phase 7).
  const metaWrite = linkMetaWriteOf(input);
  const uploadsFolder = !projectId && input.keepFolderInUploads ? uploadsSubfolderPath(subfolder, input.folderPath) : null;
  const written = projectId
    ? await fileStorageManager.uploadFile({
        filename,
        content,
        contentType,
        projectId,
        folderPath: input.folderPath || '/',
        ...(input.description ? { description: input.description } : {}),
        ...(input.closedAs ? { closedAs: input.closedAs } : {}),
        ...metaWrite,
      })
    : await writeUserUploadToMountStore({
        filename,
        content,
        contentType,
        subfolder,
        ...(uploadsFolder ? { folder: uploadsFolder } : {}),
        ...(input.description ? { description: input.description } : {}),
        ...(input.closedAs ? { closedAs: input.closedAs } : {}),
        ...metaWrite,
      });

  return {
    storageKey: written.storageKey,
    storedMimeType: written.storedMimeType,
    sizeBytes: written.sizeBytes,
    sha256: written.sha256,
    linkId: written.linkId,
  };
}
