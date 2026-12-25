import { ChangeDetectionStrategy, Component, ElementRef, TemplateRef, computed, input, viewChild } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';

import type { CalliopeMessage, ProposalView } from '@/lib/ui/theme-editor/calliope-client';
import { TOOL_LINES, attachmentViews, toolLine, toolRowOf } from '@/lib/ui/theme-editor/calliope-transcript';

import type { ConsoleStream } from '../../../data/console-stream';
import { MarkdownView } from '../../../editor/markdown/markdown-view';
import { keepNewestInView } from '../../../ui/keep-newest-in-view';
import { ThinkingBlock } from '../../../ui/thinking-block';
import { CalliopeAvatar } from './calliope-avatar';
import { ConsoleMessageAttachments } from './console-message-attachments';

/** One stored message as the transcript draws it. */
type Row =
  | { kind: 'proposal'; id: string; proposal: ProposalView }
  | { kind: 'tool'; id: string; line: string }
  | {
      kind: 'message';
      id: string;
      isUser: boolean;
      content: string;
      reasoning: string;
      attachments: ReturnType<typeof attachmentViews>;
    };

/** The row for a stored message, or null when the transcript does not show it. */
function rowOf(message: CalliopeMessage, proposals: ReadonlyMap<string, ProposalView>): Row | null {
  const { id } = message;
  if (message.type !== 'message') return null;
  const tool = toolRowOf(message);
  if (tool) {
    const proposal = proposals.get(id);
    if (proposal) return { kind: 'proposal', id, proposal };
    const line = toolLine(tool);
    return line ? { kind: 'tool', id, line } : null;
  }
  if (message.role !== 'USER' && message.role !== 'ASSISTANT') return null;
  const isUser = message.role === 'USER';
  const content = message.content ?? '';
  const attachments = attachmentViews(message);
  if (!content.trim() && attachments.length === 0 && !message.reasoningContent) return null;
  return { kind: 'message', id, isUser, content: content.trim() ? content : '', reasoning: isUser ? '' : (message.reasoningContent ?? ''), attachments };
}

const MESSAGE_CLASSES = 'qt-chat-message-content qt-prose prose prose-sm qt-prose-auto message-content';

/**
 * Calliope's side of the conversation and the author's: the author's messages,
 * her answers (reasoning above, prose below, in the shared help-chat bubbles),
 * a quiet line for each tool she used, and a proposal card where she proposed.
 * A proposal the engine refused is a quiet line too: the author is never shown
 * it as a proposal. The proposal's card is the caller's template.
 */
@Component({
  selector: 'qt-calliope-messages',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CalliopeAvatar, ConsoleMessageAttachments, MarkdownView, NgTemplateOutlet, ThinkingBlock],
  host: { class: 'contents' },
  template: `
    @let live = stream();
    <div #list class="flex-1 min-h-0 overflow-y-auto p-3 space-y-3" role="log" aria-label="Conversation with Calliope" [attr.aria-busy]="answering()">
      @if (messages().length === 0 && !answering()) {
        <p class="qt-text-small qt-text-secondary">Tell her the look you are after — a mood, a palette, a period, a picture — and she will set down proposals for you to try, keep or discard.</p>
      }
      @for (row of rows(); track row.id) {
        @switch (row.kind) {
          @case ('proposal') {
            <div><ng-container [ngTemplateOutlet]="proposalCard()" [ngTemplateOutletContext]="{ $implicit: row.proposal }" /></div>
          }
          @case ('tool') {
            <p class="qt-text-xs qt-text-muted pl-10">{{ row.line }}</p>
          }
          @case ('message') {
            <div class="flex items-start gap-1" [class.flex-row-reverse]="row.isUser" [class.flex-row]="!row.isUser">
              @if (!row.isUser) {
                <qt-calliope-avatar class="w-8 h-8" />
              }
              <div class="flex flex-col gap-1 min-w-0" style="max-width: 88%" [class.items-end]="row.isUser" [class.items-start]="!row.isUser">
                @if (row.reasoning) {
                  <qt-thinking-block align="start" [content]="row.reasoning" [collapsedByDefault]="true" />
                }
                @if (row.content) {
                  <div [class]="row.isUser ? 'qt-help-msg-user' : 'qt-help-msg-assistant'" style="max-width: 100%">
                    <span class="sr-only">{{ row.isUser ? 'You: ' : 'Calliope: ' }}</span>
                    <qt-markdown-view [class]="MESSAGE_CLASSES" [content]="row.content" />
                  </div>
                }
                @if (row.attachments.length > 0) {
                  <qt-console-message-attachments [attachments]="row.attachments" />
                }
              </div>
            </div>
          }
        }
      }

      @if (answering()) {
        <div class="flex items-start gap-1 flex-row">
          <qt-calliope-avatar class="w-8 h-8" />
          <div class="flex flex-col gap-1 min-w-0 items-start" style="max-width: 88%">
            @if (live.reasoning().trim()) {
              <qt-thinking-block align="start" [content]="live.reasoning()" [streaming]="!live.content()" />
            }
            @for (line of liveTools(); track $index) {
              <p class="qt-text-xs qt-text-muted">{{ line }}</p>
            }
            @if (live.content()) {
              <div class="qt-help-msg-assistant" style="max-width: 100%"><qt-markdown-view [class]="MESSAGE_CLASSES" [content]="live.content()" /></div>
            } @else {
              <div class="qt-help-msg-assistant qt-text-secondary">{{ live.isExecutingTools() ? 'Consulting the swatches…' : 'Considering…' }}</div>
            }
          </div>
        </div>
      }
      <div #end></div>
    </div>
  `,
})
export class CalliopeMessages {
  readonly messages = input.required<readonly CalliopeMessage[]>();
  readonly proposals = input.required<readonly ProposalView[]>();
  readonly stream = input.required<ConsoleStream>();
  /** A reply is being written, by the stream here or by one the panel holds no stream of. */
  readonly answering = input.required<boolean>();
  /** Draws a proposal, given as the template's `$implicit`. */
  readonly proposalCard = input.required<TemplateRef<{ $implicit: ProposalView }>>();

  private readonly list = viewChild.required<ElementRef<HTMLElement>>('list');
  private readonly end = viewChild.required<ElementRef<HTMLElement>>('end');
  protected readonly MESSAGE_CLASSES = MESSAGE_CLASSES;

  protected readonly rows = computed(() => {
    const byId = new Map(this.proposals().map((proposal) => [proposal.id, proposal]));
    return this.messages().flatMap((message) => rowOf(message, byId) ?? []);
  });
  /** A line for each tool at work now that the transcript has a name for. */
  protected readonly liveTools = computed(() => this.stream().toolCalls().flatMap((call) => TOOL_LINES[call.name] ?? []));

  constructor() {
    keepNewestInView({
      list: this.list,
      end: this.end,
      scroll: { block: 'end' },
      watch: () => {
        const live = this.stream();
        this.messages();
        live.content();
        live.toolCalls();
        live.isStreaming();
      },
    });
  }
}
