'use client'

/**
 * The wardrobe pictures' read-only grid (`WardrobeImagesSection`). The
 * character's album and Avatar Rolls, which this grid also drew, are Library
 * views since refactor 4.17 spec 7 Phase 9; what is left here is the grid the
 * item families' pictures use: open, download, and a caption naming the item.
 */

import { GalleryImage } from './GalleryImage'
import type { GalleryImage as GalleryImageType, GalleryImageCaption } from './types'

interface GalleryGridProps {
  images: GalleryImageType[]
  thumbnailSize: number
  missingImages: Set<string>
  onImageClick: (index: number) => void
  onImageError: (imageId: string) => void
  onDownloadImage: (e: React.MouseEvent, image: GalleryImageType) => void
  /** Per-image source caption laid over the tile (see `GalleryImageCaption`). */
  captionFor?: (image: GalleryImageType) => GalleryImageCaption | undefined
}

export function GalleryGrid({
  images,
  thumbnailSize,
  missingImages,
  onImageClick,
  onImageError,
  onDownloadImage,
  captionFor,
}: GalleryGridProps) {
  return (
    <div
      className="grid gap-2"
      style={{
        gridTemplateColumns: `repeat(auto-fill, minmax(${thumbnailSize}px, 1fr))`,
      }}
    >
      {images.map((image, index) => (
        <GalleryImage
          key={image.id}
          image={image}
          index={index}
          isMissingImage={missingImages.has(image.id)}
          onImageClick={() => onImageClick(index)}
          onImageError={() => onImageError(image.id)}
          onDownloadImage={(e) => onDownloadImage(e, image)}
          caption={captionFor?.(image)}
        />
      ))}
    </div>
  )
}
