import { ChangeDetectionStrategy, Component } from '@angular/core';

import { DEFAULT_MEMORY_CASCADE_PREFERENCES, MEMORY_CASCADE_ACTIONS } from '@/lib/ui/settings/chat-settings-options';

import { SettingsCard } from '../../../ui/settings-card';
import { ChatSettingsCard, WITH_CHAT_SETTINGS } from '../shared/chat-settings-card';
import { CONTROLLED } from '../shared/controlled';
import { fieldId } from '../shared/field-id';

/**
 * The Memory Cascade card: what becomes of a message's memories when it is
 * deleted or regenerated. The port of `MemoryCascadeSettings`.
 */
@Component({
  selector: 'qt-memory-cascade-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CONTROLLED, SettingsCard, WITH_CHAT_SETTINGS],
  host: { class: 'block' },
  template: `
    <qt-with-chat-settings>
      <ng-template qtChatSettingsLoaded let-settings>
        @let cascade = settings.memoryCascadePreferences ?? fallback;
        <qt-settings-card
          title="Memory Cascade Behavior"
          subtitle="Control what happens to auto-extracted memories when you delete or regenerate messages."
        >
          <div class="space-y-6">
            <div>
              <label class="qt-text-label block mb-2" [attr.for]="id + '-delete'">When deleting a message:</label>
                <select
                  class="qt-select w-full"
                  [id]="id + '-delete'"
                  [qtValue]="cascade.onMessageDelete"
                  [disabled]="saving()"
                  (qtValueChange)="edits.merge('memoryCascadePreferences', { onMessageDelete: $any($event) })"
                >
                  @for (action of actions; track action.value) {
                    <option [value]="action.value">{{ action.label }}</option>
                  }
                </select>
                <p class="qt-text-xs qt-text-secondary mt-1">{{ describe(cascade.onMessageDelete) }}</p>
            </div>
            <div>
              <label class="qt-text-label block mb-2" [attr.for]="id + '-swipe'">When regenerating a response (swipe):</label>
                <select
                  class="qt-select w-full"
                  [id]="id + '-swipe'"
                  [qtValue]="cascade.onSwipeRegenerate"
                  [disabled]="saving()"
                  (qtValueChange)="edits.merge('memoryCascadePreferences', { onSwipeRegenerate: $any($event) })"
                >
                  @for (action of swipeActions; track action.value) {
                    <option [value]="action.value">{{ action.label }}</option>
                  }
                </select>
                <p class="qt-text-xs qt-text-secondary mt-1">{{ describe(cascade.onSwipeRegenerate) }}</p>
            </div>
          </div>
        </qt-settings-card>
      </ng-template>
    </qt-with-chat-settings>
  `,
})
export class MemoryCascadeCard extends ChatSettingsCard {
  protected readonly id = fieldId();
  protected readonly fallback = DEFAULT_MEMORY_CASCADE_PREFERENCES;
  protected readonly actions = MEMORY_CASCADE_ACTIONS;
  /** A swipe has no moment to ask in. */
  protected readonly swipeActions = MEMORY_CASCADE_ACTIONS.filter((action) => action.value !== 'ASK_EVERY_TIME');

  protected describe(value: string): string | undefined {
    return this.actions.find((action) => action.value === value)?.description;
  }
}
