/**
 * Persist an AI-generated physical description (from the AI Wizard) to a
 * character, and toast how it went. The write itself is
 * `putGeneratedPhysicalDescription` (`lib/ui/character/save-generated.ts`),
 * shared with the Angular app. Shared by the new-character and edit-character
 * views.
 */

import { showSuccessToast, showErrorToast } from '@/lib/toast'
import type { GeneratedPhysicalDescription } from '@/components/characters/ai-wizard'
import { putGeneratedPhysicalDescription } from '@/lib/ui/character/save-generated'

export async function saveGeneratedPhysicalDescription(
  characterId: string,
  pd: GeneratedPhysicalDescription,
  opts: {
    /**
     * Error-toast text when the save fails and the server sent no `error`;
     * the two views word it differently.
     */
    failureMessage: string
  }
): Promise<void> {
  const failure = await putGeneratedPhysicalDescription(characterId, pd, opts.failureMessage)
  if (failure) showErrorToast(failure)
  else showSuccessToast('Physical description saved')
}
