/**
 * TypeScript interfaces and types for ImageDetailModal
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
