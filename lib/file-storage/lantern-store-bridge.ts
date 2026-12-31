/**
 * Lantern Backgrounds Store Bridge
 *
 * Holds the singleton global "Lantern Backgrounds" database-backed document
 * store — the home for generated story backgrounds and ad-hoc image-tool
 * output when there's no project context to land them in. The mount-point id
 * is persisted in `instance_settings.lanternBackgroundsMountPointId` (provisioned
 * by `provision-lantern-backgrounds-mount-v1`); callers should not look it up
 * via name.
 *
 * Layout inside the mount:
 *
 *   generated/<safeFilename>   — story-background job output
 *   tool/<safeFilename>        — generic `generate_image` tool output, plus
 *                                the `/api/v1/images?action=generate` route
 *
 * Returns the same `mount-blob:{mountPointId}:{blobId}` shim the project and
 * character bridges use, so existing `FileStorageManager` read/delete paths
 * resolve the bytes without change.
 *
 * @module file-storage/lantern-store-bridge
 */

import { getLanternBackgroundsMountPointId } from '@/lib/instance-settings';
import { sanitizeLeafName } from './bridge-path-helpers';
import { requireInstanceStore, resolveInstanceStore, writeStoreBlob, type StoredBlob } from './store-blob';
import { isJobChild } from '@/lib/process/runtime';
import type { LinkMetaWrite } from '@/lib/schemas/mount-index.types';
import { linkMetaWriteOf } from './link-meta-write';
import { guardStoreWriteById } from '@/lib/mount-index/store-write-guard';

interface LanternStoreTarget {
  mountPointId: string;
}

/**
 * Look up the global Lantern Backgrounds mount, if provisioned. Returns null
 * when the migration hasn't yet run, the mount row has been deleted, or the
 * store is in a folder.
 */
export function getLanternBackgroundsStore(): Promise<LanternStoreTarget | null> {
  return resolveInstanceStore(getLanternBackgroundsMountPointId, 'Lantern Backgrounds');
}

interface WriteLanternBackgroundInput extends LinkMetaWrite {
  filename: string;
  content: Buffer;
  contentType: string;
  /** Top-level folder inside the mount. */
  subfolder: 'generated' | 'tool';
  description?: string;
}

/**
 * Refuse a picture the Lantern Backgrounds store cannot take, before a provider
 * is asked, and paid, to draw it. Throws what the write would. A read, so the
 * job child asks it itself.
 */
export async function guardLanternStore(door: string): Promise<void> {
  const target = await requireInstanceStore('lanternBackgroundsMountPointId', 'Lantern Backgrounds');
  await guardStoreWriteById(target.mountPointId, 'write', { door });
}

/**
 * Write a generated image into the Lantern Backgrounds mount. Throws, saying
 * what is in the way, when the store is not there or is in a folder
 * (`requireInstanceStore`); a caller need not look first. Image bytes that sharp can decode are transcoded to WebP.
 */
export async function writeLanternBackgroundToMountStore(
  input: WriteLanternBackgroundInput
): Promise<StoredBlob> {
  // In the forked job child the DB connection is readonly and writes are
  // buffered (no read-your-writes). The `linkBlobContent` insert below returns
  // a server-generated `blobId` (deduped by sha, so it may reference a
  // pre-existing blob) that gets baked into the returned `storageKey` and
  // persisted into `files.create`; a buffered/synthetic id would dangle. Route
  // the whole write to the parent's RW connection via host-RPC and return the
  // real result. Mirrors `FileStorageManager.uploadFile`.
  if (isJobChild()) {
    const { callHost } = await import('@/lib/background-jobs/child/host-rpc-client');
    return callHost<StoredBlob>(
      'writeLanternBackgroundToMountStore',
      input,
    );
  }

  const target = await requireInstanceStore('lanternBackgroundsMountPointId', 'Lantern Backgrounds');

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
  });
}
