import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import type { ProfileFormData } from '@/lib/ui/profiles/connection-form';

import type { SetField } from './profile-draft';

/**
 * A Courier profile's own fields: which LLM the operator carries to, and how.
 * The port of `CourierFields`
 * (`components/profiles/ConnectionProfileFields.tsx`).
 */
@Component({
  selector: 'qt-courier-profile-fields',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block space-y-4' },
  template: `
    <div>
      <label for="courierModelNameModal" class="block qt-text-label mb-2">Which LLM will you carry to? (informational)</label>
      <input
        #model
        type="text"
        id="courierModelNameModal"
        name="modelName"
        class="qt-input"
        placeholder="e.g., Claude Opus 4.7, ChatGPT o3, Local Llama via LM Studio"
        [value]="draft().modelName"
        (input)="setField()('modelName', model.value)"
      />
      <p class="qt-text-xs mt-1">
        Free text — appears on the placeholder bubble so you remember which LLM to paste into. Quilltap does not validate or call it.
      </p>
    </div>

    <div class="space-y-2 pt-2">
      <div class="flex items-center gap-2">
        <input
          #cheap
          type="checkbox"
          id="courierIsCheapModal"
          class="qt-checkbox"
          [checked]="draft().isCheap"
          (change)="setField()('isCheap', cheap.checked)"
        />
        <label for="courierIsCheapModal" class="text-sm">
          Mark as cheap LLM (memory extraction, danger classification, etc.)
        </label>
      </div>
      <div class="flex items-start gap-2">
        <input
          #delta
          type="checkbox"
          id="courierDeltaModeModal"
          class="qt-checkbox mt-0.5"
          [checked]="draft().courierDeltaMode"
          (change)="setField()('courierDeltaMode', delta.checked)"
        />
        <label for="courierDeltaModeModal" class="text-sm">
          <span class="block">Delta mode after first turn</span>
          <span class="qt-text-xs">After the character's first paste-back in a chat, render only what's new since the last reply — the desktop LLM remembers the rest. The bubble still keeps a full-context fallback you can swap to if your destination LLM has lost the conversation.</span>
        </label>
      </div>
    </div>

    <div class="qt-text-xs">
      The Courier does not expose tools, web search, or image uploads. Memories, character manifestos, scene state, and wardrobe context are all still bundled into the prompt as normal — the external LLM just doesn't have any way to call back into Quilltap.
    </div>
  `,
})
export class CourierProfileFields {
  readonly draft = input.required<ProfileFormData>();
  readonly setField = input.required<SetField<ProfileFormData>>();
}
