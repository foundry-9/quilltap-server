import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';

import type { LLMLog } from '@/lib/schemas/types';
import { UI_TRUNCATE_LENGTH } from '@/lib/ui/salon/llm-inspector';
import { truncateText } from '@/lib/utils/truncate-text';

/** The faces of a logged call. */
export type LogTab = 'request' | 'response' | 'usage';
export const LOG_TABS: ReadonlyArray<{ id: LogTab; label: string }> = [
  { id: 'request', label: 'Request' },
  { id: 'response', label: 'Response' },
  { id: 'usage', label: 'Usage' },
];

/** A long text of a logged call, cut at 500 characters until asked for in full. */
@Component({
  selector: 'qt-log-text',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    @if (preformatted()) {
      <pre class="font-mono whitespace-pre-wrap overflow-auto max-h-60 p-2 qt-bg-surface-alt rounded">{{ shown() }}</pre>
    } @else {
      <p class="qt-text whitespace-pre-wrap break-words">{{ shown() }}</p>
    }
    @if (long()) {
      <button type="button" class="text-xs qt-text-brand hover:underline mt-1" (click)="expanded.set(!expanded())">
        {{ expanded() ? 'Show less' : 'Show all ' + (length() ?? text().length).toLocaleString() + ' chars' }}
      </button>
    }
  `,
})
export class LogText {
  readonly text = input.required<string>();
  /** The length to state, when the log keeps it apart from the text. */
  readonly length = input<number>();
  readonly preformatted = input(false);

  protected readonly expanded = signal(false);
  protected readonly long = computed(() => this.text().length > UI_TRUNCATE_LENGTH);
  protected readonly shown = computed(() =>
    this.expanded() || !this.long() ? this.text() : truncateText(this.text(), UI_TRUNCATE_LENGTH, { ellipsis: '...' }),
  );
}

/**
 * One face of a logged model call: what was asked, what came back, or what it
 * used. The ports of `RequestTab`, `ResponseTab` and `UsageTab`
 * (`components/chat/LLMInspectorEntry.tsx`), for the Inspector and the log
 * viewer both.
 */
@Component({
  selector: 'qt-log-details',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LogText],
  host: { class: 'block space-y-3' },
  template: `
    @let call = log();
    @switch (tab()) {
      @case ('request') {
        <div class="qt-bg-surface-alt p-2 rounded space-y-1">
          <div class="flex justify-between"><span class="qt-text-secondary">Provider:</span><span class="qt-text font-mono">{{ call.provider }}</span></div>
          <div class="flex justify-between"><span class="qt-text-secondary">Model:</span><span class="qt-text font-mono">{{ call.modelName }}</span></div>
          <div class="flex justify-between"><span class="qt-text-secondary">Type:</span><span class="qt-text font-mono">{{ call.type }}</span></div>
        </div>
        <div class="qt-bg-surface-alt p-2 rounded space-y-1">
          <div class="flex justify-between"><span class="qt-text-secondary">Messages:</span><span class="qt-text font-mono">{{ call.request.messageCount }}</span></div>
          <div class="flex justify-between"><span class="qt-text-secondary">Temperature:</span><span class="qt-text font-mono">{{ call.request.temperature ?? 'default' }}</span></div>
          <div class="flex justify-between"><span class="qt-text-secondary">Max Tokens:</span><span class="qt-text font-mono">{{ call.request.maxTokens ?? 'default' }}</span></div>
          <div class="flex justify-between"><span class="qt-text-secondary">Tools:</span><span class="qt-text font-mono">{{ call.request.toolCount }}</span></div>
        </div>
        <div class="space-y-1.5">
          <h4 class="font-medium qt-text">Messages</h4>
          @for (message of call.request.messages; track $index) {
            <div class="qt-bg-surface-alt p-2 rounded">
              <div class="flex justify-between mb-1">
                <span class="qt-text-secondary font-mono">{{ message.role }}</span>
                <span class="qt-text-secondary">{{ message.contentLength }} chars{{ message.hasAttachments ? ' (attachments)' : '' }}</span>
              </div>
              <qt-log-text [text]="message.content || message.contentPreview || ''" [length]="message.contentLength" />
            </div>
          }
        </div>
      }
      @case ('response') {
        @if (call.response.error; as failure) {
          <div class="p-2 qt-bg-destructive/10 border qt-border-destructive/20 rounded">
            <h4 class="font-medium qt-text-destructive mb-1">Error</h4>
            <p class="qt-text">{{ failure }}</p>
          </div>
        } @else {
          <div class="p-2 qt-bg-success/10 border qt-border-success/20 rounded">
            <p class="qt-text font-medium">Request completed successfully</p>
          </div>
        }
        <div>
          <h4 class="font-medium qt-text mb-1">Response ({{ call.response.contentLength }} chars)</h4>
          <qt-log-text [text]="answer()" [preformatted]="true" />
        </div>
      }
      @case ('usage') {
        @if (call.usage; as usage) {
          <div class="qt-bg-surface-alt p-3 rounded grid grid-cols-3 gap-3">
            <div class="text-center"><p class="qt-heading-4 qt-text">{{ usage.promptTokens.toLocaleString() }}</p><p class="qt-text-secondary mt-0.5">Prompt</p></div>
            <div class="text-center"><p class="qt-heading-4 qt-text">{{ usage.completionTokens.toLocaleString() }}</p><p class="qt-text-secondary mt-0.5">Completion</p></div>
            <div class="text-center"><p class="qt-heading-4 qt-text">{{ usage.totalTokens.toLocaleString() }}</p><p class="qt-text-secondary mt-0.5">Total</p></div>
          </div>
        }
        @if (call.cacheUsage; as cache) {
          <div class="qt-bg-surface-alt p-2 rounded space-y-1">
            @if (cache.cacheCreationInputTokens !== undefined) {
              <div class="flex justify-between"><span class="qt-text-secondary">Cache Creation:</span><span class="qt-text font-mono">{{ cache.cacheCreationInputTokens.toLocaleString() }} tokens</span></div>
            }
            @if (cache.cacheReadInputTokens !== undefined) {
              <div class="flex justify-between"><span class="qt-text-secondary">Cache Read:</span><span class="qt-text font-mono">{{ cache.cacheReadInputTokens.toLocaleString() }} tokens</span></div>
            }
          </div>
        }
        @if (seconds(); as took) {
          <div class="qt-bg-surface-alt p-2 rounded">
            <div class="flex justify-between"><span class="qt-text-secondary">Duration:</span><span class="qt-text font-mono">{{ took }}s</span></div>
          </div>
        }
        @if (!call.usage && !call.cacheUsage && !seconds()) {
          <p class="qt-text-secondary p-2 qt-bg-surface-alt rounded text-center">No usage data available for this log</p>
        }
      }
    }
  `,
})
export class LogDetails {
  readonly log = input.required<LLMLog>();
  readonly tab = input.required<LogTab>();

  /** An old entry holds its answer under another name, or only the start of it. */
  protected readonly answer = computed(() => {
    const { content, fullContent, contentPreview } = this.log().response;
    return content || fullContent || contentPreview || '';
  });
  protected readonly seconds = computed(() => {
    const ms = this.log().durationMs;
    return ms === null || ms === undefined ? null : (ms / 1000).toFixed(2);
  });
}
