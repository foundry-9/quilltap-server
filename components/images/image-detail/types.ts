/**
 * TypeScript interfaces and types for ImageDetailModal
 */

import type { ImageData } from '@/lib/library/pictures'

export type { Character, CharacterGalleryLink, ImageData } from '@/lib/library/pictures'

export interface ImageDetailModalProps {
  isOpen: boolean
  onClose: () => void
  image: ImageData
  onPrev?: () => void
  onNext?: () => void
  onAvatarSet?: () => void // Callback when avatar is set to refresh parent
}

// EntityType is now only 'character' - personas have been migrated to characters with controlledBy: 'user'
export type EntityType = 'character'
