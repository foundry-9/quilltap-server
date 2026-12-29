import { ChangeDetectionStrategy, Component, computed } from '@angular/core';

import { MEMORY_SETTING_DEFAULTS } from '@/lib/memory/settings-defaults';
import { queryKeys } from '@/lib/query/keys';
import { type MemoryRecallSettings } from '@/lib/schemas/settings.types';

import { BoxedToggle } from '../shared/boxed-toggle';
import { CONTROLLED } from '../shared/controlled';
import { DamagedSettingNotice } from '../shared/damaged-setting-notice';
import { fieldId } from '../shared/field-id';
import { injectMemorySettingsDocument } from './memory-settings-document';

const SCOPE_POLICIES: readonly { value: MemoryRecallSettings['scopePolicy']; label: string; description: string }[] = [
  {
    value: 'down-weight',
    label: 'Down-weight (recommended)',
    description:
      'Apply a strong penalty so a memory tied to another project rarely surfaces here — but never fully hide it. A powerful match can still break through.',
  },
  {
    value: 'exclude',
    label: 'Exclude',
    description:
      'Drop project-specific memories from other projects out of this chat entirely. The firmest guard against cross-project leakage.',
  },
];

/**
 * The Recall card: what becomes of a memory tied to another project, whether
 * related memories come along, and whether past conversations are consulted every
 * turn.
 */
@Component({
  selector: 'qt-memory-recall-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BoxedToggle, CONTROLLED, DamagedSettingNotice],
  host: { class: 'block' },
  template: `
    @if (recall.loading()) {
      <p class="qt-text-small qt-text-muted">Loading recall settings&hellip;</p>
    } @else if (!recall.ready()) {
      <p class="qt-text-small qt-text-destructive">{{ recall.error() }}</p>
    } @else {
      <div class="space-y-4">
        <p class="qt-text-small qt-text-muted">
          When a character files away something true only inside a particular project or story, that memory shouldn&rsquo;t come wandering into an unrelated conversation. This setting decides what becomes of such a memory when it tries to surface in a chat belonging to a different project.
        </p>

        @if (recall.damaged()) {
          <qt-damaged-setting-notice [saving]="recall.saving()" (save)="recall.saveAsShown()">Until then, characters recall by the default settings, no new memories are taken down, and the maintenance rounds stand idle.</qt-damaged-setting-notice>
        }

        <div>
          <label class="qt-text-label block mb-2" [attr.for]="id">Cross-project memories:</label>
          <select
            class="qt-select w-full"
            [id]="id"
            [qtValue]="recall.config().scopePolicy"
            [disabled]="recall.saving()"
            (qtValueChange)="apply('scopePolicy', $any($event))"
          >
            @for (policy of policies; track policy.value) {
              <option [value]="policy.value">{{ policy.label }}</option>
            }
          </select>
          @if (chosen(); as policy) {
            <p class="qt-text-xs qt-text-secondary mt-1">{{ policy.description }}</p>
          }
        </div>

        <qt-boxed-toggle
          label="Follow the threads between memories"
          labelClass="font-medium qt-text"
          textClass="qt-text-small mt-1"
          [checked]="recall.config().expandRelated"
          [disabled]="recall.saving()"
          (toggled)="apply('expandRelated', $event)"
        >
          When a memory surfaces, gather the handful of others it is bound to and let them compete for a place in the recollection too. This rescues the memory that is plainly relevant by association yet never quite matched the words of the moment. A touch more work each turn; left off unless you ask for it.
        </qt-boxed-toggle>

        <qt-boxed-toggle
          label="Consult past conversations every turn"
          labelClass="font-medium qt-text"
          textClass="qt-text-small mt-1"
          [checked]="recall.config().perTurnConversationSummaries"
          [disabled]="recall.saving()"
          (toggled)="apply('perTurnConversationSummaries', $event)"
        >
          Ordinarily the Book re-reads its shelf of past conversations only at the opening of a chat, whenever it takes down a fresh summary, and when somebody speaks of days gone by. Switch this on and it consults that shelf on <em>every</em> turn, so the list of pertinent past dialogues never lags behind the talk at hand. It rides along on the reckoning already made for the memory search, so it asks nothing further of your embedding provider — merely a little more reading, and a few more lines in each whisper. Off unless you ask for it, and it applies to every conversation alike.
        </qt-boxed-toggle>

        @if (recall.error(); as message) {
          <p class="qt-text-small qt-text-destructive">{{ message }}</p>
        }
      </div>
    }
  `,
})
export class MemoryRecallCard {
  protected readonly id = fieldId();
  protected readonly policies = SCOPE_POLICIES;
  protected readonly recall = injectMemorySettingsDocument<MemoryRecallSettings>({
    queryKey: queryKeys.memories.recallConfig,
    url: '/api/v1/memories?action=recall-config',
    defaults: MEMORY_SETTING_DEFAULTS.recall,
    noun: 'recall settings',
  });
  protected readonly chosen = computed(() =>
    this.policies.find((policy) => policy.value === this.recall.config().scopePolicy),
  );

  /** Show a change at once and save it; a refused save puts back what was in force (#326). */
  protected async apply<K extends keyof MemoryRecallSettings>(key: K, value: MemoryRecallSettings[K]): Promise<void> {
    const previous = this.recall.config()[key];
    this.recall.config.update((config) => ({ ...config, [key]: value }));
    const saved = await this.recall.save({ [key]: value } as Partial<MemoryRecallSettings>);
    if (saved) return;
    this.recall.config.update((config) => (config[key] === value ? { ...config, [key]: previous } : config));
  }
}
