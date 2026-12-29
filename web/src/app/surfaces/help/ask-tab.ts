import { ChangeDetectionStrategy, Component, ElementRef, afterRenderEffect, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import { getErrorMessage } from '@/lib/error-utils';
import { queryKeys } from '@/lib/query/keys';

import { DeleteConfirmPopover } from '../../ui/delete-confirm-popover';
import { ErrorAlert } from '../../ui/error-alert';
import { HelpChatComposer, type ComposerSend } from '../../ui/help-chat-composer';
import { Icon } from '../../ui/icon';
import { injectLoadFailure } from '../../ui/load-failure';
import { HelpState } from './help-state';
import { HelpConversation } from './help-conversation';
import { deleteHelpChat, injectPastHelpChats, type PastHelpChat } from './help-data';
import { HelpMessageList } from './message-list';

/**
 * Help's Ask tab: the launcher (who answers, past conversations, the question)
 * and a conversation.
 */
@Component({
  selector: 'qt-help-ask-tab',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DeleteConfirmPopover, ErrorAlert, HelpChatComposer, HelpMessageList, Icon],
  host: { class: 'contents' },
  template: `
    @if (help.currentChatId()) {
      <div class="flex flex-col h-full">
        @if (conversation.runError(); as error) {
          <div class="qt-help-error">{{ error }}</div>
        }
        @if (conversation.loadError(); as error) {
          <div class="qt-help-error" role="alert">{{ error }}</div>
        }
        <qt-help-message-list
          [messages]="conversation.messages()"
          [speakers]="conversation.speakers()"
          [stream]="conversation.stream"
          [found]="conversation.found()"
          (navigated)="navigated.emit($event)"
        />
        <qt-help-chat-composer
          [send]="send"
          [disabled]="conversation.busy()"
          [running]="conversation.answering()"
          [stopping]="conversation.stopping()"
          (stopped)="conversation.stop()"
          [seed]="conversation.seed()"
          [initialText]="help.askDraft()"
          (textChanged)="help.askDraft.set($event)"
        />
      </div>
    } @else {
      <div class="flex flex-col h-full">
        <div class="p-3 border-b qt-border-default">
          <div class="qt-help-section-label">Help Characters</div>
          <div class="flex flex-wrap gap-2">
            @for (one of help.eligibleCharacters(); track one.id) {
              <button
                type="button"
                class="qt-help-char-pill"
                [attr.data-selected]="help.selectedCharacterIds().includes(one.id)"
                [attr.title]="one.name"
                (click)="help.toggleCharacter(one.id)"
              >
                <div class="w-5 h-5 rounded-full qt-bg-muted overflow-hidden flex-shrink-0">
                  @if (one.avatarUrl) {
                    <img [src]="one.avatarUrl" alt="" class="w-full h-full object-cover" />
                  } @else {
                    <span class="flex items-center justify-center w-full h-full qt-text-xs">{{ one.name[0] }}</span>
                  }
                </div>
                {{ one.name }}
              </button>
            } @empty {
              <div class="text-xs qt-text-secondary">
                No eligible help characters. Enable help tools on a character with a tool-capable connection profile.
              </div>
            }
          </div>
        </div>

        <div class="flex-1 overflow-y-auto">
          @if (pastFailure(); as failure) {
            <qt-error-alert rootClass="m-3" retryable [message]="failure" (retried)="past.refetch()" />
          } @else if (past.data()?.chats?.length) {
            <div class="p-3">
              <div class="qt-help-section-label">Recent Help Chats</div>
              <div class="flex flex-col gap-1">
                @for (chat of past.data()?.chats; track chat.id) {
                  <div class="qt-help-past-chat">
                    <button type="button" class="flex-1 text-left truncate text-sm" (click)="conversation.goTo(chat.id)">
                      {{ chat.title || 'Untitled' }}
                    </button>
                    <span class="text-xs qt-text-secondary">{{ chat.messageCount }}</span>
                    <div class="relative">
                      <button
                        type="button"
                        class="qt-button-icon qt-button-ghost qt-text-secondary hover:qt-text-destructive"
                        [attr.aria-label]="'Delete conversation ' + (chat.title || 'Untitled')"
                        [attr.aria-expanded]="confirming() === chat.id"
                        [attr.aria-controls]="'delete-help-chat-' + chat.id"
                        (click)="confirming.set(confirming() === chat.id ? null : chat.id)"
                      >
                        <qt-icon name="trash" class="w-3.5 h-3.5" />
                      </button>
                      <qt-delete-confirm-popover
                        align="end"
                        message="Delete this conversation?"
                        confirmLabel="Delete conversation"
                        [popoverId]="'delete-help-chat-' + chat.id"
                        [open]="confirming() === chat.id"
                        [deleting]="deleting() === chat.id"
                        (cancelled)="confirming.set(null)"
                        (confirmed)="remove(chat.id)"
                      />
                    </div>
                  </div>
                }
              </div>
            </div>
          }
        </div>

        <qt-help-chat-composer
          placeholder="What would you like help with?"
          [send]="send"
          [disabled]="!help.isEligible()"
          [seed]="conversation.seed()"
          [initialText]="help.askDraft()"
          (textChanged)="help.askDraft.set($event)"
        />
        @if (conversation.createError(); as error) {
          <div class="qt-help-error" role="alert">{{ error }}</div>
        }
      </div>
    }
  `,
})
export class HelpAskTab {
  /** Whether Ask is the tab in front. */
  readonly active = input.required<boolean>();
  /** A page the reply points to was chosen. */
  readonly navigated = output<string>();

  protected readonly help = inject(HelpState);
  protected readonly conversation = inject(HelpConversation);
  private readonly queryClient = inject(QueryClient);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly composer = viewChild(HelpChatComposer);

  protected readonly past = injectPastHelpChats(() => this.active() && this.help.currentChatId() === null);
  protected readonly pastFailure = injectLoadFailure(this.past, 'The list of help chats', 'The past conversations could not be read.');
  /** The past conversation whose delete is being confirmed. */
  protected readonly confirming = signal<string | null>(null);
  protected readonly deleting = signal<string | null>(null);

  protected readonly send: ComposerSend = (question) => this.conversation.ask(question);

  constructor() {
    // The caret goes back to the composer when a reply has ended and the composer is open again.
    let seen = untracked(this.conversation.turnsEnded);
    afterRenderEffect(() => {
      const ended = this.conversation.turnsEnded();
      if (ended === seen || this.conversation.busy()) return;
      seen = ended;
      if (this.caretIsFree()) untracked(this.composer)?.focus();
    });
  }

  /** Nobody is typing anywhere: the caret is nowhere, or on something in Help that takes no text. */
  private caretIsFree(): boolean {
    const active = document.activeElement;
    if (!active || active.matches('body')) return true;
    const dialog = this.host.closest('[role="dialog"]');
    return !!dialog?.contains(active) && !active.matches('input, textarea, select, [contenteditable="true"]');
  }

  protected async remove(chatId: string): Promise<void> {
    this.deleting.set(chatId);
    try {
      await deleteHelpChat(chatId);
      this.queryClient.setQueryData<{ chats: PastHelpChat[] }>(queryKeys.helpChat.pastChats, (list) =>
        list ? { chats: list.chats.filter((chat) => chat.id !== chatId) } : list,
      );
      await this.queryClient.invalidateQueries({ queryKey: queryKeys.helpChat.pastChats });
    } catch (error) {
      console.error('[HelpChat] Failed to delete a conversation', { error: getErrorMessage(error) });
    } finally {
      this.deleting.set(null);
      this.confirming.set(null);
    }
  }
}
