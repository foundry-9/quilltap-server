import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterNextRender, afterRenderEffect, computed, inject, input, viewChild } from '@angular/core';

import { writingOutputFilename } from '@/lib/brahma-console/writing-output';
import { segmentLiveRun } from '@/lib/ui/brahma-console/sql-tool-call';

import type { ConsoleStream } from '../../data/console-stream';
import { ConsoleBubble } from '../../ui/console-bubble';
import { copyToClipboard } from '../../ui/copy-to-clipboard';
import { Icon } from '../../ui/icon';
import { ThinkingBlock } from '../../ui/thinking-block';
import { MessageBody } from '../salon/message-body';
import { ConsoleMessageAttachments } from '../theme-editor/calliope/console-message-attachments';
import type { ConsoleMessage } from './console-data';
import { ConsoleSqlCard } from './sql-card';
import { liveSqlCall, transcriptRows } from './transcript';
import { WritingOutputCard } from './writing-output-card';

/** Copies a message as the Markdown it was written in. */
@Component({
  selector: 'qt-copy-markdown-button',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'contents' },
  template: `
    <button
      type="button"
      class="qt-chat-message-action-icon opacity-50 hover:opacity-100"
      [attr.title]="clipboard.copied() ? 'Copied!' : 'Copy as Markdown'"
      [attr.aria-label]="clipboard.copied() ? 'Copied' : 'Copy message as Markdown'"
      (click)="clipboard.copy(content())"
    >
      <qt-icon [name]="clipboard.copied() ? 'check' : 'copy'" />
    </button>
  `,
})
export class CopyMarkdownButton {
  readonly content = input.required<string>();
  protected readonly clipboard = copyToClipboard();
}

/** What the reply on its way has shown so far, in the order it happened. */
type LivePart = { kind: 'thinking'; text: string; arriving: boolean } | { kind: 'sql'; call: ReturnType<typeof liveSqlCall> };

/**
 * A Console conversation: what was asked, the thinking, a card for each query,
 * the answers, and the reply as it arrives. In a Writing Assistant
 * conversation each finished piece is a card of its own. The port of
 * `BrahmaConsoleMessageList`
 * (`components/brahma-console/BrahmaConsoleMessageList.tsx`).
 */
@Component({
  selector: 'qt-console-message-list',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConsoleBubble, ConsoleMessageAttachments, ConsoleSqlCard, CopyMarkdownButton, Icon, MessageBody, ThinkingBlock, WritingOutputCard],
  host: { class: 'contents' },
  template: `
    <div #list class="flex flex-col gap-3 p-4 overflow-y-auto flex-1">
      @if (ready() && rows().length === 0 && !streaming()) {
        <div class="text-center qt-text-secondary text-sm py-8">
          {{
            writing()
              ? 'Describe the piece you need. What comes back is the piece itself, ready to copy or file.'
              : 'A direct line to the engine of your choosing. Pose a question to begin.'
          }}
        </div>
      }

      @for (row of rows(); track row.id) {
        @switch (row.kind) {
          @case ('bubble') {
            <qt-console-bubble [side]="row.isUser ? 'user' : 'assistant'">
              @if (!row.isUser) {
                <div ngProjectAs="[qtConsoleAvatar]" class="qt-help-avatar"><qt-icon name="brahma-console" class="w-4 h-4" /></div>
              }
              <div class="flex flex-col gap-0.5 min-w-0" style="max-width: 80%" [class.items-end]="row.isUser" [class.items-start]="!row.isUser">
                @if (row.reasoning) {
                  <qt-thinking-block align="start" [content]="row.reasoning" />
                }
                @if (row.content.trim()) {
                  <div [class]="row.isUser ? 'qt-help-msg-user' : 'qt-help-msg-assistant'" style="max-width: 100%"><qt-message-body [content]="row.content" /></div>
                }
                @if (row.attachments.length > 0) {
                  <qt-console-message-attachments [attachments]="row.attachments" />
                }
                @if (row.content.trim()) {
                  <qt-copy-markdown-button [content]="row.content" />
                }
              </div>
            </qt-console-bubble>
          }
          @case ('thinking') {
            <div class="flex flex-row pl-1">
              <div class="min-w-0 w-full" style="max-width: 92%"><qt-thinking-block align="start" [content]="row.content" /></div>
            </div>
          }
          @case ('sql') {
            <div class="flex flex-row pl-1">
              <div class="min-w-0 w-full" style="max-width: 92%"><qt-console-sql-card [call]="row.call" /></div>
            </div>
          }
          @case ('output') {
            <div class="flex flex-row pl-1">
              <div class="min-w-0 w-full">
                <qt-writing-output-card [chatId]="chatId()" [messageId]="row.id" [content]="row.content" [filename]="row.filename" [reasoning]="row.reasoning" />
              </div>
            </div>
          }
          @case ('notes') {
            <div class="flex flex-row pl-1">
              <div class="min-w-0 w-full qt-console-notes" style="max-width: 92%">
                @if (row.reasoning) {
                  <qt-thinking-block align="start" [content]="row.reasoning" />
                }
                <span class="sr-only">Working notes: </span>
                <qt-message-body [content]="row.content" />
              </div>
            </div>
          }
          @case ('notice') {
            <div class="flex flex-row pl-1">
              <div class="min-w-0 w-full qt-console-notice" role="note" style="max-width: 92%">
                @if (row.reasoning) {
                  <qt-thinking-block align="start" [content]="row.reasoning" />
                }
                <qt-message-body [content]="row.content" />
              </div>
            </div>
          }
        }
      }

      @if (streaming()) {
        <qt-console-bubble side="assistant">
          <div ngProjectAs="[qtConsoleAvatar]" class="qt-help-avatar"><qt-icon name="brahma-console" class="w-4 h-4" /></div>
          <div class="flex flex-col gap-2 min-w-0 items-start" style="max-width: 80%">
            @for (part of live(); track $index) {
              @if (part.kind === 'sql') {
                <qt-console-sql-card [call]="part.call" />
              } @else {
                <qt-thinking-block align="start" [content]="part.text" [streaming]="part.arriving" />
              }
            }
            @if (arriving(); as content) {
              @if (writing()) {
                <qt-writing-output-card class="w-full" [content]="content" [filename]="nextFilename()" [draft]="true" />
              } @else {
                <div class="qt-help-msg-assistant" style="max-width: 100%"><qt-message-body [content]="content" [streaming]="true" /></div>
              }
            }
            @if (status()) {
              <div class="qt-help-msg-assistant italic">{{ status() }}</div>
            }
          </div>
        </qt-console-bubble>
      }

      <div #end></div>
    </div>
  `,
})
export class ConsoleMessageList {
  readonly chatId = input.required<string>();
  readonly messages = input.required<readonly ConsoleMessage[]>();
  /** The conversation's own stream, once something has been asked here. */
  readonly stream = input.required<ConsoleStream | null>();
  readonly writing = input(false);
  readonly title = input<string | null>(null);
  /** The transcript has been read, so an empty one is empty. */
  readonly ready = input(true);
  /** The Console is on screen. */
  readonly active = input(true);

  private readonly list = viewChild.required<ElementRef<HTMLElement>>('list');
  private readonly end = viewChild.required<ElementRef<HTMLElement>>('end');

  protected readonly rows = computed(() => transcriptRows(this.messages(), { writing: this.writing(), title: this.title() }));
  protected readonly streaming = computed(() => this.stream()?.isStreaming() ?? false);
  protected readonly arriving = computed(() => this.stream()?.content() ?? '');
  protected readonly nextFilename = computed(() => writingOutputFilename(this.title(), this.rows().filter((row) => row.kind === 'output').length + 1));

  protected readonly live = computed<LivePart[]>(() => {
    const stream = this.stream();
    if (!stream) return [];
    const calls = stream.toolCalls();
    return segmentLiveRun(stream.reasoning(), stream.toolBatchMarks(), calls.length).flatMap((segment): LivePart[] => {
      // Only the last stretch is still arriving; thinking that has led to something settles.
      if (segment.kind === 'thinking') return [{ kind: 'thinking', text: segment.text, arriving: segment.isLast && !stream.content() }];
      return calls.slice(segment.start, segment.end).flatMap((call) => (call.name === 'run_sql' ? [{ kind: 'sql', call: liveSqlCall(call) }] : []));
    });
  });
  /** What is going on, where nothing else on screen says so: a query's card tells its own. */
  protected readonly status = computed(() => {
    const stream = this.stream();
    if (!stream || this.live().some((part) => part.kind === 'sql')) return '';
    if (stream.isExecutingTools()) return 'Consulting the stacks…';
    return !stream.content() && !stream.reasoning().trim() ? 'Thinking…' : '';
  });

  constructor() {
    // The newest words are kept in view until the reader takes the page in hand.
    let following = false;
    const showNewest = (): void => this.end().nativeElement.scrollIntoView({ behavior: 'smooth' });
    afterRenderEffect(() => {
      this.messages().length;
      this.arriving();
      this.stream()?.reasoning();
      this.stream()?.toolCalls();
      if (!this.active()) return;
      following = true;
      showNewest();
    });
    // A message's words are drawn after its row is, and push the end down.
    const drawn = new MutationObserver(() => {
      if (following) showNewest();
    });
    afterNextRender(() => {
      const list = this.list().nativeElement;
      drawn.observe(list, { childList: true, subtree: true });
      for (const hand of ['wheel', 'touchmove', 'pointerdown', 'keydown']) list.addEventListener(hand, () => (following = false), { passive: true });
    });
    inject(DestroyRef).onDestroy(() => drawn.disconnect());
  }
}
