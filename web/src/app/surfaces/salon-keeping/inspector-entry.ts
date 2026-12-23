import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';

import type { LLMLog } from '@/lib/schemas/types';
import {
  LOG_TYPE_BADGE_CLASSES,
  LOG_TYPE_LABELS,
  formatLogDuration,
  formatLogTime,
  formatLogTokens,
} from '@/lib/ui/salon/llm-inspector';

import { Icon } from '../../ui/icon';
import { LOG_TABS, LogDetails, type LogTab } from './log-details';

/**
 * One model call in the Inspector: a line that opens to its request, response
 * and usage. The port of `LLMInspectorEntry`
 * (`components/chat/LLMInspectorEntry.tsx`).
 */
@Component({
  selector: 'qt-llm-inspector-entry',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, LogDetails],
  host: { class: 'block' },
  template: `
    @let call = log();
    <div class="qt-inspector-entry" [class.qt-inspector-entry-highlight]="highlighted()" [attr.data-log-id]="call.id">
      <button
        type="button"
        class="w-full text-left px-3 py-2.5 flex items-center gap-2 cursor-pointer"
        [attr.aria-expanded]="expanded()"
        (click)="expanded.set(!expanded())"
      >
        <span class="text-xs font-mono qt-text-secondary flex-shrink-0">{{ time() }}</span>
        <span class="text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded flex-shrink-0" [class]="badgeClass()">{{ typeLabel() }}</span>
        @if (call.storytellerRoundId; as round) {
          <span
            class="text-[10px] font-mono px-1.5 py-0.5 rounded qt-bg-muted qt-text-secondary flex-shrink-0"
            title="Storyteller round {{ round }}"
          >round {{ round.slice(0, 6) }}</span>
        }
        <span class="text-xs qt-text-secondary truncate min-w-0 flex-shrink">{{ call.provider }}/{{ call.modelName }}</span>
        <span class="flex-1"></span>
        @if (call.usage) {
          <span class="text-xs font-mono qt-text-secondary flex-shrink-0">{{ tokens() }}</span>
        }
        @if (duration(); as took) {
          <span class="text-xs qt-text-secondary flex-shrink-0">{{ took }}</span>
        }
        @if (call.messageId) {
          <span class="text-xs qt-text-muted flex-shrink-0" title="Linked to a message"><qt-icon name="chat" class="w-3.5 h-3.5" /></span>
        }
        @if (call.response.error; as failure) {
          <span class="qt-text-destructive flex-shrink-0" [attr.title]="failure"><qt-icon name="alert-circle" class="w-3.5 h-3.5" /></span>
        }
        <qt-icon name="chevron-down" class="w-4 h-4 qt-text-secondary transition-transform duration-150 flex-shrink-0" [class.rotate-180]="expanded()" />
      </button>

      @if (expanded()) {
        <div class="border-t qt-border">
          <div class="flex border-b qt-border">
            @for (face of tabs; track face.id) {
              <button
                type="button"
                class="px-3 py-2 qt-text-label-xs transition-colors border-b-2"
                [class]="tab() === face.id ? 'qt-border-primary qt-text' : 'border-transparent qt-text-secondary hover:qt-text'"
                (click)="tab.set(face.id)"
              >{{ face.label }}</button>
            }
          </div>
          <div class="px-3 py-3 max-h-80 overflow-y-auto text-xs"><qt-log-details [log]="call" [tab]="tab()" /></div>
        </div>
      }
    </div>
  `,
})
export class LlmInspectorEntry {
  readonly log = input.required<LLMLog>();
  readonly highlighted = input(false);

  protected readonly tabs = LOG_TABS;
  protected readonly expanded = signal(false);
  protected readonly tab = signal<LogTab>('request');

  // A log of a type this build does not know still shows, under its own name.
  protected readonly badgeClass = computed(() => LOG_TYPE_BADGE_CLASSES[this.log().type] ?? 'qt-bg-muted qt-text-secondary');
  protected readonly typeLabel = computed(() => LOG_TYPE_LABELS[this.log().type] ?? this.log().type);
  protected readonly time = computed(() => formatLogTime(this.log().createdAt));
  protected readonly tokens = computed(() => formatLogTokens(this.log()));
  protected readonly duration = computed(() => formatLogDuration(this.log().durationMs));
}
