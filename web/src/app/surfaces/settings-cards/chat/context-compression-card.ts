import { ChangeDetectionStrategy, Component, computed } from '@angular/core';

import { ContextCompressionSettingsSchema } from '@/lib/schemas/settings.types';
import { DEFAULT_CONTEXT_COMPRESSION_SETTINGS, type ContextCompressionSettings } from '@/lib/ui/settings/chat-settings-options';

import { CommittedRangeInput, type CommittedRange, committedRange } from '../../../ui/committed-range';
import { SettingsCard } from '../../../ui/settings-card';
import { ChatSettingsCard, WITH_CHAT_SETTINGS } from '../shared/chat-settings-card';
import { fieldId } from '../shared/field-id';

interface Bounds {
  min: number;
  max: number;
}

/** The server's bounds for a dial. */
function boundsOf(field: 'windowSize' | 'compressionTargetTokens' | 'projectContextReinjectInterval'): Bounds {
  const dial = ContextCompressionSettingsSchema.shape[field].unwrap();
  return { min: dial.minValue ?? 0, max: dial.maxValue ?? Number.MAX_SAFE_INTEGER };
}

function clamp(value: number, { min, max }: Bounds): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * The Context Compression card: how older messages are folded to save tokens. A
 * slider shows its value as it moves and saves when it is let go (#259). The port
 * of `ContextCompressionSettingsComponent`.
 */
@Component({
  selector: 'qt-context-compression-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommittedRangeInput, SettingsCard, WITH_CHAT_SETTINGS],
  host: { class: 'block' },
  template: `
    <qt-with-chat-settings>
      <ng-template qtChatSettingsLoaded let-settings>
        @let dial = compression().enabled ? '' : 'opacity-50 pointer-events-none';
        <qt-settings-card
          title="Context Compression"
          subtitle="Reduce token costs in long conversations by compressing older messages using a cheap LLM. Recent messages are kept in full context while older messages are summarized."
        >
          <div class="space-y-6">
            <div class="flex items-center justify-between">
              <div>
                <span class="qt-text-label block" [id]="id + '-enabled'">Enable Context Compression</span>
                <p class="qt-text-xs qt-text-secondary mt-1">
                  When enabled, older messages beyond the sliding window are compressed to save tokens.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                class="relative inline-flex h-6 w-11 items-center rounded-full transition-colors"
                [class]="(compression().enabled ? 'qt-bg-primary' : 'qt-toggle-off') + (saving() ? ' opacity-50 cursor-not-allowed' : '')"
                [disabled]="saving()"
                [attr.aria-checked]="compression().enabled"
                [attr.aria-labelledby]="id + '-enabled'"
                (click)="save({ enabled: !compression().enabled })"
              >
                <span
                  class="inline-block h-4 w-4 transform rounded-full qt-bg-default transition-transform"
                  [class]="compression().enabled ? 'translate-x-6' : 'translate-x-1'"
                ></span>
              </button>
            </div>

            <div [class]="dial">
              <label class="qt-text-label block mb-2" [attr.for]="id + '-window'">
                Sliding Window Size
                <span class="qt-text-xs qt-text-secondary ml-2">({{ windowSize.value() }} messages)</span>
              </label>
              <input
                type="range"
                class="qt-range w-full"
                [id]="id + '-window'"
                [min]="bounds.window.min"
                [max]="bounds.window.max"
                [disabled]="!compression().enabled"
                [qtCommittedRange]="windowSize"
              />
              <div class="flex justify-between qt-text-xs qt-text-secondary mt-1">
                <span>{{ bounds.window.min }} (more aggressive)</span>
                <span>{{ bounds.window.max }} (more context)</span>
              </div>
              <p class="qt-text-xs qt-text-secondary mt-2">
                Number of recent messages to keep in full context. Messages older than this are compressed.
              </p>
            </div>

            <div [class]="dial">
              <label class="qt-text-label block mb-2" [attr.for]="id + '-compression'">
                History Compression Target
                <span class="qt-text-xs qt-text-secondary ml-2">(~{{ target.value() }} tokens)</span>
              </label>
              <input
                type="range"
                class="qt-range w-full"
                [id]="id + '-compression'"
                [min]="bounds.target.min"
                [max]="bounds.target.max"
                step="100"
                [disabled]="!compression().enabled"
                [qtCommittedRange]="target"
              />
              <div class="flex justify-between qt-text-xs qt-text-secondary mt-1">
                <span>{{ bounds.target.min }} (minimal)</span>
                <span>{{ bounds.target.max }} (detailed)</span>
              </div>
              <p class="qt-text-xs qt-text-secondary mt-2">
                Target token count for compressed conversation history.
              </p>
            </div>

            <div [class]="dial">
              <label class="qt-text-label block mb-2" [attr.for]="id + '-project-context'">
                Project Context Re-injection
                <span class="qt-text-xs qt-text-secondary ml-2">(every {{ interval.value() === 0 ? 'never' : interval.value() + ' messages' }})</span>
              </label>
              <input
                type="range"
                class="qt-range w-full"
                [id]="id + '-project-context'"
                [min]="windowSize.value()"
                [max]="bounds.interval.max"
                [disabled]="!compression().enabled"
                [qtCommittedRange]="intervalShown"
              />
              <div class="flex justify-between qt-text-xs qt-text-secondary mt-1">
                <span>{{ windowSize.value() }} (minimum)</span>
                <span>{{ bounds.interval.max }} (less frequent)</span>
              </div>
              <p class="qt-text-xs qt-text-secondary mt-2">
                How often to re-inject project instructions into the system prompt. Set to the window size to ensure project context is always present in recent messages.
              </p>
            </div>

            <div class="qt-bg-muted rounded-lg p-4 qt-text-small">
              <p class="font-medium mb-2">How it works:</p>
              <ul class="list-disc list-inside space-y-1 qt-text-secondary">
                <li>The AI keeps full access to your most recent {{ windowSize.value() }} messages</li>
                <li>Older messages are summarized together by a fast, inexpensive LLM</li>
                <li>Tool definitions are never compressed</li>
                <li>The AI can use request_full_context to reload the full conversation if needed</li>
              </ul>
            </div>
          </div>
        </qt-settings-card>
      </ng-template>
    </qt-with-chat-settings>
  `,
})
export class ContextCompressionCard extends ChatSettingsCard {
  protected readonly id = fieldId();
  protected readonly bounds = {
    window: boundsOf('windowSize'),
    target: boundsOf('compressionTargetTokens'),
    interval: boundsOf('projectContextReinjectInterval'),
  };
  protected readonly compression = computed(
    () => this.row()?.contextCompressionSettings || DEFAULT_CONTEXT_COMPRESSION_SETTINGS,
  );
  private readonly savedInterval = computed(
    () =>
      this.compression().projectContextReinjectInterval ??
      DEFAULT_CONTEXT_COMPRESSION_SETTINGS.projectContextReinjectInterval,
  );

  protected readonly windowSize = committedRange({
    persisted: () => this.compression().windowSize,
    normalize: (value) => clamp(value, this.bounds.window),
    commit: (windowSize) => {
      const interval = this.savedInterval();
      // The project context interval may not fall below the window.
      const raised = interval !== 0 && interval < windowSize ? { projectContextReinjectInterval: windowSize } : {};
      return this.save({ windowSize, ...raised });
    },
  });
  protected readonly target = committedRange({
    persisted: () => this.compression().compressionTargetTokens,
    normalize: (value) => clamp(value, this.bounds.target),
    commit: (compressionTargetTokens) => this.save({ compressionTargetTokens }),
  });
  /** Never below the window (sending it more often gains nothing); 0 sends it only at the start. */
  protected readonly interval = committedRange({
    persisted: () => this.savedInterval(),
    normalize: (value) =>
      value === 0 ? 0 : clamp(value, { min: this.windowSize.value(), max: this.bounds.interval.max }),
    commit: (projectContextReinjectInterval) => this.save({ projectContextReinjectInterval }),
  });
  /** The same dial for the slider itself, which rests at its low end when the interval is 0. */
  protected readonly intervalShown: CommittedRange = {
    ...this.interval,
    value: computed(() => this.interval.value() || this.windowSize.value(), { equal: () => false }),
  };

  protected save(updates: Partial<ContextCompressionSettings>): Promise<unknown> {
    return this.edits.merge('contextCompressionSettings', updates);
  }
}
