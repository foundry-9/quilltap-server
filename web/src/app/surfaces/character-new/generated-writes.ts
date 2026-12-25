import { inject } from '@angular/core';

import type { GeneratedPhysicalDescription, GeneratedWardrobeItem } from '@/lib/ui/character/ai-wizard';
import { createGeneratedWardrobeItems, putGeneratedPhysicalDescription, wardrobeCreatedMessage, wardrobeFailureMessage } from '@/lib/ui/character/save-generated';

import { ToastService } from '../../ui/toast.service';

/**
 * Writing the wizard's physical description and wardrobe to a character, and
 * saying how it went: the ports of `saveGeneratedPhysicalDescription` and
 * `saveGeneratedWardrobeItems` (`app/aurora/shared/`), over the same requests
 * (`lib/ui/character/save-generated.ts`). Call it in an injection context.
 */
export function injectGeneratedWrites() {
  const toasts = inject(ToastService);
  return {
    physicalDescription: async (characterId: string, looks: GeneratedPhysicalDescription, failure: string): Promise<void> => {
      const refusal = await putGeneratedPhysicalDescription(characterId, looks, failure);
      if (refusal) toasts.error(refusal);
      else toasts.success('Physical description saved');
    },
    /** `lead` begins the sentence about what did not save (“Character created, but ”). */
    wardrobe: async (characterId: string, items: GeneratedWardrobeItem[], lead = ''): Promise<void> => {
      const made = await createGeneratedWardrobeItems(characterId, items);
      if (made.saved > 0) toasts.success(wardrobeCreatedMessage(made));
      if (made.failed > 0) toasts.error(lead + wardrobeFailureMessage(made.failed));
    },
  };
}
