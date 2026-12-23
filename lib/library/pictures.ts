/**
 * The pictures the viewers and the picture grids show, for both UIs: a
 * picture as the detail viewer takes it, a character's album links, and the
 * wardrobe items' pictures with the answer they are read from.
 *
 * @module lib/library/pictures
 */

import type { GenerationModeration } from '@/lib/schemas/mount-index.types'

export interface CharacterGalleryLink {
  characterId: string
  characterName: string
  linkId: string
}

export interface ImageData {
  id: string
  /**
   * When the image originates from a character/user vault gallery (Phase 3+
   * photos), `id` is a doc_mount_file_links id and `linkId` is set to the
   * same value. The save-to-gallery action always sends `{ linkId }`, with
   * this or `id`: a stored file is named by its link id (refactor 4.17).
   */
  linkId?: string
  filename: string
  filepath: string
  url?: string
  mimeType: string
  size: number
  width?: number
  height?: number
  createdAt: string
  tags?: Array<{
    id?: string
    tagType: string
    tagId: string
  }>
  characterGalleryLinks?: CharacterGalleryLink[]
  /** Set when an uncensored profile drew it; drives the Uncensored badge. */
  generationModeration?: GenerationModeration | null
}

export interface Character {
  id: string
  name: string
  defaultImageId?: string | null
}

export interface GalleryImage {
  /** doc_mount_file_links.id — the canonical id for set-as-avatar, delete, etc. */
  id: string
  filename: string
  /** mount-blob URL the UI uses as `<img src>`. */
  filepath: string
  /** Optional explicit URL override; rarely set. */
  url?: string
  mimeType: string | null
  size: number
  width?: number
  height?: number
  createdAt: string
  caption: string | null
  /**
   * Free-form retrieval tags parsed out of the kept-image frontmatter
   * (the same `tags: [...]` field `keep_image` writes). These are
   * informational only — they no longer drive gallery membership.
   */
  tags: string[]
  /** Set when an uncensored profile drew these bytes; drives the Uncensored badge. */
  generationModeration?: GenerationModeration | null
}

export interface GalleryImageCaption {
  title: string
  detail: string
}

/**
 * One generated picture of a wardrobe item the character can reach (own
 * vault, a group's store, Quilltap General). `id` is the `files.id`; `url` is
 * the thumbnail the tile shows and `fullUrl` the full-size image.
 */
export interface WardrobeGalleryImage extends GalleryImage {
  fullUrl: string
  itemId: string
  itemTitle: string
  locationLabel: string
  itemArchived: boolean
  isCurrentItemImage: boolean
  generationPrompt: string | null
  generationModel: string | null
}

interface WardrobeGalleryImageEntry {
  fileId: string
  fileName: string
  url: string
  thumbnailUrl: string
  mimeType: string | null
  fileSizeBytes: number
  width: number | null
  height: number | null
  createdAt: string
  generationPrompt: string | null
  generationModel: string | null
  itemId: string
  itemTitle: string
  locationLabel: string
  itemArchived: boolean
  isCurrentItemImage: boolean
  generationModeration?: GenerationModeration | null
}

export interface WardrobeImagesListResponse {
  entries: WardrobeGalleryImageEntry[]
  total: number
}

export function toWardrobeGalleryImage(entry: WardrobeGalleryImageEntry): WardrobeGalleryImage {
  return {
    id: entry.fileId,
    filename: entry.fileName,
    filepath: entry.url,
    // The tile shows the thumbnail; the detail view and download use `fullUrl`.
    url: entry.thumbnailUrl,
    fullUrl: entry.url,
    mimeType: entry.mimeType,
    size: entry.fileSizeBytes,
    width: entry.width ?? undefined,
    height: entry.height ?? undefined,
    createdAt: entry.createdAt,
    caption: null,
    tags: [],
    itemId: entry.itemId,
    itemTitle: entry.itemTitle,
    locationLabel: entry.locationLabel,
    itemArchived: entry.itemArchived,
    isCurrentItemImage: entry.isCurrentItemImage,
    generationPrompt: entry.generationPrompt,
    generationModel: entry.generationModel,
    generationModeration: entry.generationModeration ?? null,
  }
}
