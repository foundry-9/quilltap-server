/**
 * Wardrobe item pictures — the one place an item's image history is read and
 * its `imageFileId` written.
 *
 * Storage (see `lib/file-storage/wardrobe-image-bridge.ts`): each picture's
 * bytes are a blob link under `Wardrobe/images/<itemId>/` in the item's own
 * tier mount, plus a `files` row (`linkedTo: [itemId]`, category IMAGE) that
 * gives it a URL, a thumbnail and the generation prompt on record. The row's
 * `originalFilename` is the link's leaf name, so the link is always
 * `Wardrobe/images/<itemId>/<originalFilename>` in the mount its storageKey
 * names.
 *
 * The history is `files.findByLinkedTo(itemId)` filtered by
 * {@link isItemPicture}, newest first — never a frontmatter list. The frontmatter carries only the current
 * pick, `imageFileId`, and this module is the only writer of it (the PUT item
 * routes validate a hand-chosen value through {@link assertItemImageChoice}).
 *
 * A picture is named by its link id ({@link pictureIdOf}), resolved once
 * where the pictures are listed ({@link resolveItemPictures}): the link its
 * row records (`mountLinkId`), else the link its row's alias names
 * (`doc_mount_link_aliases`, while that link exists: the link refactor 4.17's
 * Phase 4 rewrote the item's `imageFileId` to, and the normal case for a
 * picture made before 4.17), else the row's own id when neither exists (its
 * bytes are gone; such a picture is listed but cannot be chosen). Every write
 * stores the link id in `imageFileId`; an item that still holds a row's
 * `files.id` matches its picture ({@link isPictureRef}) until it is rewritten.
 *
 * Server-only.
 *
 * @module lib/wardrobe/item-images
 */

import { randomUUID } from 'crypto';
import { logger } from '@/lib/logger';
import {
  deleteWardrobeItemImageLink,
  writeWardrobeItemImage,
  type WardrobeImageKind,
} from '@/lib/file-storage/wardrobe-image-bridge';
import { buildMountBlobStorageKey, parseMountBlobStorageKey } from '@/lib/file-storage/mount-blob-key';
import { readMountBlob } from '@/lib/file-storage/store-blob';
import { createGeneratedFileRow, linkMetaForGenerated, type GeneratedPicture } from '@/lib/files/generated-file-row';
import { linkMetaFromFileRow } from '@/lib/files/link-meta-from-row';
import { findFileRowForId, linkIdsForFileRows } from '@/lib/files/stored-file-ref';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { FileEntry, FileSource } from '@/lib/schemas/file.types';
import type { WardrobeItem } from '@/lib/schemas/wardrobe.types';
import { resolveWardrobeLocation, type WardrobeLocation } from '@/lib/wardrobe/location';
import type { WardrobeContainerScope } from '@/lib/wardrobe/wardrobe-container';
import { getErrorMessage } from '@/lib/error-utils';

const LOG_CONTEXT = 'wardrobe.item-images';

/** Thrown when a requested image is not one of the item's own. */
export class ForeignWardrobeImageError extends Error {
  constructor(itemId: string, fileId: string) {
    super(`File ${fileId} is not an image of wardrobe item ${itemId}`);
    this.name = 'ForeignWardrobeImageError';
  }
}

// ============================================================================
// The item's home
// ============================================================================

/** An item located in its tier, with the means to write it back. */
export interface WardrobeItemHome {
  scope: WardrobeContainerScope;
  /** The owning character — `character` scope only. */
  characterId: string | null;
  item: WardrobeItem;
  /** Every item in the item's folder (archived included). */
  containerItems: WardrobeItem[];
  /** The item's tier. */
  location: WardrobeLocation;
  /**
   * The mount holding the item's markdown — where its pictures go. Throws
   * `CharacterArchivedError` for an archived character's item (the tombstone);
   * callers let it propagate, never fall back.
   */
  resolveMount(): Promise<string>;
  /** Patch the item through its location. */
  update(patch: Partial<WardrobeItem>): Promise<WardrobeItem | null>;
}

/**
 * Find `itemId` in the named tier, or null when the tier does not resolve or
 * does not hold the item (a General item is not in a character's own
 * wardrobe, even though the character's reads merge it in). A read: a project
 * or group store that doesn't exist yet is not provisioned.
 */
export async function resolveWardrobeItemHome(
  repos: RepositoryContainer,
  scope: WardrobeContainerScope,
  containerId: string | null | undefined,
  itemId: string,
): Promise<WardrobeItemHome | null> {
  const location = await resolveWardrobeLocation(scope, containerId, repos);
  if (!location) return null;

  const containerItems = await location.readItems(true);
  const item = containerItems.find((i) => i.id === itemId);
  if (!item) return null;

  return {
    scope,
    characterId: location.characterId,
    item,
    containerItems,
    location,
    resolveMount: () => location.writableMountPointId(),
    update: (patch) => location.update(itemId, patch),
  };
}

// ============================================================================
// History
// ============================================================================

/** One picture as the client sees it. */
export interface WardrobeItemImageSummary {
  fileId: string;
  url: string;
  thumbnailUrl: string;
  source: FileSource;
  createdAt: string;
  prompt?: string;
  model?: string;
}

/**
 * A picture row as listed: the row, with the id it is referenced by resolved
 * ({@link resolveItemPictures}). `linkId` is the picture's link (recorded, or
 * through its row's alias); null when no link holds the row's bytes.
 */
export type ItemPicture = FileEntry & { linkId: string | null };

/** A row, listed ({@link ItemPicture}) or as written (its `mountLinkId` recorded). */
type PictureRow = Pick<FileEntry, 'id' | 'mountLinkId'> & { linkId?: string | null };

/**
 * The id a picture is referenced by: its link ({@link ItemPicture}`.linkId`
 * for a listed row; the recorded `mountLinkId` for a row just written), else
 * the row's own id when no link holds it. Pure.
 */
export function pictureIdOf(file: PictureRow): string {
  return file.linkId || file.mountLinkId || file.id;
}

/** Whether a stored reference (`imageFileId`, a chosen id) names this picture: its link, its recorded link, or its row id. Pure. */
export function isPictureRef(file: PictureRow, ref: string | null | undefined): boolean {
  return !!ref && (ref === file.id || (!!file.mountLinkId && ref === file.mountLinkId) || (!!file.linkId && ref === file.linkId));
}

/**
 * Resolve each row's link once, for a list of picture rows: the recorded
 * `mountLinkId`, else the row's alias while its link exists (one batched read,
 * `findLinkIdsByLegacyFileIds`), else null. A row in hand, never an id from
 * text: this is not one of the alias table's text doors.
 */
export async function resolveItemPictures(
  repos: Pick<RepositoryContainer, 'docMountLinkAliases' | 'docMountFileLinks'>,
  rows: readonly FileEntry[],
): Promise<ItemPicture[]> {
  const linkIds = await linkIdsForFileRows(rows, repos);
  return rows.map((f) => ({ ...f, linkId: linkIds.get(f.id) ?? null }));
}

export function wardrobeImageUrl(fileId: string): string {
  return `/api/v1/files/${fileId}`;
}

export function wardrobeImageThumbnailUrl(fileId: string): string {
  return `/api/v1/files/${fileId}?action=thumbnail`;
}

export function toWardrobeImageSummary(file: FileEntry & { linkId?: string | null }): WardrobeItemImageSummary {
  const id = pictureIdOf(file);
  return {
    fileId: id,
    url: wardrobeImageUrl(id),
    thumbnailUrl: wardrobeImageThumbnailUrl(id),
    source: file.source,
    createdAt: file.createdAt,
    ...(file.generationPrompt ? { prompt: file.generationPrompt } : {}),
    ...(file.generationModel ? { model: file.generationModel } : {}),
  };
}

/**
 * Whether a `files` row linked to an item is one of the item's own pictures.
 * An avatar roll (a row with a `generationKey`, written only by the avatar
 * cache) is never one: a chat avatar drawn while a disguise is worn is linked
 * to the disguise's id so it stays out of the wearer's own rolls, and must not
 * be listed, chosen, deleted or carried as the disguise's portrait. Pure.
 */
export function isItemPicture(file: Pick<FileEntry, 'category' | 'generationKey'>): boolean {
  return file.category === 'IMAGE' && !file.generationKey;
}

/** The item's pictures, newest first, each with its link resolved ({@link resolveItemPictures}). */
export async function listWardrobeItemImages(
  repos: Pick<RepositoryContainer, 'files' | 'docMountLinkAliases' | 'docMountFileLinks'>,
  itemId: string,
): Promise<ItemPicture[]> {
  const files = await repos.files.findByLinkedTo(itemId);
  const own = files.filter(isItemPicture);
  if (own.length !== files.filter((f) => f.category === 'IMAGE').length) {
    logger.debug('[WardrobeImages] Passed over avatar rolls linked to the item', {
      context: LOG_CONTEXT,
      itemId,
      passedOver: files.filter((f) => f.category === 'IMAGE').length - own.length,
    });
  }
  const sorted = own
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  return resolveItemPictures(repos, sorted);
}

/**
 * The picture to make current when the current one goes: the newest other
 * picture that has a link (a picture whose bytes are gone is never chosen),
 * else none. Pure.
 */
export function nextCurrentPicture(images: readonly ItemPicture[], removed: Pick<FileEntry, 'id'>): string | null {
  const next = images.find((f) => f.id !== removed.id && !!f.linkId);
  return next ? pictureIdOf(next) : null;
}

/**
 * Refuse an `imageFileId` that is not one of the item's own pictures, named by
 * its link id: the item's current picture is a stored reference, and from
 * refactor 4.17 Phase 5 a stored reference holds a link id and nothing else
 * (a retired `files.id` is refused). `null` (clear the picture) is always
 * allowed, and so is the value the item already stores (`stored`): sending
 * it back is not a choice, even when it is a `files.id` not yet rewritten (a
 * folder-backed store the boot step skipped). The PUT item routes of every
 * family call this before passing a hand-set `imageFileId` through.
 */
export async function assertItemImageChoice(
  repos: Pick<RepositoryContainer, 'files' | 'docMountFileLinks' | 'docMountLinkAliases'>,
  itemId: string,
  fileId: string | null | undefined,
  stored?: string | null,
): Promise<void> {
  if (fileId === undefined || fileId === null) return;
  if (stored && fileId === stored) {
    logger.debug('[WardrobeImages] Item picture unchanged; not a choice', { context: LOG_CONTEXT, itemId, fileId });
    return;
  }
  const images = await listWardrobeItemImages(repos, itemId);
  // Own: the picture's resolved link, or a retired id of it. Then a link.
  const own = images.some((f) => isPictureRef(f, fileId));
  const isLink = own && !!(await repos.docMountFileLinks.findByIdWithContent(fileId));
  if (!own || !isLink) {
    logger.debug('[WardrobeImages] Refused an item picture choice', { context: LOG_CONTEXT, itemId, fileId, own, isLink });
    throw new ForeignWardrobeImageError(itemId, fileId);
  }
}

// ============================================================================
// Writes
// ============================================================================

const SOURCE_BY_KIND: Record<WardrobeImageKind, FileSource> = {
  generated: 'GENERATED',
  uploaded: 'UPLOADED',
  imported: 'IMPORTED',
};

export interface AddWardrobeItemImageInput {
  userId: string;
  kind: WardrobeImageKind;
  content: Buffer;
  contentType: string;
  width?: number | null;
  height?: number | null;
  generationPrompt?: string | null;
  generationModel?: string | null;
  generationRevisedPrompt?: string | null;
}

/**
 * Store a new picture for the item and make it current: bridge write, `files`
 * row, then one item update. The update is not deferred — the editor expects
 * the current pointer to be durable when the response returns.
 */
export async function addWardrobeItemImage(
  repos: RepositoryContainer,
  home: WardrobeItemHome,
  input: AddWardrobeItemImageInput,
): Promise<{ file: FileEntry; linkId: string; item: WardrobeItem | null }> {
  const mountPointId = await home.resolveMount();
  const description = `Wardrobe image for “${home.item.title}”`;

  const picture: GeneratedPicture = {
    width: input.width ?? null,
    height: input.height ?? null,
    linkedTo: [home.item.id],
    tags: [home.item.id],
    source: SOURCE_BY_KIND[input.kind],
    generation: {
      prompt: input.generationPrompt ?? null,
      model: input.generationModel ?? null,
      revisedPrompt: input.generationRevisedPrompt ?? null,
    },
  };
  // The link's meta and subjects ride with the bytes (over host-RPC from the
  // wardrobe-item-image job) and land beside the link in the parent
  // (refactor 4.17 Phase 7).
  const written = await writeWardrobeItemImage({
    mountPointId,
    itemId: home.item.id,
    kind: input.kind,
    content: input.content,
    contentType: input.contentType,
    description,
    ...linkMetaForGenerated(picture),
  });

  // The mount link carries the caption; the `files` row carries no label
  // (bug 132) — `describe_image` reads `description` as what the picture shows.
  const file = await createGeneratedFileRow(repos, {
    userId: input.userId,
    originalFilename: written.leafName,
    stored: written,
    ...picture,
  });

  // The item binds the link the bridge wrote (refactor 4.17, Phase 3); the
  // row records the same link as `mountLinkId`.
  const item = await home.update({ imageFileId: written.linkId });

  logger.info('[WardrobeImages] Added wardrobe item image', {
    context: LOG_CONTEXT,
    scope: home.scope,
    itemId: home.item.id,
    fileId: file.id,
    linkId: written.linkId,
    kind: input.kind,
    sizeBytes: written.sizeBytes,
  });

  // `linkId` is returned beside the row: in the job child the row is a
  // buffered write and the returned object is synthetic.
  return { file, linkId: written.linkId, item };
}

/** The source picture for a link is not a stored wardrobe picture. */
export class UnlinkableWardrobeImageError extends Error {
  constructor(readonly fileId: string) {
    super(`File ${fileId} is not a stored picture that can be linked`);
    this.name = 'UnlinkableWardrobeImageError';
  }
}

/**
 * Give the item a picture another item already has — Import from image keeps
 * one photograph as the first picture of every piece it creates, and uploads
 * it once rather than once per piece. The bytes are read from the source's
 * blob server-side and written through {@link addWardrobeItemImage}, whose
 * sha256 de-duplication makes the new link point at the same blob. The new
 * picture is the item's own (`files` row linked to it, current), so deleting
 * it never touches the source's.
 */
export async function linkWardrobeItemImage(
  repos: RepositoryContainer,
  home: WardrobeItemHome,
  input: { userId: string; sourceFileId: string },
): Promise<{ file: FileEntry; linkId: string; item: WardrobeItem | null }> {
  // The source picture by its link id (what the gallery hands out from 4.17)
  // or its row id.
  const source = await findFileRowForId(input.sourceFileId, repos);
  const bytes = source?.category === 'IMAGE' && source.storageKey && parseMountBlobStorageKey(source.storageKey)
    ? await readMountBlob(source.storageKey)
    : null;
  if (!source || !bytes) {
    logger.info('[WardrobeImages] Refused to link a picture with no readable blob', {
      context: LOG_CONTEXT,
      itemId: home.item.id,
      sourceFileId: input.sourceFileId,
      found: !!source,
    });
    throw new UnlinkableWardrobeImageError(input.sourceFileId);
  }

  logger.debug('[WardrobeImages] Linking an existing picture to a wardrobe item', {
    context: LOG_CONTEXT,
    itemId: home.item.id,
    sourceFileId: source.id,
    bytes: bytes.length,
  });

  return addWardrobeItemImage(repos, home, {
    userId: input.userId,
    kind: source.source === 'GENERATED' ? 'generated' : source.source === 'UPLOADED' ? 'uploaded' : 'imported',
    content: bytes,
    contentType: source.mimeType,
    width: source.width ?? null,
    height: source.height ?? null,
    generationPrompt: source.generationPrompt ?? null,
    generationModel: source.generationModel ?? null,
    generationRevisedPrompt: source.generationRevisedPrompt ?? null,
  });
}

/** Make one of the item's own pictures current. */
export async function setCurrentWardrobeItemImage(
  repos: RepositoryContainer,
  home: WardrobeItemHome,
  fileId: string,
): Promise<string> {
  const chosen = (await listWardrobeItemImages(repos, home.item.id)).find((f) => isPictureRef(f, fileId));
  // A picture no link holds (its bytes are gone) is listed but never chosen.
  if (!chosen || !chosen.linkId) {
    logger.debug('[WardrobeImages] Refused to make a picture current', { context: LOG_CONTEXT, itemId: home.item.id, fileId, own: !!chosen });
    throw new ForeignWardrobeImageError(home.item.id, fileId);
  }
  // A tombstone refuses here, before the write, the way every other write does.
  await home.resolveMount();
  // Whichever id was chosen by, the item records the picture's link id.
  const pictureId = pictureIdOf(chosen);
  await home.update({ imageFileId: pictureId });
  logger.debug('[WardrobeImages] Set current wardrobe item image', {
    context: LOG_CONTEXT,
    itemId: home.item.id,
    fileId,
    pictureId,
  });
  return pictureId;
}

/**
 * Remove one picture's mount link and `files` row. The blob goes only when no
 * sibling still links it (`deleteWithGC`). Never throws on a missing link.
 */
/** Drop one picture link, in the wardrobe's images folder unless another is named. */
function deleteImageLink(mountPointId: string, itemId: string, leafName: string, imagesFolder?: string): Promise<boolean> {
  return imagesFolder
    ? deleteWardrobeItemImageLink(mountPointId, itemId, leafName, imagesFolder)
    : deleteWardrobeItemImageLink(mountPointId, itemId, leafName);
}

export async function removeImageFile(
  repos: RepositoryContainer,
  itemId: string,
  file: FileEntry,
  imagesFolder?: string,
): Promise<void> {
  const parsed = parseMountBlobStorageKey(file.storageKey ?? '');
  if (parsed) {
    await deleteImageLink(parsed.mountPointId, itemId, file.originalFilename, imagesFolder);
  }
  await repos.files.delete(file.id);
}

/**
 * Delete one of the item's pictures. When it was current, the next-newest
 * becomes current (or none). Returns the new current id.
 */
export async function deleteWardrobeItemImage(
  repos: RepositoryContainer,
  home: WardrobeItemHome,
  fileId: string,
): Promise<string | null> {
  const images = await listWardrobeItemImages(repos, home.item.id);
  const target = images.find((f) => isPictureRef(f, fileId));
  if (!target) throw new ForeignWardrobeImageError(home.item.id, fileId);

  // Refuse a tombstone before touching anything.
  await home.resolveMount();
  await removeImageFile(repos, home.item.id, target);

  let current = home.item.imageFileId ?? null;
  if (isPictureRef(target, current) || (current && !images.some((f) => isPictureRef(f, current)))) {
    current = nextCurrentPicture(images, target);
    await home.update({ imageFileId: current });
  }

  logger.info('[WardrobeImages] Deleted wardrobe item image', {
    context: LOG_CONTEXT,
    itemId: home.item.id,
    fileId,
    current,
  });
  return current;
}

// ============================================================================
// Lifecycle
// ============================================================================

/**
 * Drop every picture of a deleted item: each mount link (`deleteWithGC`) and
 * each `files` row. Called by all three delete routes after the item is gone;
 * a composite's deletion takes only its own pictures, never its components'.
 * Logs (never throws).
 */
export async function cleanupItemImages(
  repos: RepositoryContainer,
  itemId: string,
  logTag: string,
  meta: Record<string, unknown>,
  imagesFolder?: string,
): Promise<void> {
  let images: FileEntry[];
  try {
    images = await listWardrobeItemImages(repos, itemId);
  } catch (error) {
    logger.warn(`${logTag} Could not list wardrobe item images for cleanup`, {
      ...meta,
      itemId,
      error: getErrorMessage(error),
    });
    return;
  }

  // One picture failing must not strand the rest: the item is already gone,
  // so there is nothing left to retry the cleanup from.
  let removed = 0;
  for (const file of images) {
    try {
      await removeImageFile(repos, itemId, file, imagesFolder);
      removed++;
    } catch (error) {
      logger.warn(`${logTag} Failed to remove a wardrobe item image; continuing`, {
        ...meta,
        itemId,
        fileId: file.id,
        error: getErrorMessage(error),
      });
    }
  }
  if (images.length > 0) {
    logger.info(`${logTag} Removed wardrobe item images with the item`, {
      ...meta,
      itemId,
      removed,
      failed: images.length - removed,
    });
  }
}

/**
 * Carry an item's pictures to another mount for a transfer.
 *
 * - `move` (same item id): each picture is re-linked at the same relative path
 *   in the destination (the same bytes de-duplicate to one blob). Nothing
 *   else changes yet: the `files` rows keep their source storage key and the
 *   source links stay, so a transfer that fails part-way leaves the source
 *   item whole (the shared blob reads the same through either link). The
 *   returned `pendingMove` is applied by {@link commitMovedImages} once the
 *   item has landed and the source copy is gone.
 * - `copy` (fresh item id): each picture is linked under the new id, with a
 *   new `files` row linked to the new item.
 *
 * Either way the returned map takes each picture's old ids (its row id and
 * its recorded link) to the destination link it now lives at, so the landed
 * item's `imageFileId` names its picture by its link (refactor 4.17).
 */
export async function carryItemImages(
  repos: RepositoryContainer,
  args: {
    mode: 'move' | 'copy';
    sourceItemId: string;
    destinationItemId: string;
    destinationMountPointId: string;
    userId: string;
    /** The images folder (default the wardrobe's; the Inventory passes its own). */
    imagesFolder?: string;
  },
): Promise<{ fileIdMap: Map<string, string>; pendingMove: PendingImageMove }> {
  const fileIdMap = new Map<string, string>();
  const pendingMove: PendingImageMove = { repoints: [] };
  const images = await listWardrobeItemImages(repos, args.sourceItemId);

  for (const file of images) {
    const parsed = parseMountBlobStorageKey(file.storageKey ?? '');
    const bytes = file.storageKey ? await readMountBlob(file.storageKey) : null;
    if (!parsed || !bytes) {
      logger.warn('[WardrobeImages] Wardrobe image has no readable blob; not carried', {
        context: LOG_CONTEXT,
        fileId: file.id,
        itemId: args.sourceItemId,
      });
      continue;
    }

    // The destination link takes the picture's meta with its bytes (refactor
    // 4.17 Phase 7): a move's row keeps its own subjects and tags and is
    // repointed at this link; a copy's row is filed for the destination item.
    const carriedMeta = linkMetaFromFileRow(
      args.mode === 'move'
        ? file
        : { ...file, linkedTo: [args.destinationItemId], tags: [args.destinationItemId] },
    );
    const written = await writeWardrobeItemImage({
      mountPointId: args.destinationMountPointId,
      itemId: args.destinationItemId,
      kind: file.source === 'GENERATED' ? 'generated' : file.source === 'IMPORTED' ? 'imported' : 'uploaded',
      content: bytes,
      contentType: file.mimeType,
      description: file.description ?? undefined,
      leafName: file.originalFilename,
      ...(args.imagesFolder && { imagesFolder: args.imagesFolder }),
      ...(carriedMeta ?? {}),
    });
    const storageKey = buildMountBlobStorageKey(args.destinationMountPointId, written.blobId);

    // The landed item references this picture by its destination link.
    const mapPicture = () => {
      fileIdMap.set(file.id, written.linkId);
      if (file.mountLinkId) fileIdMap.set(file.mountLinkId, written.linkId);
      // The link the item's reference was rewritten to through the row's alias.
      if (file.linkId) fileIdMap.set(file.linkId, written.linkId);
    };

    if (args.mode === 'move') {
      pendingMove.repoints.push({
        fileId: file.id,
        storageKey,
        linkId: written.linkId,
        destinationLink: { mountPointId: args.destinationMountPointId, leafName: written.leafName },
        sourceLink: parsed.mountPointId !== args.destinationMountPointId
          ? { mountPointId: parsed.mountPointId, leafName: file.originalFilename }
          : null,
      });
      mapPicture();
    } else {
      const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, linkId: _linkId, ...rest } = file;
      const copy = await repos.files.create(
        {
          ...rest,
          originalFilename: written.leafName,
          linkedTo: [args.destinationItemId],
          tags: [args.destinationItemId],
          storageKey,
          // The copy's own link, not the source row's (#401).
          mountLinkId: written.linkId,
        },
        { id: randomUUID() },
      );
      mapPicture();
      logger.debug('[WardrobeImages] Copied a picture for a transfer', {
        context: LOG_CONTEXT,
        fileId: file.id,
        copyFileId: copy.id,
        linkId: written.linkId,
      });
    }
  }

  if (images.length > 0) {
    logger.info('[WardrobeImages] Carried wardrobe item images for transfer', {
      context: LOG_CONTEXT,
      mode: args.mode,
      sourceItemId: args.sourceItemId,
      destinationItemId: args.destinationItemId,
      destinationMountPointId: args.destinationMountPointId,
      count: images.length,
    });
  }
  return { fileIdMap, pendingMove };
}

/** What a move still owes once its item has landed: row repoints, then source links to drop. */
export interface PendingImageMove {
  repoints: Array<{
    fileId: string;
    storageKey: string;
    /** The destination link the row will own (`files.mountLinkId`). */
    linkId: string;
    /** Where that link is, so a move that does not finish can drop it ({@link discardMovedImages}). */
    destinationLink: { mountPointId: string; leafName: string };
    /** The link to drop once the row points at the destination; null when there is none. */
    sourceLink: { mountPointId: string; leafName: string } | null;
  }>;
}

/**
 * Finish a move's pictures after the item has landed at the destination and
 * left the source: point each `files` row at its destination link, then drop
 * the source links. A row that fails to repoint keeps its source link (it is
 * still readable there) rather than being left pointing at nothing.
 */
export async function commitMovedImages(
  repos: Pick<RepositoryContainer, 'files'>,
  itemId: string,
  pending: PendingImageMove,
  imagesFolder?: string,
): Promise<void> {
  const toDrop: Array<{ mountPointId: string; leafName: string }> = [];
  for (const { fileId, storageKey, linkId, sourceLink } of pending.repoints) {
    try {
      await repos.files.update(fileId, { storageKey, mountLinkId: linkId });
      if (sourceLink) toDrop.push(sourceLink);
    } catch (error) {
      logger.warn('[WardrobeImages] Failed to repoint a moved wardrobe picture; keeping its source link', {
        context: LOG_CONTEXT,
        itemId,
        fileId,
        error: getErrorMessage(error),
      });
    }
  }
  await dropSourceImageLinks(itemId, toDrop, imagesFolder);
}

/**
 * Undo a move's carry when the move does not finish (refused at the
 * destination, beaten to the source by another move, or stopped part-way
 * through the carry): drop the links the carry wrote at the destination. The
 * `files` rows were never repointed and the source links never dropped, so
 * the pictures still read from the source. A link the carry did not add (the
 * destination is the source's own mount, so the "destination link" is the
 * source link itself) is left alone.
 */
export async function discardMovedImages(
  itemId: string,
  pending: PendingImageMove,
  imagesFolder?: string,
): Promise<void> {
  let dropped = 0;
  for (const { fileId, destinationLink, sourceLink } of pending.repoints) {
    if (!sourceLink) continue;
    try {
      if (await deleteImageLink(destinationLink.mountPointId, itemId, destinationLink.leafName, imagesFolder)) dropped++;
    } catch (error) {
      logger.warn('[WardrobeImages] Failed to drop a carried picture link after an unfinished move', {
        context: LOG_CONTEXT,
        itemId,
        fileId,
        mountPointId: destinationLink.mountPointId,
        leafName: destinationLink.leafName,
        error: getErrorMessage(error),
      });
    }
  }
  logger.debug('[WardrobeImages] Discarded an unfinished move\'s carried picture links', {
    context: LOG_CONTEXT,
    itemId,
    carried: pending.repoints.length,
    dropped,
  });
}

/** After a move: drop the source mount's links (`deleteWithGC`; the blob survives via the new link). */
export async function dropSourceImageLinks(
  itemId: string,
  sourceLinks: ReadonlyArray<{ mountPointId: string; leafName: string }>,
  imagesFolder?: string,
): Promise<void> {
  let dropped = 0;
  for (const link of sourceLinks) {
    try {
      if (await deleteImageLink(link.mountPointId, itemId, link.leafName, imagesFolder)) dropped++;
    } catch (error) {
      logger.warn('[WardrobeImages] Failed to drop a source image link after move', {
        context: LOG_CONTEXT,
        itemId,
        mountPointId: link.mountPointId,
        leafName: link.leafName,
        error: getErrorMessage(error),
      });
    }
  }
  if (sourceLinks.length > 0) {
    logger.info('[WardrobeImages] Dropped source image links after move', {
      context: LOG_CONTEXT,
      itemId,
      dropped,
    });
  }
}
