import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import type { LLMLogListResponse } from '@/lib/api/contract/responses/llm-logs';
import { formatDateTime } from '@/lib/format-time';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import type { LLMLog } from '@/lib/schemas/types';

import { ActivateOnKey } from '../../ui/activate-on-key';
import { Icon } from '../../ui/icon';
import { Spinner } from '../../ui/spinner';
import { LlmLogViewerModal } from '../salon-keeping/log-viewer-modal';

const LOGS_SHOWN = 10;
const NO_LOGS: LLMLog[] = [];

/**
 * The model calls made about this character, behind a toggle of its own; read
 * once it is opened. The port of `LLMLogsSection`
 * (`components/characters/LLMLogsSection.tsx`).
 *
 * A log opens in `qt-llm-log-viewer-modal` (L7).
 */
@Component({
  selector: 'qt-character-llm-logs-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ActivateOnKey, Icon, LlmLogViewerModal, Spinner],
  host: { class: 'block' },
  template: `
    <div class="mt-8 border qt-border-default rounded-lg overflow-hidden">
      <button
        type="button"
        class="w-full px-4 py-3 flex items-center justify-between qt-bg-muted/30 hover:qt-bg-muted/50 transition-colors"
        (click)="expanded.set(!expanded())"
      >
        <div class="flex items-center gap-2">
          <qt-icon name="cpu" class="w-5 h-5" />
          <span class="font-medium">LLM Logs</span>
          @if (logs().length > 0) {
            <span class="text-xs px-2 py-0.5 rounded-full qt-bg-primary/10 qt-text-brand">{{ logs().length }}</span>
          }
        </div>
        <qt-icon name="chevron-down" class="w-5 h-5 transition-transform" [class]="expanded() ? 'rotate-180' : ''" />
      </button>

      @if (expanded()) {
        <div class="p-4">
          @if (query.isLoading()) {
            <div class="text-center py-4 qt-text-secondary">
              <qt-spinner svgClass="h-5 w-5 mx-auto mb-2" />
              Loading...
            </div>
          } @else if (logs().length === 0) {
            <p class="text-center py-4 qt-text-secondary text-sm">
              No LLM logs for this character yet. Use the AI wizard to generate character content.
            </p>
          } @else {
            <div class="space-y-2">
              @for (log of logs(); track log.id) {
                <div
                  role="button"
                  tabindex="0"
                  qtActivateOnKey
                  class="p-3 border qt-border-default rounded hover:qt-bg-muted/30 cursor-pointer transition-colors"
                  (click)="viewed.set([log])"
                >
                  <div class="flex items-center justify-between">
                    <div class="flex items-center gap-2">
                      <span class="px-2 py-0.5 text-xs rounded qt-bg-primary/10 qt-text-brand">{{ log.type === 'CHARACTER_WIZARD' ? 'Wizard' : log.type }}</span>
                      <span class="text-sm">{{ log.provider }}/{{ log.modelName }}</span>
                    </div>
                    <span class="text-xs qt-text-secondary">{{ when(log) }}</span>
                  </div>
                  @if (log.usage; as usage) {
                    <div class="mt-1 text-xs qt-text-secondary">{{ usage.totalTokens.toLocaleString() }} tokens{{ log.durationMs ? ' • ' + (log.durationMs / 1000).toFixed(1) + 's' : '' }}</div>
                  }
                </div>
              }
            </div>
          }
        </div>
      }
      <qt-llm-log-viewer-modal [logs]="viewed()" (closed)="viewed.set([])" />
    </div>
  `,
})
export class CharacterLlmLogsSection {
  readonly characterId = input.required<string>();

  protected readonly expanded = signal(false);
  /** The log open in the viewer; none, and it is shut. */
  protected readonly viewed = signal<LLMLog[]>([]);
  protected readonly query = injectQuery(() => {
    const id = this.characterId();
    return {
      queryKey: queryKeys.llmLogs.byCharacter(id, LOGS_SHOWN),
      queryFn: ({ signal: abort }: { signal: AbortSignal }) =>
        apiFetch<LLMLogListResponse>(`/api/v1/llm-logs?characterId=${id}&limit=${LOGS_SHOWN}`, { signal: abort }),
      enabled: this.expanded(),
    };
  });
  protected readonly logs = computed(() => this.query.data()?.logs ?? NO_LOGS);

  protected when(log: LLMLog): string {
    return formatDateTime(log.createdAt, { includeYear: false });
  }
}
