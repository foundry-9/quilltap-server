/**
 * Wardrobe item pictures — the one place an item's image history is read and
 * its `imageFileId` written.
 *
 * Storage (see `lib/file-storage/wardrobe-image-bridge.ts`): each picture's
 * bytes are a blob link under `Wardrobe/images/<itemId>/` in the item's own
 * tier mount. The link carries the picture's meta (`doc_mount_link_meta`:
 * category, source, dimensions, the generation prompt and model) and the
 * item as its subject (`doc_mount_link_subjects`), written with the link by
 * the bridge (refactor 4.17 Phase 7). A `files` row (`linkedTo: [itemId]`,
 * category IMAGE, recording the link as `mountLinkId`) is still written
 * beside it for the doors that read rows until they retire; nothing here
 * reads one to list, compare or show a picture.
 *
 * The history is the item's subject's links (`findStoredFilesBySubject`)
 * filtered by {@link isItemPicture}, newest first — never a frontmatter list.
 * The frontmatter carries only the current pick, `imageFileId`, and this
 * module is the only writer of it (the PUT item routes validate a hand-chosen
 * value through {@link assertItemImageChoice}).
 *
 * A picture is its link and is named by its link id ({@link pictureIdOf}). A
 * link whose bytes are gone has no meta, so it is not listed (a reference
 * that names nothing is left out of what is shown). Every write stores the
 * link id in `imageFileId`; an item written before 4.17 that still holds a
 * row's `files.id` (a folder-backed store the boot step skipped) names its
 * picture through that row's alias ({@link resolvePictureRefs}) until it is
 * rewritten. A write that still needs the `files` row behind a picture (the
 * row delete, a transfer's repoint or copy) finds it with `findFileRowForId`.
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
import { buildMountBlobStorageKey } from '@/lib/file-storage/mount-blob-key';
import { createGeneratedFileRow, linkMetaForGenerated, type GeneratedPicture } from '@/lib/files/generated-file-row';
import {
  findStoredFilesByLinkIds,
  findStoredFilesBySubject,
  storedMimeTypeOf,
  type StoredFileRecord,
  type StoredFileRecordRepos,
} from '@/lib/files/stored-file-records';
import { findFileRowForId, readStoredFileBytes } from '@/lib/files/stored-file-ref';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { FileEntry, FileSource } from '@/lib/schemas/file.types';
import type { DocMountLinkMeta, LinkMetaInput, LinkMetaWrite } from '@/lib/schemas/mount-index.types';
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
 * A listed picture: its link (with its content's hash, size and type) and the
 * link's meta. `linkId` is the picture's identity, what an item's
 * `imageFileId` holds.
 */
export interface ItemPicture extends StoredFileRecord {
  meta: DocMountLinkMeta;
}

/** A picture's `files` row as a writer just wrote it, recording its link (`mountLinkId`). */
type WrittenPictureRow = Pick<FileEntry, 'id' | 'mountLinkId'>;

/** The repositories a picture list reads: the links, their meta and their subjects. */
export type ItemPictureRepos = StoredFileRecordRepos;

/** Whether this is a listed picture (link and meta), not a row a writer just wrote. Pure. */
function isListedPicture(picture: ItemPicture | WrittenPictureRow): picture is ItemPicture {
  return 'meta' in picture && 'link' in picture;
}

/**
 * The id a picture is referenced by: a listed picture's link id; for a row a
 * writer just wrote, the link it records (else its own id, which no writer
 * leaves). Pure.
 */
export function pictureIdOf(picture: ItemPicture | WrittenPictureRow): string {
  return isListedPicture(picture) ? picture.linkId : picture.mountLinkId || picture.id;
}

/**
 * Whether a reference (`imageFileId`, a chosen id) names this picture by its
 * link id (or, for a row just written, its row id). A retired `files.id` an
 * item still holds is matched through its alias by {@link resolvePictureRefs},
 * not here. Pure.
 */
export function isPictureRef(picture: ItemPicture | WrittenPictureRow, ref: string | null | undefined): boolean {
  if (!ref) return false;
  return ref === pictureIdOf(picture) || (!isListedPicture(picture) && ref === picture.id);
}

/** A stored file as a listed picture, or null for one with no meta (Quilltap recorded nothing about it). Pure. */
export function itemPictureOf(record: StoredFileRecord): ItemPicture | null {
  return record.meta ? (record as ItemPicture) : null;
}

/**
 * The picture link id each stored reference names, among `pictureIds`: the
 * reference itself when it is one of them, else (a retired `files.id` an item
 * written before 4.17 still holds) the link its row's alias names, when that
 * is one of them. References that name none of them are absent. One batched
 * alias read, for the references that are not already picture link ids.
 */
export async function resolvePictureRefs(
  repos: Pick<RepositoryContainer, 'docMountLinkAliases'>,
  refs: ReadonlyArray<string | null | undefined>,
  pictureIds: ReadonlySet<string>,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const retired: string[] = [];
  for (const ref of new Set(refs.filter((r): r is string => !!r))) {
    if (pictureIds.has(ref)) out.set(ref, ref);
    else retired.push(ref);
  }
  if (retired.length > 0) {
    let throughAlias = 0;
    for (const [ref, linkId] of await repos.docMountLinkAliases.findLinkIdsByLegacyFileIds(retired)) {
      if (!pictureIds.has(linkId)) continue;
      out.set(ref, linkId);
      throughAlias++;
    }
    logger.debug('[WardrobeImages] Resolved picture references that are not link ids through their aliases', {
      context: LOG_CONTEXT,
      asked: retired.length,
      throughAlias,
    });
  }
  return out;
}

/** The listed picture a reference names ({@link resolvePictureRefs}), or null. */
export async function findPictureByRef(
  repos: Pick<RepositoryContainer, 'docMountLinkAliases'>,
  pictures: readonly ItemPicture[],
  ref: string | null | undefined,
): Promise<ItemPicture | null> {
  if (!ref) return null;
  const direct = pictures.find((p) => p.linkId === ref);
  if (direct) return direct;
  const linkId = (await resolvePictureRefs(repos, [ref], new Set(pictures.map((p) => p.linkId)))).get(ref);
  return linkId ? pictures.find((p) => p.linkId === linkId) ?? null : null;
}

export function wardrobeImageUrl(fileId: string): string {
  return `/api/v1/files/${fileId}`;
}

export function wardrobeImageThumbnailUrl(fileId: string): string {
  return `/api/v1/files/${fileId}?action=thumbnail`;
}

/**
 * One picture as the client sees it: a listed picture (from its link meta),
 * or the row a writer just wrote (the upload and link answers).
 */
export function toWardrobeImageSummary(picture: ItemPicture | FileEntry): WardrobeItemImageSummary {
  const id = pictureIdOf(picture);
  const { source, createdAt, generationPrompt, generationModel } = isListedPicture(picture) ? picture.meta : picture;
  return {
    fileId: id,
    url: wardrobeImageUrl(id),
    thumbnailUrl: wardrobeImageThumbnailUrl(id),
    source,
    createdAt,
    ...(generationPrompt ? { prompt: generationPrompt } : {}),
    ...(generationModel ? { model: generationModel } : {}),
  };
}

/**
 * Whether a stored file filed for an item is one of the item's own pictures,
 * by its meta (or a row's fields). An avatar roll (a `generationKey`, written
 * only by the avatar cache) is never one: a chat avatar drawn while a
 * disguise is worn is filed for the disguise's id so it stays out of the
 * wearer's own rolls, and must not be listed, chosen, deleted or carried as
 * the disguise's portrait. Pure.
 */
export function isItemPicture(file: { category: string; generationKey?: string | null }): boolean {
  return file.category === 'IMAGE' && !file.generationKey;
}

/** Newest first by the time the picture was stored; ties keep the order they were filed in. Pure. */
function newestFirst(a: ItemPicture, b: ItemPicture): number {
  return a.meta.createdAt < b.meta.createdAt ? 1 : a.meta.createdAt > b.meta.createdAt ? -1 : 0;
}

/** The item's pictures, newest first: the links filed for it whose meta says they are its pictures. */
export async function listWardrobeItemImages(
  repos: ItemPictureRepos,
  itemId: string,
): Promise<ItemPicture[]> {
  const records = await findStoredFilesBySubject(itemId, repos);
  const images = records
    .map(itemPictureOf)
    .filter((p): p is ItemPicture => !!p && p.meta.category === 'IMAGE');
  const own = images.filter((p) => isItemPicture(p.meta));
  if (own.length !== images.length) {
    logger.debug('[WardrobeImages] Passed over avatar rolls filed for the item', {
      context: LOG_CONTEXT,
      itemId,
      passedOver: images.length - own.length,
    });
  }
  logger.debug('[WardrobeImages] Listed item pictures from link meta', {
    context: LOG_CONTEXT,
    itemId,
    filed: records.length,
    withoutMeta: records.filter((r) => !r.meta).length,
    pictures: own.length,
  });
  return own.sort(newestFirst);
}

/**
 * The picture to make current when the current one goes: the newest other
 * picture, else none. Pure.
 */
export function nextCurrentPicture(images: readonly ItemPicture[], removed: Pick<ItemPicture, 'linkId'>): string | null {
  const next = images.find((p) => p.linkId !== removed.linkId);
  return next ? pictureIdOf(next) : null;
}

/**
 * What the item's current picture is once `removed` is gone: when the stored
 * reference named it, or names none of the item's pictures, the next-newest
 * ({@link nextCurrentPicture}) and `changed`; otherwise the stored value as it
 * is.
 */
export async function currentAfterRemoval(
  repos: Pick<RepositoryContainer, 'docMountLinkAliases'>,
  images: readonly ItemPicture[],
  removed: ItemPicture,
  current: string | null,
): Promise<{ current: string | null; changed: boolean }> {
  if (!current) return { current: null, changed: false };
  const named = await findPictureByRef(repos, images, current);
  if (named && named.linkId !== removed.linkId) return { current, changed: false };
  return { current: nextCurrentPicture(images, removed), changed: true };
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
  repos: ItemPictureRepos,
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
  // A listed picture is a live link with the item as its subject.
  const own = images.some((p) => p.linkId === fileId);
  if (!own) {
    logger.debug('[WardrobeImages] Refused an item picture choice', { context: LOG_CONTEXT, itemId, fileId });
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

/** The bridge's kind for a stored picture's source. Pure. */
function kindOfSource(source: FileSource): WardrobeImageKind {
  return source === 'GENERATED' ? 'generated' : source === 'UPLOADED' ? 'uploaded' : 'imported';
}

/** A link's meta as a bridge write takes it (everything but the key and the timestamps). Pure. */
function metaInputOf(meta: DocMountLinkMeta): LinkMetaInput {
  const { linkId: _linkId, createdAt: _createdAt, updatedAt: _updatedAt, ...descriptive } = meta;
  return descriptive;
}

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
 * link server-side and written through {@link addWardrobeItemImage}, whose
 * sha256 de-duplication makes the new link point at the same blob; its
 * provenance comes from the source link's meta. The new picture is the
 * item's own (its own link filed for the item, current), so deleting it
 * never touches the source's.
 */
export async function linkWardrobeItemImage(
  repos: RepositoryContainer,
  home: WardrobeItemHome,
  input: { userId: string; sourceFileId: string },
): Promise<{ file: FileEntry; linkId: string; item: WardrobeItem | null }> {
  // The source picture by its link id (what the gallery hands out from 4.17):
  // the link, and its meta for the picture's provenance.
  const [record] = await findStoredFilesByLinkIds([input.sourceFileId], repos);
  const source = record ? itemPictureOf(record) : null;
  const bytes = source && source.meta.category === 'IMAGE' ? await readStoredFileBytes(source.link) : null;
  if (!source || !bytes) {
    logger.info('[WardrobeImages] Refused to link a picture with no readable bytes', {
      context: LOG_CONTEXT,
      itemId: home.item.id,
      sourceFileId: input.sourceFileId,
      found: !!record,
      hasMeta: !!source,
    });
    throw new UnlinkableWardrobeImageError(input.sourceFileId);
  }

  logger.debug('[WardrobeImages] Linking an existing picture to a wardrobe item', {
    context: LOG_CONTEXT,
    itemId: home.item.id,
    sourceLinkId: source.linkId,
    bytes: bytes.bytes.length,
  });

  const { meta } = source;
  return addWardrobeItemImage(repos, home, {
    userId: input.userId,
    kind: kindOfSource(meta.source),
    content: bytes.bytes,
    contentType: storedMimeTypeOf(source.link),
    width: meta.width ?? null,
    height: meta.height ?? null,
    generationPrompt: meta.generationPrompt ?? null,
    generationModel: meta.generationModel ?? null,
    generationRevisedPrompt: meta.generationRevisedPrompt ?? null,
  });
}

/** Make one of the item's own pictures current. */
export async function setCurrentWardrobeItemImage(
  repos: RepositoryContainer,
  home: WardrobeItemHome,
  fileId: string,
): Promise<string> {
  const chosen = await findPictureByRef(repos, await listWardrobeItemImages(repos, home.item.id), fileId);
  if (!chosen) {
    logger.debug('[WardrobeImages] Refused to make a picture current', { context: LOG_CONTEXT, itemId: home.item.id, fileId });
    throw new ForeignWardrobeImageError(home.item.id, fileId);
  }
  // A tombstone refuses here, before the write, the way every other write does.
  await home.resolveMount();
  // Whichever id it was chosen by, the item records the picture's link id.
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

/** Drop one picture link, in the wardrobe's images folder unless another is named. */
function deleteImageLink(mountPointId: string, itemId: string, leafName: string, imagesFolder?: string): Promise<boolean> {
  return imagesFolder
    ? deleteWardrobeItemImageLink(mountPointId, itemId, leafName, imagesFolder)
    : deleteWardrobeItemImageLink(mountPointId, itemId, leafName);
}

/**
 * Remove one picture: its mount link (the blob goes only when no sibling
 * still links it, `deleteWithGC`) and the `files` row behind it. The row is
 * found before the link goes, since a row known only by alias loses its
 * alias with the link. Never throws on a missing link.
 */
export async function removeImageFile(
  repos: RepositoryContainer,
  itemId: string,
  picture: ItemPicture,
  imagesFolder?: string,
): Promise<void> {
  const row = await findFileRowForId(picture.linkId, repos);
  const dropped = await deleteImageLink(picture.link.mountPointId, itemId, picture.link.fileName, imagesFolder);
  if (!dropped) {
    logger.warn('[WardrobeImages] No picture link at the item\'s images path; the link was left in place', {
      context: LOG_CONTEXT,
      itemId,
      linkId: picture.linkId,
      mountPointId: picture.link.mountPointId,
      relativePath: picture.link.relativePath,
    });
  }
  if (row) {
    await repos.files.delete(row.id);
  } else {
    logger.debug('[WardrobeImages] No files row behind the removed picture', { context: LOG_CONTEXT, itemId, linkId: picture.linkId });
  }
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
  const target = await findPictureByRef(repos, images, fileId);
  if (!target) throw new ForeignWardrobeImageError(home.item.id, fileId);

  // Refuse a tombstone before touching anything.
  await home.resolveMount();
  await removeImageFile(repos, home.item.id, target);

  const { current, changed } = await currentAfterRemoval(repos, images, target, home.item.imageFileId ?? null);
  if (changed) await home.update({ imageFileId: current });

  logger.info('[WardrobeImages] Deleted wardrobe item image', {
    context: LOG_CONTEXT,
    itemId: home.item.id,
    fileId,
    linkId: target.linkId,
    current,
  });
  return current;
}

// ============================================================================
// Lifecycle
// ============================================================================

/**
 * Drop every picture of a deleted item: each mount link (`deleteWithGC`) and
 * the `files` row behind it. Called by all three delete routes after the item
 * is gone; a composite's deletion takes only its own pictures, never its
 * components'. Logs (never throws).
 */
export async function cleanupItemImages(
  repos: RepositoryContainer,
  itemId: string,
  logTag: string,
  meta: Record<string, unknown>,
  imagesFolder?: string,
): Promise<void> {
  let images: ItemPicture[];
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
  for (const picture of images) {
    try {
      await removeImageFile(repos, itemId, picture, imagesFolder);
      removed++;
    } catch (error) {
      logger.warn(`${logTag} Failed to remove a wardrobe item image; continuing`, {
        ...meta,
        itemId,
        linkId: picture.linkId,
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
 *   in the destination (the same bytes de-duplicate to one blob), with its
 *   meta and its subjects. Nothing else changes yet: the `files` rows keep
 *   their source storage key and the source links stay, so a transfer that
 *   fails part-way leaves the source item whole (the shared blob reads the
 *   same through either link). The returned `pendingMove` is applied by
 *   {@link commitMovedImages} once the item has landed and the source copy is
 *   gone.
 * - `copy` (fresh item id): each picture is linked under the new id, its meta
 *   filed for the new item, with a new `files` row linked to the new item.
 *
 * Pictures are carried oldest first: each destination link's meta is stamped
 * as it is written, so the newest picture stays the newest.
 *
 * Either way the returned map takes each picture's old ids (its link, and the
 * id and recorded link of the row behind it) to the destination link it now
 * lives at, so the landed item's `imageFileId` names its picture by its link
 * (refactor 4.17).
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
  const images = [...(await listWardrobeItemImages(repos, args.sourceItemId))].reverse();
  // A move keeps each link's subjects as they are; a copy is filed for the new item.
  const subjectsByLink = args.mode === 'move' && images.length > 0
    ? await repos.docMountLinkMeta.findSubjectsByLinkIds(images.map((p) => p.linkId))
    : new Map<string, string[]>();

  for (const picture of images) {
    const { link, meta } = picture;
    const bytes = await readStoredFileBytes(link);
    if (!bytes) {
      logger.warn('[WardrobeImages] Wardrobe image has no readable bytes; not carried', {
        context: LOG_CONTEXT,
        linkId: picture.linkId,
        itemId: args.sourceItemId,
      });
      continue;
    }
    // The row behind the picture: a move repoints it, a copy copies it, and an
    // item that still names the picture by it is mapped through it.
    const row = await findFileRowForId(picture.linkId, repos);

    // The destination link takes the picture's meta with its bytes (refactor
    // 4.17 Phase 7).
    const carried: LinkMetaWrite = args.mode === 'move'
      ? { meta: metaInputOf(meta), subjects: subjectsByLink.get(picture.linkId) ?? [args.sourceItemId] }
      : { meta: { ...metaInputOf(meta), tags: [args.destinationItemId] }, subjects: [args.destinationItemId] };
    const written = await writeWardrobeItemImage({
      mountPointId: args.destinationMountPointId,
      itemId: args.destinationItemId,
      kind: kindOfSource(meta.source),
      content: bytes.bytes,
      contentType: storedMimeTypeOf(link),
      description: link.description || undefined,
      leafName: link.fileName,
      ...(args.imagesFolder && { imagesFolder: args.imagesFolder }),
      ...carried,
    });
    const storageKey = buildMountBlobStorageKey(args.destinationMountPointId, written.blobId);

    // The landed item references this picture by its destination link.
    fileIdMap.set(picture.linkId, written.linkId);
    if (row) {
      fileIdMap.set(row.id, written.linkId);
      if (row.mountLinkId) fileIdMap.set(row.mountLinkId, written.linkId);
    }

    if (args.mode === 'move') {
      pendingMove.repoints.push({
        fileId: row?.id ?? null,
        storageKey,
        linkId: written.linkId,
        destinationLink: { mountPointId: args.destinationMountPointId, leafName: written.leafName },
        sourceLink: link.mountPointId !== args.destinationMountPointId
          ? { mountPointId: link.mountPointId, leafName: link.fileName }
          : null,
      });
    } else if (row) {
      const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...rest } = row;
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
      logger.debug('[WardrobeImages] Copied a picture for a transfer', {
        context: LOG_CONTEXT,
        linkId: picture.linkId,
        copyFileId: copy.id,
        copyLinkId: written.linkId,
      });
    } else {
      logger.debug('[WardrobeImages] Copied a picture with no files row behind it; its link and meta only', {
        context: LOG_CONTEXT,
        linkId: picture.linkId,
        copyLinkId: written.linkId,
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
    /** The `files` row behind the picture, to repoint; null when it has none. */
    fileId: string | null;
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
 * still readable there) rather than being left pointing at nothing; a picture
 * with no row behind it has nothing to repoint, and its source link goes.
 */
export async function commitMovedImages(
  repos: Pick<RepositoryContainer, 'files'>,
  itemId: string,
  pending: PendingImageMove,
  imagesFolder?: string,
): Promise<void> {
  const toDrop: Array<{ mountPointId: string; leafName: string }> = [];
  for (const { fileId, storageKey, linkId, sourceLink } of pending.repoints) {
    if (!fileId) {
      logger.debug('[WardrobeImages] Moved picture has no files row to repoint', { context: LOG_CONTEXT, itemId, linkId });
      if (sourceLink) toDrop.push(sourceLink);
      continue;
    }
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
