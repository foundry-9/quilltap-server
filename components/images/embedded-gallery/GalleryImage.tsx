'use client'

import { UncensoredBadge } from '@/components/images/UncensoredBadge'
import { Icon } from '@/components/ui/icon'
import type { GalleryImageProps } from './types'

/** One tile of the wardrobe pictures' read-only grid (`GalleryGrid`). */
export function GalleryImage({
  image,
  index,
  isMissingImage,
  onImageClick,
  onImageError,
  onDownloadImage,
  caption,
}: GalleryImageProps) {
  const getImageUrl = () => {
    if (image.url) return image.url
    return image.filepath.startsWith('/') ? image.filepath : `/${image.filepath}`
  }

  return (
    <div className="relative group">
      <button
        onClick={() => {
          onImageClick(index)
        }}
        className="relative aspect-square w-full overflow-hidden rounded-lg qt-bg-muted hover:ring-2 hover:qt-ring-brand focus:outline-none focus:ring-2 qt-focus-ring transition-all"
      >
        {isMissingImage ? (
          <div className="absolute inset-0 flex items-center justify-center qt-text-secondary">
            <Icon name="image" className="w-8 h-8" />
          </div>
        ) : (

          <img
            src={getImageUrl()}
            alt={image.filename}
            className="absolute inset-0 w-full h-full object-cover"
            onError={() => {
              console.warn('Image failed to load in gallery', { imageId: image.id })
              onImageError()
            }}
          />
        )}

        {/* Source caption — where the picture comes from */}
        {caption && (
          <div
            className="qt-gallery-caption absolute inset-x-0 bottom-0 px-1.5 pt-4 pb-1 text-left pointer-events-none"
            title={`${caption.title} — ${caption.detail}`}
          >
            <div className="qt-gallery-caption-title truncate">{caption.title}</div>
            <div className="qt-gallery-caption-detail truncate">{caption.detail}</div>
          </div>
        )}

        {/* Uncensored, when an uncensored profile drew it */}
        {image.generationModeration && (
          <div className="absolute top-1 left-1 flex flex-col items-start gap-1">
            <UncensoredBadge moderation={image.generationModeration} />
          </div>
        )}
      </button>

      {/* Action buttons overlay */}
      <div className={`absolute ${caption ? 'top-1' : 'bottom-1'} right-1 flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity`}>
        {!isMissingImage && (
          <button
            onClick={(e) => {
              onDownloadImage(e)
            }}
            className="p-1.5 rounded-full qt-shadow-md qt-bg-card qt-text-secondary hover:qt-bg-primary hover:qt-text-on-primary transition-colors"
            title="Download image"
            aria-label="Download image"
          >
            <Icon name="download" className="w-4 h-4" />
          </button>
        )}
      </div>
    </div>
  )
}
