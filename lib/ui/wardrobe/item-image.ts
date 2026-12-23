/**
 * The item editor's Picture section: what may be hung, how an image profile
 * is named in its picker, and the caption that says who drew the current
 * picture. Pure; shared by both UIs.
 *
 * @module lib/ui/wardrobe/item-image
 */

import type { WardrobeItemImageGenerateResponse, WardrobeItemImageSummary } from '@/lib/wardrobe/item-images-client'

/** Types accepted by Upload — the same set as Import from image. */
export const WARDROBE_IMAGE_ACCEPT = 'image/jpeg,image/png,image/webp,image/gif'
export const WARDROBE_IMAGE_TYPES = new Set(WARDROBE_IMAGE_ACCEPT.split(','))
/** Upload ceiling, checked here before the bytes travel (the route checks again). */
export const WARDROBE_IMAGE_MAX_BYTES = 10 * 1024 * 1024

/** The fields of `/api/v1/image-profiles` the picker renders. */
export interface ImageProfileOption {
  id: string
  name: string
  provider: string
  modelName: string
  isDefault?: boolean
  isDangerousCompatible?: boolean
}

export function profileLabel(p: ImageProfileOption): string {
  return `${p.name}${p.isDefault ? ' (default)' : ''} — ${p.provider}/${p.modelName}${
    p.isDangerousCompatible ? ' · uncensored' : ''
  }`
}

/** Who drew the current picture, and whether it took the long way round. */
export function pictureCaption(
  currentImage: WardrobeItemImageSummary | null,
  lastGeneration: WardrobeItemImageGenerateResponse | null,
  isCatalogue: boolean,
): string | null {
  if (!currentImage) return null
  const parts: string[] = []
  if (lastGeneration && lastGeneration.current === currentImage.fileId) {
    parts.push(`Drawn by ${lastGeneration.profile.name}`)
    if (lastGeneration.rerouted) parts.push('rerouted to the uncensored desk')
  } else if (currentImage.source === 'GENERATED') {
    parts.push(currentImage.model ? `Drawn by ${currentImage.model}` : 'Drawn to order')
  } else if (currentImage.source === 'IMPORTED') {
    parts.push('From the imported photograph')
  } else {
    parts.push('Hung by hand')
  }
  if (isCatalogue) parts.push('catalogue shot')
  return parts.join(' · ')
}
