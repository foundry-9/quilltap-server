/**
 * Wardrobe Image Bridge
 *
 * Writes a wardrobe item's pictures into the mount that holds the item's
 * `Wardrobe/*.md` — a character vault, a group's or project's official store,
 * or Quilltap General — beside the markdown, keyed by item id so a rename
 * cannot orphan them:
 *
 *   Wardrobe/images/<itemId>/<yyyymmdd-hhmmss>-<kind>.webp
 *
 * (a second picture in the same second is bumped to `… (2).webp`). The write
 * is `writeStoreBlob` with `collision: 'unique-suffix'`, over the ingest
 * chokepoint (`storeMountFile`), which reserves the path it picks, normalizes
 * images to WebP and de-duplicates by sha256 through `linkBlobContent` (an
 * Import-from-image photograph shared by N pieces is one blob behind N
 * links). The returned
 * storageKey is the `mount-blob:{mountPointId}:{blobId}` shim every `files`
 * row reader already understands. This module adds only the path shape and
 * the host-RPC shim.
 *
 * The projection sweep in `vault-projection.ts` touches `.md` documents only,
 * so these blobs are never mistaken for garments and never swept — which is
 * also why they are not renamed or deleted with the item: the item routes
 * remove them explicitly (`lib/wardrobe/item-images.ts`).
 *
 * Writes run on the parent's RW connection. `writeWardrobeItemImage` is
 * reachable from the job child (`WARDROBE_ITEM_IMAGE_GENERATION`, queued by
 * the wardrobe tools) and routes there via host-RPC, the way the avatar and
 * Lantern bridges do: its `blobId` / `linkId` are server-computed and are
 * baked into the `files` row's storageKey, so a buffered synthetic id would
 * dangle. `deleteWardrobeItemImageLink` has no child caller and refuses.
 *
 * @module file-storage/wardrobe-image-bridge
 */

import { guardStoreWriteById } from '@/lib/mount-index/store-write-guard';
import path from 'path';
import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { emitDocumentDeleted } from '@/lib/mount-index/db-store-events';
import { refreshStatsInBackground } from '@/lib/mount-index/refresh-stats';
import { sanitizeLeafName } from './bridge-path-helpers';
import { writeStoreBlob } from './store-blob';
import type { LinkMetaWrite } from '@/lib/schemas/mount-index.types';
import { linkMetaWriteOf } from './link-meta-write';
import { isJobChild } from '@/lib/process/runtime';

const LOG_CONTEXT = 'file-storage.wardrobe-image-bridge';

/** Where an item's pictures live inside its mount. */
const WARDROBE_IMAGES_FOLDER = 'Wardrobe/images';

/**
 * Where an Inventory object's pictures live: the same shape under
 * `Inventory/`. Every function here takes the images folder as an optional
 * last argument (default the wardrobe's), so the Inventory's pictures go
 * through the same bridge.
 */
export const INVENTORY_IMAGES_FOLDER = 'Inventory/images';

export type WardrobeImageKind = 'generated' | 'uploaded' | 'imported';

/** `Wardrobe/images/<itemId>` — the folder holding one item's pictures. */
function wardrobeItemImageFolder(itemId: string, imagesFolder: string = WARDROBE_IMAGES_FOLDER): string {
  return `${imagesFolder}/${sanitizeLeafName(itemId)}`;
}

/** The mount-relative path of one picture, from its item id and leaf name. */
export function wardrobeItemImagePath(
  itemId: string,
  leafName: string,
  imagesFolder: string = WARDROBE_IMAGES_FOLDER,
): string {
  return `${wardrobeItemImageFolder(itemId, imagesFolder)}/${leafName}`;
}

/** `20261007-142233` — UTC, sortable, filename-safe. */
function timestampStem(now: Date): string {
  const iso = now.toISOString(); // 2026-10-07T14:22:33.000Z
  return `${iso.slice(0, 10).replace(/-/g, '')}-${iso.slice(11, 19).replace(/:/g, '')}`;
}

function refuseInJobChild(operation: string): void {
  if (isJobChild()) {
    throw new Error(
      `${operation} is parent-process only; wardrobe image links are removed from API routes, never from the job child`,
    );
  }
}

export interface WriteWardrobeItemImageInput extends LinkMetaWrite {
  mountPointId: string;
  itemId: string;
  kind: WardrobeImageKind;
  content: Buffer;
  contentType: string;
  description?: string;
  /**
   * Re-use an exact leaf name (transfer re-linking keeps the source's; the
   * write upserts there). When omitted, a fresh `<timestamp>-<kind>.webp` is
   * minted and bumped on collision.
   */
  leafName?: string;
  /** The images folder (default `Wardrobe/images`; the Inventory passes its own). */
  imagesFolder?: string;
}

export interface WriteWardrobeItemImageResult {
  storageKey: string;
  linkId: string;
  blobId: string;
  relativePath: string;
  /** The leaf the link landed on — what the `files` row records as `originalFilename`. */
  leafName: string;
  storedMimeType: string;
  sha256: string;
  sizeBytes: number;
}

/**
 * Write one picture for `itemId` into `mountPointId`. The caller resolves the
 * mount (and, for an archived character, lets `resolveWardrobeMount` refuse).
 */
export async function writeWardrobeItemImage(
  input: WriteWardrobeItemImageInput,
): Promise<WriteWardrobeItemImageResult> {
  if (isJobChild()) {
    const { callHost } = await import('@/lib/background-jobs/child/host-rpc-client');
    logger.debug('[WardrobeImageBridge] Routing wardrobe image write to the parent', {
      context: LOG_CONTEXT,
      mountPointId: input.mountPointId,
      itemId: input.itemId,
    });
    return callHost<WriteWardrobeItemImageResult>('writeWardrobeItemImage', input);
  }

  const folder = wardrobeItemImageFolder(input.itemId, input.imagesFolder);
  // A fresh picture gets a sortable `<timestamp>-<kind>.webp` leaf and lets
  // the pipeline bump it (` (2)`, ` (3)`…) if the second is already taken;
  // `storeMountFile` reserves the path it picks, so two writes in the same
  // second cannot both land on it. A transfer re-link keeps the source's
  // leaf exactly and upserts there.
  const desiredLeaf = input.leafName
    ? sanitizeLeafName(input.leafName)
    : `${timestampStem(new Date())}-${input.kind}.webp`;

  // The shared blob write ensures the folder, routes the bytes through the
  // image-normalization chokepoint (which de-duplicates by sha256) and emits
  // the document-written event. A picture's caption is always set here, to
  // the caller's or to none.
  const stored = await writeStoreBlob({
    mountPointId: input.mountPointId,
    relativePath: `${folder}/${desiredLeaf}`,
    content: input.content,
    contentType: input.contentType,
    originalFileName: desiredLeaf,
    description: input.description ?? '',
    ...linkMetaWriteOf(input),
    collision: input.leafName ? 'overwrite' : 'unique-suffix',
  });

  const result: WriteWardrobeItemImageResult = {
    storageKey: stored.storageKey,
    linkId: stored.linkId,
    blobId: stored.blobId,
    relativePath: stored.relativePath,
    leafName: path.posix.basename(stored.relativePath),
    storedMimeType: stored.storedMimeType,
    sha256: stored.sha256,
    sizeBytes: stored.sizeBytes,
  };

  logger.debug('[WardrobeImageBridge] Wrote wardrobe item image', {
    context: LOG_CONTEXT,
    mountPointId: input.mountPointId,
    itemId: input.itemId,
    kind: input.kind,
    relativePath: result.relativePath,
    blobId: result.blobId,
    sizeBytes: result.sizeBytes,
  });

  return result;
}

/**
 * Remove one picture's link from a mount. `deleteWithGC` drops the blob only
 * when this was its last link — an imported photograph shared with sibling
 * pieces survives. Returns whether a link went; throws when the delete failed, or the
 * store takes no write (`StoreShutError`).
 */
export async function deleteWardrobeItemImageLink(
  mountPointId: string,
  itemId: string,
  leafName: string,
  imagesFolder: string = WARDROBE_IMAGES_FOLDER,
): Promise<boolean> {
  refuseInJobChild('deleteWardrobeItemImageLink');

  const repos = getRepositories();
  const relativePath = wardrobeItemImagePath(itemId, leafName, imagesFolder);
  const link = await repos.docMountFileLinks.findByMountPointAndPath(mountPointId, relativePath);
  if (!link) {
    logger.debug('[WardrobeImageBridge] No link to delete', {
      context: LOG_CONTEXT,
      mountPointId,
      relativePath,
    });
    return false;
  }

  await guardStoreWriteById(mountPointId, 'delete', { door: 'deleteWardrobeItemImageLink', relativePath });
  const deleted = await repos.docMountFileLinks.deleteWithGC(link.id);
  if (deleted.fileId === null) {
    logger.debug('[WardrobeImageBridge] The link had gone by the time it was deleted', {
      context: LOG_CONTEXT, mountPointId, relativePath, linkId: link.id,
    });
    return false;
  }
  emitDocumentDeleted({ mountPointId, relativePath });
  refreshStatsInBackground(repos, mountPointId, 'an item picture deleted');

  logger.debug('[WardrobeImageBridge] Deleted wardrobe item image link', {
    context: LOG_CONTEXT,
    mountPointId,
    relativePath,
    blobCollected: deleted.fileGC,
  });
  return true;
}
