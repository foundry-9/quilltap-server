import { ChangeDetectionStrategy, Component } from '@angular/core';

import { MEMORY_CASCADE_ACTIONS } from '@/lib/ui/settings/chat-settings-options';

import type { MemoryCascadeAction } from '@/lib/schemas/settings.types';
import { cascadeChoicePatch, removesMemories, savedCascadeChoice, type LineAct } from '@/lib/settings/memory-cascade';

import { SettingsCard } from '../../../ui/settings-card';
import { ChatSettingsCard, WITH_CHAT_SETTINGS } from '../shared/chat-settings-card';
import { CONTROLLED } from '../shared/controlled';
import { fieldId } from '../shared/field-id';

/**
 * The Memory Cascade card: what becomes of a message's memories when it is
 * deleted or regenerated.
 */
@Component({
  selector: 'qt-memory-cascade-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CONTROLLED, SettingsCard, WITH_CHAT_SETTINGS],
  host: { class: 'block' },
  template: `
    <qt-with-chat-settings>
      <ng-template qtChatSettingsLoaded let-settings>
        @let cascade = settings.memoryCascadePreferences;
        @let onDelete = saved('delete', cascade);
        @let onSwipe = saved('regenerate', cascade);
        <qt-settings-card
          title="Memory Cascade Behavior"
          subtitle="Control what happens to auto-extracted memories when you delete or regenerate messages."
        >
          <div class="space-y-6">
            <p class="qt-alert-warning text-sm">
              Take heed: a turn is remembered all of a piece. Choose to strike memories out, and every memory of the whole turn goes,
              those of its other lines included, each time you delete a message or regenerate a reply, and nobody will ask you first.
            </p>
            <div>
              <label class="qt-text-label block mb-2" [attr.for]="id + '-delete'">When deleting a message:</label>
                <select
                  class="qt-select w-full"
                  [id]="id + '-delete'"
                  [qtValue]="onDelete.action"
                  [disabled]="saving()"
                  (qtValueChange)="save('delete', $any($event))"
                >
                  @for (action of actions; track action.value) {
                    <option [value]="action.value">{{ action.label }}</option>
                  }
                </select>
                <p class="qt-text-xs qt-text-secondary mt-1">{{ describe(onDelete.action) }}</p>
                @if (onDelete.unconfirmed) {
                  <p class="qt-text-xs qt-text-secondary mt-1">{{ unconfirmed }}</p>
                }
            </div>
            <div>
              <label class="qt-text-label block mb-2" [attr.for]="id + '-swipe'">When regenerating a response (swipe):</label>
                <select
                  class="qt-select w-full"
                  [id]="id + '-swipe'"
                  [qtValue]="onSwipe.action"
                  [disabled]="saving()"
                  (qtValueChange)="save('regenerate', $any($event))"
                >
                  @for (action of swipeActions; track action.value) {
                    <option [value]="action.value">{{ action.label }}</option>
                  }
                </select>
                <p class="qt-text-xs qt-text-secondary mt-1">{{ describe(onSwipe.action) }}</p>
                @if (onSwipe.unconfirmed) {
                  <p class="qt-text-xs qt-text-secondary mt-1">{{ unconfirmed }}</p>
                }
            </div>
          </div>
        </qt-settings-card>
      </ng-template>
    </qt-with-chat-settings>
  `,
})
export class MemoryCascadeCard extends ChatSettingsCard {
  protected readonly id = fieldId();
  protected readonly actions = MEMORY_CASCADE_ACTIONS;
  /** A regenerate reads the turn again in any case, so it has no plain "delete". */
  protected readonly swipeActions = MEMORY_CASCADE_ACTIONS.filter((action) => action.value !== 'DELETE_MEMORIES');
  protected readonly unconfirmed =
    'This was set down before it covered the whole turn, so you will be asked once more before memories of other lines are struck out.';

  /** The choice as the select shows it, and whether it is one the person will be asked about once more. */
  protected saved(act: LineAct, preferences: Parameters<typeof savedCascadeChoice>[1]) {
    const { action, coversTurn } = savedCascadeChoice(act, preferences);
    return { action, unconfirmed: removesMemories(action) && !coversTurn };
  }

  /** The card says above the selects what such a choice covers, so it is saved with the mark that the person was told. */
  protected save(act: LineAct, action: MemoryCascadeAction): void {
    void this.edits.merge('memoryCascadePreferences', cascadeChoicePatch(act, action));
  }

  protected describe(value: string): string | undefined {
    return this.actions.find((action) => action.value === value)?.description;
  }
}
