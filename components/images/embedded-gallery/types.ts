/**
 * Types for the Aurora character page's Photos card. The album and the
 * Avatar Rolls are Library views (refactor 4.17 spec 7 Phase 9); the grid
 * types here are the wardrobe pictures' (`WardrobeImagesSection`, over
 * `GalleryGrid`). An `id` is a `doc_mount_file_links.id`; `filepath` is the
 * URL the UI can drop straight into `<img src>`.
 */

import type { GenerationModeration } from '@/lib/schemas/mount-index.types'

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

export interface EmbeddedPhotoGalleryProps {
  entityId: string
  entityName: string
  /** Told when a picture here became the character's avatar. */
  onAvatarChange?: (imageId: string | null) => void
  onRefresh?: () => void
  /**
   * An anchor id whose navigation (`revealAnchor`) opens the album, which
   * otherwise starts collapsed like the avatar rolls and wardrobe pictures.
   */
  revealAnchor?: string
}

export interface GalleryImageProps {
  image: GalleryImage
  index: number
  isMissingImage: boolean
  onImageClick: (index: number) => void
  onImageError: () => void
  onDownloadImage: (e: React.MouseEvent) => void
  /**
   * Optional caption laid over the foot of the tile — where the picture comes
   * from. The wardrobe grid uses it for the item's title and tier. When set,
   * the action buttons move to the top corner so they never cover it.
   */
  caption?: GalleryImageCaption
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
