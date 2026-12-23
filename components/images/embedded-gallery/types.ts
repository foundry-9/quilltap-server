/**
 * Types for the Aurora character page's Photos card. The album and the
 * Avatar Rolls are Library views (refactor 4.17 spec 7 Phase 9); the grid
 * types here are the wardrobe pictures' (`WardrobeImagesSection`, over
 * `GalleryGrid`). An `id` is a `doc_mount_file_links.id`; `filepath` is the
 * URL the UI can drop straight into `<img src>`.
 */

import type { GalleryImage, GalleryImageCaption } from '@/lib/library/pictures'

export type { GalleryImage, GalleryImageCaption, WardrobeGalleryImage } from '@/lib/library/pictures'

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
