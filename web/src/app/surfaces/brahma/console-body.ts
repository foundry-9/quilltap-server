import { ChangeDetectionStrategy, Component, ElementRef, Injector, afterNextRender, computed, effect, inject, input, untracked, viewChild } from '@angular/core';

import { apiErrorMessage } from '@/lib/query/fetcher';

import { ErrorAlert } from '../../ui/error-alert';
import { HelpChatComposer } from '../../ui/help-chat-composer';
import { ConsoleContextBar } from './context-bar';
import { ConsoleEngines } from './console-engines';
import type { ConsoleSeat } from './console-seat';
import { ConsoleMessageList } from './message-list';
import { PastConsoleConversations } from './past-conversations';

/**
 * The Brahma Console below its title bar: past conversations or the one that is
 * open, and one composer beneath either, so words not yet sent stay where they
 * are when the page above changes. For the tab and the floating dialog alike.
 */
@Component({
  selector: 'qt-console-body',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConsoleContextBar, ConsoleMessageList, ErrorAlert, HelpChatComposer, PastConsoleConversations],
  host: { class: 'contents' },
  template: `
    @let at = seat();
    <div #frame class="flex-1 min-h-0">
      <div class="flex flex-col h-full">
        @if (at.writing() && engines.isEligible()) {
          <qt-console-context-bar [chips]="at.chips()" [disabled]="at.contextLocked()" (removed)="at.removeContext($event)" (added)="at.addContext($event)" />
          @if (at.contextError()) {
            <div class="qt-help-error" role="alert">{{ at.contextError() }}</div>
          }
        }
        @if (at.chatId(); as chatId) {
          @if (at.runError(); as error) {
            <div class="qt-help-error" role="alert">{{ error }}</div>
          }
          @if (unreadable(); as message) {
            <qt-error-alert rootClass="m-4" retryable [message]="message" (retried)="readAgain()" />
          }
          <qt-console-message-list
            [chatId]="chatId"
            [messages]="known() ? at.transcript() : asked()"
            [stream]="at.stream()"
            [found]="at.found()"
            [writing]="at.writing()"
            [title]="at.detail.data()?.title ?? null"
            [ready]="known()"
            [active]="active()"
          />
        } @else {
          <qt-past-console-conversations [seat]="at" [active]="active()" />
          @if (at.openError()) {
            <div class="qt-help-error" role="alert">{{ at.openError() }}</div>
          }
        }
        <qt-help-chat-composer
          [send]="at.send"
          [disabled]="disabled()"
          [placeholder]="placeholder()"
          [attachments]="at.attachments"
          [running]="at.running()"
          [stopping]="at.stopping()"
          (stopped)="at.stop()"
        />
      </div>
    </div>
  `,
})
export class ConsoleBody {
  readonly seat = input.required<ConsoleSeat>();
  /** The Console is on screen. */
  readonly active = input(true);

  private readonly injector = inject(Injector);
  protected readonly engines = inject(ConsoleEngines);
  private readonly frame = viewChild.required<ElementRef<HTMLElement>>('frame');
  private readonly composer = viewChild.required(HelpChatComposer);

  /** The transcript and what kind of conversation it is have both been read: a piece is not drawn as a plain answer first. */
  protected readonly known = computed(() => this.seat().messages.data() !== undefined && this.seat().detail.data() !== undefined);
  /** Before then, only what has just been asked. */
  protected readonly asked = computed(() => this.seat().transcript().filter((message) => message.id.startsWith('optimistic-')));
  protected readonly unreadable = computed(() => {
    const { messages, detail } = this.seat();
    if (this.known() || !this.seat().chatId()) return null;
    const failed = messages.isError() ? messages.error() : detail.isError() ? detail.error() : null;
    return failed ? apiErrorMessage(failed, 'The conversation could not be read.') : null;
  });
  protected readonly disabled = computed(() => {
    const seat = this.seat();
    return seat.chatId() ? seat.busy() || !this.known() : !this.engines.isEligible();
  });
  protected readonly placeholder = computed(() => {
    const seat = this.seat();
    if (!seat.chatId()) return seat.pendingWriting() ? 'Describe the piece you need…' : 'What shall we put to the engine?';
    return seat.writing() ? 'Ask for a revision, or a new piece…' : 'Speak to the engine…';
  });

  constructor() {
    // A reply has ended, or the launcher was asked for: the next words go in the composer.
    let before: { busy: boolean; chatId: string | null } | null = null;
    effect(() => {
      const now = { busy: this.seat().busy(), chatId: this.seat().chatId() };
      const ended = before?.busy && !now.busy;
      const left = before?.chatId && !now.chatId;
      before = now;
      if (ended || left) untracked(() => afterNextRender(() => this.takeCaret(), { injector: this.injector }));
    });
  }

  protected readAgain(): void {
    const { messages, detail } = this.seat();
    void messages.refetch();
    void detail.refetch();
  }

  /** Not from somebody typing elsewhere: the page around the Console stays in use. */
  private takeCaret(): void {
    if (!this.active()) return;
    const holder = document.activeElement;
    const surface = this.frame().nativeElement.closest('[role="dialog"], [role="tabpanel"]') ?? this.frame().nativeElement;
    if (!holder || holder.matches('body') || surface.contains(holder)) this.composer().focus();
  }
}
