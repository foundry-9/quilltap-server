import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import type { DialogueDetection, RenderingPattern } from '@/lib/schemas/template.types';

import { MarkdownView } from '../editor/markdown/markdown-view';
import { Icon } from './icon';

/**
 * A collapsible, dimmed, italic block showing a thinking model's reasoning:
 * the port of `ThinkingBlock` (`components/chat/ThinkingBlock.tsx`). It draws
 * nothing for empty reasoning. DISPLAY ONLY: never fed back to any model.
 *
 * The body is drawn by `qt-markdown-view`, which is without what the Salon's
 * message renderer adds to a message (the copy button on a code block, name
 * chips).
 *
 * @example
 * <qt-thinking-block [content]="reasoning()" [streaming]="true" />
 */
@Component({
  selector: 'qt-thinking-block',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, MarkdownView],
  host: { class: 'contents' },
  template: `
    @if (shown()) {
      <div class="qt-chat-thinking" [class.qt-chat-thinking-start]="align() === 'start'">
        <details class="qt-chat-thinking-details group" [open]="streaming() || !collapsedByDefault()">
          <summary class="qt-chat-thinking-summary">
            <qt-icon name="chevron-right" class="qt-chat-thinking-chevron transition-transform group-open:rotate-90" />
            <span class="qt-chat-thinking-label">{{ streaming() ? 'Thinking…' : 'Thinking' }}</span>
          </summary>
          <div class="qt-chat-thinking-body">
            <qt-markdown-view
              class="qt-chat-message-content qt-prose prose prose-sm qt-prose-auto message-content"
              [content]="content()"
              [renderingPatterns]="renderingPatterns()"
              [dialogueDetection]="dialogueDetection()"
            />
          </div>
        </details>
      </div>
    }
  `,
})
export class ThinkingBlock {
  /** The reasoning text. */
  readonly content = input.required<string>();
  /** Start collapsed (`thinkingDisplay.defaultCollapsed`). Ignored while streaming. */
  readonly collapsedByDefault = input(true);
  /** The reasoning is still arriving: the block stays open and says so. */
  readonly streaming = input(false);
  readonly renderingPatterns = input<RenderingPattern[]>();
  readonly dialogueDetection = input<DialogueDetection | null>();
  /** `end` sets the block to the right, as in the Salon's prose; `start` flush left. */
  readonly align = input<'end' | 'start'>('end');

  protected readonly shown = computed(() => this.content().trim().length > 0);
}
