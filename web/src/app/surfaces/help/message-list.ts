import { ChangeDetectionStrategy, Component, ElementRef, computed, input, output, viewChild } from '@angular/core';

import { ConsoleBubble } from '../../ui/console-bubble';
import { Icon } from '../../ui/icon';
import { keepNewestInView } from '../../ui/keep-newest-in-view';
import { MessageBody } from '../salon/message-body';
import { isUserMessage } from './help-conversation';
import type { HelpMessage, HelpSpeaker } from './help-data';
import type { HelpStream } from './help-stream';

/** A help character's portrait, or their initial (else `fallback`) when they have none. */
@Component({
  selector: 'qt-help-speaker-avatar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'qt-help-avatar' },
  template: `
    @if (speaker()?.avatarUrl; as src) {
      <img [src]="src" [alt]="speaker()?.name" class="w-full h-full object-cover" />
    } @else {
      <span class="text-xs qt-text-secondary">{{ speaker()?.name?.[0] || fallback() }}</span>
    }
  `,
})
export class HelpSpeakerAvatar {
  readonly speaker = input<HelpSpeaker>();
  readonly fallback = input('?');
}

/**
 * The lines of a help chat: what was asked, what was answered, the reply as it
 * arrives, and the pages it points to. A plain list, for help chats are short.
 * The port of `HelpChatMessageList`
 * (`components/help-chat/HelpChatMessageList.tsx`); a line's words are drawn by
 * the Salon's `qt-message-body`, as React's are by the Salon's renderer.
 */
@Component({
  selector: 'qt-help-message-list',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConsoleBubble, HelpSpeakerAvatar, Icon, MessageBody],
  host: { class: 'contents' },
  template: `
    @let live = stream();
    <div #list class="flex flex-col gap-3 p-4 overflow-y-auto flex-1">
      @if (rows().length === 0 && !live.isStreaming()) {
        <div class="text-center qt-text-secondary text-sm py-8">Ask a question to get started</div>
      }

      @for (row of rows(); track row.id) {
        <qt-console-bubble [side]="row.isUser ? 'user' : 'assistant'">
          @if (!row.isUser) {
            <qt-help-speaker-avatar ngProjectAs="[qtConsoleAvatar]" [speaker]="row.speaker" />
          }
          <div [class]="row.isUser ? 'qt-help-msg-user' : 'qt-help-msg-assistant'">
            @if (!row.isUser && row.speaker) {
              <div class="qt-help-msg-character-name">{{ row.speaker.name }}</div>
            }
            <qt-message-body [content]="row.content" />
          </div>
        </qt-console-bubble>
      }

      @if (live.isStreaming()) {
        <qt-console-bubble side="assistant">
          <qt-help-speaker-avatar ngProjectAs="[qtConsoleAvatar]" [speaker]="speaking()" [fallback]="live.content() ? '?' : '...'" />
          @if (live.content()) {
            <div class="qt-help-msg-assistant"><qt-message-body [content]="live.content()" [streaming]="true" /></div>
          } @else {
            <div class="qt-help-msg-assistant italic">{{ live.isExecutingTools() ? 'Consulting the archives...' : 'Thinking...' }}</div>
          }
        </qt-console-bubble>
      } @else {
        @if (live.navigationLinks().length > 0) {
          <div class="flex flex-wrap gap-2 pl-10">
            @for (link of live.navigationLinks(); track link.url) {
              <button type="button" class="qt-help-nav-button" (click)="navigated.emit(link.url)">
                <qt-icon name="external-link" class="w-3.5 h-3.5 flex-shrink-0" />
                {{ link.label }}
              </button>
            }
          </div>
        }
        @if (suggestions().length > 0) {
          <div class="qt-help-suggested-links">
            <div class="qt-help-suggested-links-label">Related pages</div>
            <div class="flex flex-wrap gap-1.5">
              @for (link of suggestions(); track link.url) {
                <button type="button" class="qt-help-suggested-link" (click)="navigated.emit(link.url)">
                  <qt-icon name="chevron-right" class="w-3 h-3 flex-shrink-0" />
                  {{ link.label }}
                </button>
              }
            </div>
          </div>
        }
      }

      <div #end></div>
    </div>
  `,
})
export class HelpMessageList {
  readonly messages = input.required<readonly HelpMessage[]>();
  readonly speakers = input.required<ReadonlyMap<string, HelpSpeaker>>();
  readonly stream = input.required<HelpStream>();
  /** A page the reply points to was chosen. */
  readonly navigated = output<string>();

  private readonly list = viewChild.required<ElementRef<HTMLElement>>('list');
  private readonly end = viewChild.required<ElementRef<HTMLElement>>('end');

  /** The lines with words in them: a turn spent on tools alone has none. */
  protected readonly rows = computed(() =>
    this.messages().flatMap((message) => {
      const isUser = isUserMessage(message);
      if (!isUser && (message.role.toUpperCase() !== 'ASSISTANT' || !message.content.trim())) return [];
      return [{ id: message.id, isUser, content: message.content, speaker: this.speakers().get(message.participantId ?? '') }];
    }),
  );
  protected readonly speaking = computed(() => this.speakers().get(this.stream().participantId() ?? ''));
  /** The pages found, without those offered outright. */
  protected readonly suggestions = computed(() => {
    const offered = new Set(this.stream().navigationLinks().map((link) => link.url));
    return this.stream().suggestedLinks().filter((link) => !offered.has(link.url));
  });

  constructor() {
    keepNewestInView({
      list: this.list,
      end: this.end,
      watch: () => {
        const live = this.stream();
        this.messages();
        live.content();
        live.navigationLinks();
        live.suggestedLinks();
      },
    });
  }
}
