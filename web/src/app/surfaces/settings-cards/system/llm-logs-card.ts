import { ChangeDetectionStrategy, Component, computed, signal } from '@angular/core';

import { type LLMLogListResponse } from '@/lib/api/contract/responses/llm-logs';
import { getErrorMessage } from '@/lib/error-utils';
import { formatDateTime } from '@/lib/format-time';
import { logTypeLabel } from '@/lib/llm/log-type-label';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { ActivateOnKey } from '../../../ui/activate-on-key';
import { Icon } from '../../../ui/icon';
import { Spinner } from '../../../ui/spinner';
import { SettingsCardPart } from '../shared/settings-card-part';
import { injectQuery } from '@tanstack/angular-query';

/**
 * The LLM Logs card: the twenty newest calls, each opening in the log viewer,
 * which is lane L7's (`LLMLogViewerModal`). The port of `LLMLogsCard`
 * (`components/tools/llm-logs-card.tsx`).
 */
@Component({
  selector: 'qt-llm-logs-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ActivateOnKey, Icon, SettingsCardPart, Spinner],
  host: { class: 'block' },
  template: `
    <div class="qt-card p-6">
      <div class="flex items-start gap-4 mb-6">
        <div class="flex-1">
          <h2 class="qt-heading-2 qt-text mb-1">LLM Logs</h2>
          <p class="qt-text-small">Recent LLM API requests and responses</p>
        </div>
        <div class="flex-shrink-0 qt-text-brand"><qt-icon name="cpu" class="w-8 h-8" /></div>
      </div>

      @if (failure(); as message) {
        <div class="qt-bg-destructive/10 border qt-border-destructive qt-text-destructive px-4 py-3 rounded mb-4">
          {{ message }}
        </div>
      }

      <div class="mb-4">
        <button
          type="button"
          class="qt-button qt-button-secondary flex items-center gap-2"
          [disabled]="query.isLoading()"
          (click)="query.refetch()"
        >
          <qt-icon name="refresh" class="w-4 h-4" [class.animate-spin]="query.isLoading()" />
          Refresh
        </button>
      </div>

      @if (query.isLoading()) {
        <div class="text-center py-6 qt-text-secondary">
          <qt-spinner svgClass="h-6 w-6 mx-auto mb-2" />
          Loading logs...
        </div>
      } @else if (logs().length === 0) {
        <div class="qt-card p-6 text-center">
          <qt-icon name="cpu" class="w-12 h-12 mx-auto mb-3 qt-text-secondary/50" />
          <p class="qt-text-small">
            No LLM logs yet. Send a message or use other LLM features to generate logs.
          </p>
        </div>
      } @else {
        <div class="space-y-2 max-h-[300px] overflow-y-auto">
          @for (log of logs(); track log.id) {
            <div
              role="button"
              tabindex="0"
              qtActivateOnKey
              class="qt-card p-3 flex items-center justify-between hover:qt-bg-muted/50 transition-colors cursor-pointer"
              (click)="viewed.set(log)"
            >
              <div class="flex-1 min-w-0">
                <div class="flex items-center gap-2">
                  <span class="px-2 py-0.5 text-xs rounded qt-bg-primary/10 qt-text-brand">{{ typeOf(log.type) }}</span>
                  <span class="qt-text-primary truncate text-sm">{{ log.provider }}/{{ log.modelName }}</span>
                </div>
                <div class="flex gap-4 mt-1 qt-text-small">
                  <span>{{ dateOf(log.createdAt) }}</span>
                  @if (log.usage; as usage) {
                    <span>{{ usage.totalTokens.toLocaleString() }} tokens</span>
                  }
                  @if (log.durationMs; as took) {
                    <span>{{ (took / 1000).toFixed(1) }}s</span>
                  }
                </div>
              </div>
              <div class="ml-4"><qt-icon name="chevron-right" class="w-5 h-5 qt-text-secondary" /></div>
            </div>
          }
        </div>
      }

      @if (viewed(); as log) {
        <qt-settings-card-part
          part="logViewer"
          what="The log viewer"
          dialog
          [inputs]="{ logs: [log] }"
          (said)="viewed.set(null)"
        />
      }
    </div>
  `,
})
export class LlmLogsCard {
  protected readonly query = injectQuery(() => ({
    queryKey: queryKeys.llmLogs.recent(20),
    queryFn: ({ signal: abort }: { signal: AbortSignal }) =>
      apiFetch<LLMLogListResponse>('/api/v1/llm-logs?limit=20', { signal: abort }),
  }));
  protected readonly logs = computed(() => this.query.data()?.logs ?? []);
  protected readonly failure = computed(() => {
    const error = this.query.error();
    return error ? getErrorMessage(error, 'Failed to fetch logs') : null;
  });
  /** The log the viewer has open. */
  protected readonly viewed = signal<LLMLogListResponse['logs'][number] | null>(null);
  protected readonly typeOf = logTypeLabel;

  protected dateOf(iso: string): string {
    return formatDateTime(iso, { includeYear: false });
  }
}
