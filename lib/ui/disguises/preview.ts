/**
 * A disguise's portrait address and its pronouns in words. Shared by the React
 * and the Angular Disguises. Client-safe: pure.
 *
 * @module lib/ui/disguises/preview
 */

import type { Pronouns } from '@/lib/schemas/character.types'
import { wardrobeImageThumbnailUrl } from '@/lib/wardrobe/item-images-client'

/** The thumbnail URL of a disguise's current portrait, or null. */
export function disguisePortraitUrl(imageFileId: string | null | undefined): string | null {
  return imageFileId ? wardrobeImageThumbnailUrl(imageFileId) : null
}

/** "she/her/her". */
export function pronounsLabel(pronouns: Pronouns | null | undefined): string | null {
  return pronouns ? `${pronouns.subject}/${pronouns.object}/${pronouns.possessive}` : null
}
