/**
 * Persist AI-generated wardrobe items (from the AI Wizard) to a character, and
 * toast what was made. The writes are `createGeneratedWardrobeItems`
 * (`lib/ui/character/save-generated.ts`), shared with the Angular app. Shared
 * by the new-character and edit-character views.
 */

import { showSuccessToast } from '@/lib/toast'
import type { GeneratedWardrobeItem } from '@/components/characters/ai-wizard'
import { createGeneratedWardrobeItems, wardrobeCreatedMessage } from '@/lib/ui/character/save-generated'

export async function saveGeneratedWardrobeItems(
  characterId: string,
  items: GeneratedWardrobeItem[]
): Promise<{ saved: number; outfits: number }> {
  const made = await createGeneratedWardrobeItems(characterId, items)
  if (made.saved > 0) showSuccessToast(wardrobeCreatedMessage(made))
  return made
}
