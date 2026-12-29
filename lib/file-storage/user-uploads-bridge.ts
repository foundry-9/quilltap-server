/**
 * Quilltap Uploads Store Bridge
 *
 * Holds the singleton global "Quilltap Uploads" database-backed document
 * store — the home for files produced outside of any project context:
 * chat attachments in project-less chats, pasted/drag-dropped images,
 * capabilities reports, and restored backup files whose original
 * `projectId` was null. Replaces the legacy `<filesDir>/_general/`
 * catch-all on disk.
 *
 * The mount-point id is persisted in `instance_settings.userUploadsMountPointId`
 * (provisioned by `provision-user-uploads-mount-v1`); callers should not look
 * it up by name.
 *
 * Layout inside the mount:
 *
 *   chat/<safeFilename>           — attachments uploaded into a chat with no project
 *   images/<safeFilename>         — paste/drag-drop image uploads outside a project
 *   diagnostics/<safeFilename>    — capabilities-report exports
 *   restored/<safeFilename>       — backup-restore replay of project-less files
 *   imported/<safeFilename>       — `.qtap` file-library import of project-less files
 *   imported/<folder>/<safeFilename> — the same, for a file the bundle filed
 *                                   under a folder (refactor 4.17 Phase 8 part 2;
 *                                   `filedFolderPaths` reads the folder back)
 *   uploads/<safeFilename>        — Files API uploads with no project and no folder
 *   <folder>/<safeFilename>       — Files API uploads with no project, filed
 *                                   under the folder they named
 *   recovered/<safeFilename>      — stray files found loose in `files/` and kept
 *                                   (`lib/files/stray-files.ts`)
 *
 * Returns the same `mount-blob:{mountPointId}:{blobId}` shim the project,
 * character, and Lantern bridges use, so existing `FileStorageManager` read /
 * delete paths resolve the bytes without change.
 *
 * @module file-storage/user-uploads-bridge
 */

import type { DocumentPolicy } from '@/lib/doc-edit/document-policy';
import { getUserUploadsMountPointId } from '@/lib/instance-settings';
import { safeStoreFolder, sanitizeLeafName } from './bridge-path-helpers';
import { logger } from '@/lib/logger';
import { requireInstanceStore, resolveInstanceStore, writeStoreBlob, type StoredBlob } from './store-blob';
import type { LinkMetaWrite } from '@/lib/schemas/mount-index.types';
import { linkMetaWriteOf } from './link-meta-write';

interface UserUploadsTarget {
  mountPointId: string;
}

export type UserUploadsSubfolder =
  | 'chat'
  | 'images'
  | 'diagnostics'
  | 'restored'
  | 'imported'
  | 'uploads'
  | 'photos'
  | 'recovered';

/**
 * Look up the global Quilltap Uploads mount, if provisioned. Returns null
 * when the migration hasn't yet run, the mount row has been deleted, or the
 * store is in a folder.
 */
export function getUserUploadsStore(): Promise<UserUploadsTarget | null> {
  return resolveInstanceStore(getUserUploadsMountPointId, 'Quilltap Uploads');
}

/** {@link getUserUploadsStore} for a writer: throws, saying what is in the way (`requireInstanceStore`). */
export function requireUserUploadsStore(): Promise<UserUploadsTarget> {
  return requireInstanceStore('userUploadsMountPointId', 'Quilltap Uploads');
}

interface WriteUserUploadInput extends LinkMetaWrite {
  filename: string;
  content: Buffer;
  contentType: string;
  subfolder: UserUploadsSubfolder;
  /**
   * A folder to file under instead of `subfolder`, as a store path from the
   * Uploads root (`Letters/2026`, `imported/story-backgrounds`); empty or
   * absent files under `subfolder`. Made safe by `safeStoreFolder`.
   */
  folder?: string | null;
  description?: string;
  /** What closed an imported file where it came from (`StoreFileInput.closedAs`); its link is made closed. */
  closedAs?: DocumentPolicy;
}

/**
 * Write a file into the Quilltap Uploads mount. Throws as
 * {@link requireUserUploadsStore} does; a caller need not look first. Image
 * bytes that sharp can decode are transcoded to WebP — same policy as the
 * other bridges. Non-image uploads (PDFs, text, archives) are stored as-is,
 * and their text is indexed so the doc tools and search can read them. A plain
 * `.svg` becomes a document (`svgAsDocument`).
 */
export async function writeUserUploadToMountStore(
  input: WriteUserUploadInput
): Promise<StoredBlob> {
  const target = await requireUserUploadsStore();

  const safeName = sanitizeLeafName(input.filename);
  const folderDir = safeStoreFolder(input.folder) || input.subfolder;
  logger.debug('Writing a file into Quilltap Uploads', {
    mountPointId: target.mountPointId,
    folder: folderDir,
    fileName: safeName,
  });
  return writeStoreBlob({
    mountPointId: target.mountPointId,
    relativePath: `${folderDir}/${safeName}`,
    content: input.content,
    contentType: input.contentType,
    originalFileName: safeName,
    description: input.description,
    ...(input.closedAs ? { closedAs: input.closedAs } : {}),
    ...linkMetaWriteOf(input),
    collision: 'unique-suffix',
    indexText: true,
    svgAsDocument: true,
    // Restore, import and stray-file recovery put files back through here, so
    // a disabled Uploads store still takes them; only a conversion in flight
    // refuses (#424).
    allowDisabledStore: true,
  });
}
