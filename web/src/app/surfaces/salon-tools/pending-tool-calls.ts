import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import type { PendingToolCall } from '@/lib/ui/salon/stream-helpers';
import { PENDING_TOOL_NAMES } from '@/lib/ui/salon/tool-message';
import { truncateText } from '@/lib/utils/truncate-text';

import { Icon } from '../../ui/icon';
import { QuillAnimation } from '../../ui/quill-animation';

/**
 * The tool calls of a reply still arriving, folded into one line that opens
 * while any is under way: the port of `PendingToolCalls`
 * (`app/salon/[id]/components/PendingToolCalls.tsx`).
 */
@Component({
  selector: 'qt-pending-tool-calls',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, QuillAnimation],
  host: { class: 'contents' },
  template: `
    @if (calls().length > 0) {
      <div class="qt-chat-message-tools" [class.qt-chat-message-tools-before-prose]="beforeProse()">
        <details class="qt-chat-pending-tools group" [open]="waiting()">
          <summary class="px-4 py-2 rounded-lg qt-bg-muted border qt-border-default cursor-pointer list-none flex items-center gap-2">
            <qt-icon name="chevron-right" class="w-4 h-4 transition-transform group-open:rotate-90" />
            <span class="text-sm qt-text-primary">{{ names() }}</span>
            @if (waiting()) {
              <qt-quill-animation size="sm" [label]="null" class="ml-auto qt-text-secondary" />
            }
            @if (allDone()) {
              <span class="ml-auto text-xs px-2 py-0.5 qt-bg-success/20 qt-text-success rounded">Complete</span>
            }
            @if (anyFailed()) {
              <span class="ml-auto text-xs px-2 py-0.5 qt-bg-destructive/20 qt-text-destructive rounded">Error</span>
            }
          </summary>
          <div class="mt-2 px-4 py-2 rounded-lg qt-bg-muted border qt-border-default">
            @for (call of calls(); track call.id) {
              <div class="qt-text-xs">
                <span class="font-medium">{{ call.name }}</span>
                @if (given(call); as text) {
                  <span class="ml-2 qt-text-secondary/70">({{ text }})</span>
                }
                @if (call.status === 'success') {
                  <span class="ml-2 qt-text-success">✓</span>
                }
                @if (call.status === 'error') {
                  <span class="ml-2 qt-text-destructive">✗</span>
                }
              </div>
            }
          </div>
        </details>
      </div>
    }
  `,
})
export class PendingToolCalls {
  readonly calls = input.required<PendingToolCall[]>();
  /** The prose goes on under it. */
  readonly beforeProse = input(false);

  protected readonly names = computed(() => this.calls().map((call) => PENDING_TOOL_NAMES[call.name] || call.name).join(', '));
  protected readonly waiting = computed(() => this.calls().some((call) => call.status === 'pending'));
  protected readonly allDone = computed(() => this.calls().every((call) => call.status === 'success'));
  protected readonly anyFailed = computed(() => this.calls().some((call) => call.status === 'error'));

  protected given(call: PendingToolCall): string {
    return Object.entries(call.arguments ?? {})
      .map(([name, value]) => `${name}: ${typeof value === 'string' ? truncateText(value, 50, { ellipsis: '' }) : JSON.stringify(value)}`)
      .join(', ');
  }
}
