import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import type { AgentStreamToolCall } from '@/lib/chat/tool-call-fold';

import { Icon } from './icon';
import { QuillAnimation } from './quill-animation';
import { ThinkingBlock } from './thinking-block';

/**
 * What an agent run shows while it is under way: who is at work, one line per
 * tool call (pending, failed or done) and the reasoning as it streams. Each
 * surface supplies its own wording. The port of `AgentRunProgress`
 * (`components/agent-stream/AgentRunProgress.tsx`).
 *
 * @example
 * <qt-agent-run-progress label="Brahma is drafting…" listLabel="Brahma's searches"
 *   [toolCalls]="run.toolCalls()" [reasoning]="run.reasoning()" [describe]="describe" />
 */
@Component({
  selector: 'qt-agent-run-progress',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, QuillAnimation, ThinkingBlock],
  host: { class: 'block' },
  template: `
    <div class="space-y-4">
      <div class="flex items-center gap-3">
        <qt-quill-animation size="lg" [label]="label()" />
        <span class="text-sm qt-text-secondary">{{ label() }}</span>
      </div>
      @if (toolCalls().length > 0) {
        <ul class="space-y-1 text-sm" [attr.aria-label]="listLabel()">
          @for (call of toolCalls(); track $index) {
            <li class="flex items-start gap-2">
              @if (call.pending) {
                <qt-quill-animation size="sm" [label]="null" class="mt-0.5" />
              } @else if (call.success === false) {
                <qt-icon name="close" class="w-4 h-4 mt-0.5 qt-text-danger" title="Came to nothing" />
              } @else {
                <qt-icon name="check" class="w-4 h-4 mt-0.5 qt-text-success" title="Done" />
              }
              <span class="qt-text-secondary break-words">{{ describe()(call) }}</span>
            </li>
          }
        </ul>
      }
      <!-- Left out when empty, so its host does not leave a gap after the list. -->
      @if (reasoning().trim()) {
        <qt-thinking-block [content]="reasoning()" [streaming]="true" />
      }
    </div>
  `,
})
export class AgentRunProgress {
  /** Who is at work, e.g. "Aurora is designing…". */
  readonly label = input.required<string>();
  /** The accessible name of the list of tool calls. */
  readonly listLabel = input.required<string>();
  readonly toolCalls = input.required<AgentStreamToolCall[]>();
  readonly reasoning = input.required<string>();
  /** One line for a tool call, in the surface's voice. */
  readonly describe = input.required<(call: AgentStreamToolCall) => string>();
}
