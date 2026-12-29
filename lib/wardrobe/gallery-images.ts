/**
 * Wardrobe pictures for a character's Aurora gallery — every generated image
 * of every wardrobe item the character can reach.
 *
 * "Can reach" is the character's wearable pool (`loadWearablePool`): their own
 * vault, the stores of every group they belong to, and Quilltap General. There
 * is no chat here, so the project tier — which is a property of a chat, not a
 * character — is not part of it. Archived items are included (their pictures
 * still exist) and flagged, and a shadowed copy is reported from the tier
 * that wins, as everywhere else.
 *
 * A picture is a link filed for its item, with its meta (see
 * `item-images.ts`); this module reads every item's links and their meta in
 * one bulk lookup (`findStoredFilesBySubjects`) and keeps the GENERATED
 * images.
 * Read-only: managing an item's pictures stays with the item editor.
 *
 * Server-only.
 *
 * @module lib/wardrobe/gallery-images
 */

import { readOr } from '@/lib/database/repositories/read-or';
import { logger } from '@/lib/logger';
import type { GenerationModeration } from '@/lib/schemas/mount-index.types';
import { findUncensoredImages } from '@/lib/photos/uncensored-images';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import { findStoredFilesBySubjects, storedMimeTypeOf } from '@/lib/files/stored-file-records';
import { loadWearablePool } from '@/lib/wardrobe/pool';
import { noMounts } from '@/lib/mount-index/unread-tier';
import {
  itemPictureOf,
  pictureIdOf,
  resolvePictureRefs,
  wardrobeImageThumbnailUrl,
  wardrobeImageUrl,
  type ItemPicture,
} from '@/lib/wardrobe/item-images';
import {
  wardrobeOriginLabel,
  type WardrobeContainerScope,
} from '@/lib/wardrobe/wardrobe-container';

const LOG_CONTEXT = 'wardrobe.gallery-images';

/** One wardrobe picture, as the gallery renders it. */
export interface WardrobeGalleryImageEntry {
  fileId: string;
  fileName: string;
  url: string;
  thumbnailUrl: string;
  mimeType: string | null;
  fileSizeBytes: number;
  width: number | null;
  height: number | null;
  createdAt: string;
  generationPrompt: string | null;
  generationModel: string | null;
  itemId: string;
  itemTitle: string;
  /** Which tier the item lives in. */
  scope: WardrobeContainerScope;
  /** Display text for the item's tier: "Own wardrobe", "Group · X", "Shared · Quilltap General". */
  locationLabel: string;
  itemArchived: boolean;
  /** True when this is the item's chosen picture (`imageFileId`). */
  isCurrentItemImage: boolean;
  /**
   * Set when an uncensored profile drew these bytes (`findUncensoredImages`,
   * by sha256); null otherwise. Drives the gallery's Uncensored badge.
   */
  generationModeration?: GenerationModeration | null;
}

export interface ListWardrobeGalleryImagesOutput {
  entries: WardrobeGalleryImageEntry[];
  total: number;
}

export const OWN_WARDROBE_LABEL = 'Own wardrobe';

export async function listWardrobeGalleryImages(
  repos: Pick<RepositoryContainer, 'characters' | 'wardrobe' | 'projects' | 'chats' | 'docMountLinkAliases' | 'docMountFileLinks' | 'docMountLinkMeta'>,
  characterId: string,
): Promise<ListWardrobeGalleryImagesOutput> {
  const character = await repos.characters.findById(characterId);
  if (!character) {
    throw new Error(`Character not found: ${characterId}`);
  }
  if (character.archivedAt) {
    // A tombstone's vault may be pruned; there is nothing to show and no
    // reason to go looking.
    logger.debug('[WardrobeGallery] Archived character — no wardrobe pictures', {
      context: LOG_CONTEXT,
      characterId,
    });
    return { entries: [], total: 0 };
  }

  // No chat, so no project tier: pass it explicitly empty.
  const pool = await loadWearablePool(repos, characterId, noMounts());
  const items = Array.from(pool.byId.values());
  if (items.length === 0) return { entries: [], total: 0 };

  const itemsById = new Map(items.map((item) => [item.id, item]));
  // Each item's links with their meta; a picture filed for two reachable
  // items is shown once, under the first.
  const bySubject = await findStoredFilesBySubjects(items.map((item) => item.id), repos);
  const pictures = new Map<string, { picture: ItemPicture; item: (typeof items)[number] }>();
  let filed = 0;
  for (const [subjectId, records] of bySubject) {
    const item = itemsById.get(subjectId);
    if (!item) continue;
    for (const record of records) {
      filed++;
      const picture = itemPictureOf(record);
      if (!picture || picture.meta.category !== 'IMAGE' || picture.meta.source !== 'GENERATED') continue;
      if (!pictures.has(picture.linkId)) pictures.set(picture.linkId, { picture, item });
    }
  }

  const listed = Array.from(pictures.values());
  const uncensored = await findUncensoredImages(repos, listed.map(({ picture }) => picture.link.sha256));
  // An item's current pick, as the picture link it names (a retired row id
  // through its alias).
  const currentRefs = await readOr(new Map<string, string>(), () => resolvePictureRefs(
    repos,
    items.map((item) => item.imageFileId),
    new Set(pictures.keys()),
  ), 'a current picture named by a retired id is not marked');

  const entries: WardrobeGalleryImageEntry[] = [];
  for (const { picture, item } of listed) {
    const { link, meta } = picture;
    // A picture is named by its link id (`pictureIdOf`).
    const pictureId = pictureIdOf(picture);
    entries.push({
      fileId: pictureId,
      fileName: link.fileName,
      url: wardrobeImageUrl(pictureId),
      thumbnailUrl: wardrobeImageThumbnailUrl(pictureId),
      mimeType: storedMimeTypeOf(link),
      fileSizeBytes: link.fileSizeBytes,
      width: meta.width ?? null,
      height: meta.height ?? null,
      createdAt: String(meta.createdAt),
      generationPrompt: meta.generationPrompt ?? null,
      generationModel: meta.generationModel ?? null,
      itemId: item.id,
      itemTitle: item.title,
      scope: item.origin.scope,
      locationLabel: wardrobeOriginLabel(item.origin) ?? OWN_WARDROBE_LABEL,
      itemArchived: !!item.archivedAt,
      isCurrentItemImage: !!item.imageFileId && (item.imageFileId === pictureId || currentRefs.get(item.imageFileId) === pictureId),
      generationModeration: uncensored.get(link.sha256) ?? null,
    });
  }

  entries.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));

  logger.debug('[WardrobeGallery] Listed wardrobe pictures', {
    context: LOG_CONTEXT,
    characterId,
    itemCount: items.length,
    filedLinkCount: filed,
    returned: entries.length,
  });

  return { entries, total: entries.length };
}
