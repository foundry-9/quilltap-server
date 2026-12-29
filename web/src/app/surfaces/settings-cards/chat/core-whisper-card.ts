import { ChangeDetectionStrategy, Component, computed } from '@angular/core';

import { DEFAULT_CORE_WHISPER_SETTINGS, type CoreWhisperSettings } from '@/lib/ui/settings/chat-settings-options';

import { injectChatSettings, injectChatSettingsMutation } from '../../../data/chat-settings';
import { SettingsCard } from '../../../ui/settings-card';
import { WITH_CHAT_SETTINGS } from '../shared/chat-settings-card';
import { CONTROLLED } from '../shared/controlled';
import { fieldId } from '../shared/field-id';
import { SettingsToggleRow } from '../shared/settings-toggle-row';

const INTERVALS = [3, 6, 9, 12, 15, 20, 25, 30, 40, 50].map((value) => ({
  value,
  label: `Every ${value} turns${value === 12 ? ' (default)' : ''}`,
}));
const SILENCES = [1, 2, 3, 4, 5, 6, 8, 10, 15, 20].map((value) => ({
  value,
  label: `After ${value} other-voice turn${value === 1 ? '' : 's'}${value === 3 ? ' (default)' : ''}`,
}));
const BUDGETS = [
  { value: 1024, label: '1,024 tokens' },
  { value: 2048, label: '2,048 tokens' },
  { value: 4096, label: '4,096 tokens (default)' },
  { value: 6144, label: '6,144 tokens' },
  { value: 8192, label: '8,192 tokens' },
  { value: 12288, label: '12,288 tokens' },
];

/**
 * The Core Whisper card: when Aurora offers a character its own `Core/` folder
 * before it speaks. These are the instance's defaults; a character and a chat may
 * each say otherwise.
 */
@Component({
  selector: 'qt-core-whisper-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CONTROLLED, SettingsCard, SettingsToggleRow, WITH_CHAT_SETTINGS],
  host: { class: 'block' },
  template: `
    <qt-with-chat-settings>
      <ng-template qtChatSettingsLoaded>
        <qt-settings-card
          title="Aurora's Core Whisper"
          subtitle="A periodic, character-private re-offering of each character's own Core/ vault folder"
        >
          <div class="space-y-6">
            <p class="qt-text-small qt-text-muted italic">
              Now and again, before a character takes the floor, Aurora pauses by the workbench and sets the character&apos;s own plumb line into their hand &mdash; whatever they have filed in their vault under <code class="qt-bg-muted px-1 rounded">Core/</code>. It is an <em>offering</em>, not a reminder; it permits growth, and it does not override the scene.
            </p>

            <qt-settings-toggle-row
              heading="Enable Aurora's Core whisper"
              [checked]="current().enabled !== false"
              [disabled]="writer.saving()"
              (toggled)="patch({ enabled: $event })"
            >
              The master switch. When off, no Core whispers fire anywhere &mdash; regardless of per-chat or per-character overrides.
            </qt-settings-toggle-row>

            <div class="qt-settings-field-group">
              <label class="block qt-settings-section-heading" [attr.for]="id + '-interval'">Whisper Cadence</label>
              <p class="qt-text-small">
                How many of a character&apos;s own turns may pass between offerings. Lower is more attentive; higher is more spacious.
              </p>
              <select
                class="qt-select max-w-xs"
                [id]="id + '-interval'"
                [qtValue]="current().interval ?? 12"
                [disabled]="writer.saving()"
                (qtValueChange)="patch({ interval: +$event })"
              >
                @for (option of intervals; track option.value) {
                  <option [value]="option.value">{{ option.label }}</option>
                }
              </select>
            </div>

            <div class="qt-settings-field-group">
              <label class="block qt-settings-section-heading" [attr.for]="id + '-silence'">Silence Threshold</label>
              <p class="qt-text-small">
                When a character has been quiet while this many <em>other</em> voices have taken the floor in turn, Aurora offers the packet before they re-enter. Useful in busier rooms where convergence pressure builds quickly.
              </p>
              <select
                class="qt-select max-w-xs"
                [id]="id + '-silence'"
                [qtValue]="current().silenceThreshold ?? 3"
                [disabled]="writer.saving()"
                (qtValueChange)="patch({ silenceThreshold: +$event })"
              >
                @for (option of silences; track option.value) {
                  <option [value]="option.value">{{ option.label }}</option>
                }
              </select>
            </div>

            <div class="qt-settings-field-group">
              <label class="block qt-settings-section-heading" [attr.for]="id + '-budget'">Soft Packet Budget</label>
              <p class="qt-text-small">
                A hint, not a hard ceiling. When an assembled <code class="qt-bg-muted px-1 rounded">Core/</code> packet exceeds this size, the logs make a polite note suggesting the operator consider refactoring those documents. The packet is always delivered in full.
              </p>
              <select
                class="qt-select max-w-xs"
                [id]="id + '-budget'"
                [qtValue]="current().packetTokenBudget ?? 4096"
                [disabled]="writer.saving()"
                (qtValueChange)="patch({ packetTokenBudget: +$event })"
              >
                @for (option of budgets; track option.value) {
                  <option [value]="option.value">{{ option.label }}</option>
                }
              </select>
            </div>

            <qt-settings-toggle-row
              heading="Offer the packet after major context transitions"
              [checked]="current().fireOnContextTransition !== false"
              [disabled]="writer.saving()"
              (toggled)="patch({ fireOnContextTransition: $event })"
            >
              When the Librarian folds the recent record into a rolling summary, Aurora offers the next-to-speak character their <code class="qt-bg-muted px-1 rounded">Core/</code> packet on the way back in. After memory has been folded, identity is the proper grounding.
            </qt-settings-toggle-row>

            <div class="border qt-border-default rounded-lg p-4 qt-bg-muted/50 qt-text-small space-y-1">
              <p class="qt-settings-section-heading">A note on overrides</p><p>Per-chat and per-character overrides are available on their respective settings panels. Resolution precedence is <strong>chat &rarr; character &rarr; global</strong> &mdash; an explicit value on a chat wins over an explicit value on a character, which in turn wins over these global defaults. </p>
            </div>
          </div>
        </qt-settings-card>
      </ng-template>
    </qt-with-chat-settings>
  `,
})
export class CoreWhisperCard {
  private readonly row = injectChatSettings();
  protected readonly writer = injectChatSettingsMutation();
  protected readonly id = fieldId();
  protected readonly intervals = INTERVALS;
  protected readonly silences = SILENCES;
  protected readonly budgets = BUDGETS;
  protected readonly current = computed<CoreWhisperSettings>(() => ({
    ...DEFAULT_CORE_WHISPER_SETTINGS,
    ...this.row.data()?.coreWhisper,
  }));

  protected patch(change: Partial<CoreWhisperSettings>): void {
    if (!this.row.data()) return;
    void this.writer.save(
      { coreWhisper: change },
      { failure: 'Failed to update Core whisper settings', defaults: { coreWhisper: DEFAULT_CORE_WHISPER_SETTINGS } },
    );
  }
}
