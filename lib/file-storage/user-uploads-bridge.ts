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
 *   recovered/<safeFilename>      — stray files found loose in `files/` and kept
 *                                   (`lib/files/stray-files.ts`)
 *
 * Returns the same `mount-blob:{mountPointId}:{blobId}` shim the project,
 * character, and Lantern bridges use, so existing `FileStorageManager` read /
 * delete paths resolve the bytes without change.
 *
 * @module file-storage/user-uploads-bridge
 */

import { getUserUploadsMountPointId } from '@/lib/instance-settings';
import { sanitizeLeafName } from './bridge-path-helpers';
import { resolveInstanceStore, writeStoreBlob, type StoredBlob } from './store-blob';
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
 * when the migration hasn't yet run or the mount row has been deleted.
 */
export function getUserUploadsStore(): Promise<UserUploadsTarget | null> {
  return resolveInstanceStore(getUserUploadsMountPointId, 'Quilltap Uploads');
}

interface WriteUserUploadInput extends LinkMetaWrite {
  filename: string;
  content: Buffer;
  contentType: string;
  subfolder: UserUploadsSubfolder;
  description?: string;
}

/**
 * Write a file into the Quilltap Uploads mount. Caller must have verified
 * provisioning via `getUserUploadsStore()`; this throws otherwise. Image
 * bytes that sharp can decode are transcoded to WebP — same policy as the
 * other bridges. Non-image uploads (PDFs, text, archives) are stored as-is,
 * and their text is indexed so the doc tools and search can read them.
 */
export async function writeUserUploadToMountStore(
  input: WriteUserUploadInput
): Promise<StoredBlob> {
  const target = await getUserUploadsStore();
  if (!target) {
    throw new Error('Quilltap Uploads mount has not been provisioned');
  }

  const safeName = sanitizeLeafName(input.filename);
  return writeStoreBlob({
    mountPointId: target.mountPointId,
    relativePath: `${input.subfolder}/${safeName}`,
    content: input.content,
    contentType: input.contentType,
    originalFileName: safeName,
    description: input.description,
    ...linkMetaWriteOf(input),
    collision: 'unique-suffix',
    indexText: true,
    // Restore, import and stray-file recovery put files back through here, so
    // a disabled Uploads store still takes them; only a conversion in flight
    // refuses (#424).
    allowDisabledStore: true,
  });
}
