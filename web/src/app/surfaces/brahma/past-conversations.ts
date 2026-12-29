import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import { apiErrorMessage } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { DestructiveActions } from '../../ui/destructive-actions';
import { ErrorAlert } from '../../ui/error-alert';
import { Icon } from '../../ui/icon';
import { injectLoadFailure } from '../../ui/load-failure';
import { LoadingState } from '../../ui/loading-state';
import { Modal, ModalFooter } from '../../ui/modal';
import { ToastService } from '../../ui/toast.service';
import { deleteConsoleChat, injectPastConsoleChats, type PastConsoleChat } from './console-data';
import { ConsoleEngines } from './console-engines';
import type { ConsoleSeat } from './console-seat';

/**
 * The Console's launcher, above its composer: the conversations there have
 * been, to open or delete. One with attachments asks before it goes.
 */
@Component({
  selector: 'qt-past-console-conversations',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DestructiveActions, ErrorAlert, Icon, LoadingState, Modal, ModalFooter],
  host: { class: 'contents' },
  template: `
    <div class="flex-1 overflow-y-auto">
      @if (engines.error(); as error) {
        <qt-error-alert rootClass="m-4" retryable [message]="message(error, 'The connection profiles could not be read.')" (retried)="engines.readAgain()" />
      } @else if (engines.known() && !engines.isEligible()) {
        <div class="p-4 text-sm qt-text-secondary">
          The Console wants for an engine that may use tools. Establish a connection profile with tool use allowed, then return to confer.
        </div>
      } @else if (chats.data(); as listed) {
        @if (listed.chats.length > 0) {
          <div class="p-3">
            <div class="qt-help-section-label">Recent Console Conversations</div>
            <div class="flex flex-col gap-1">
              @for (chat of listed.chats; track chat.id) {
                <div class="qt-help-past-chat group">
                  @if (chat.consoleMode === 'writing') {
                    <span class="qt-text-secondary" role="img" aria-label="Writing Assistant conversation" title="Writing Assistant">
                      <qt-icon name="pencil" class="w-3.5 h-3.5" />
                    </span>
                  }
                  <button type="button" class="flex-1 text-left truncate text-sm" (click)="seat().open(chat.id)">{{ chat.title || 'Untitled' }}</button>
                  @if (chat.attachmentCount > 0) {
                    <span class="text-xs qt-text-secondary" [attr.title]="chat.attachmentCount + ' attachment' + (chat.attachmentCount === 1 ? '' : 's')">
                      <qt-icon name="paperclip" class="w-3 h-3 inline" /> {{ chat.attachmentCount }}
                    </span>
                  }
                  <span class="text-xs qt-text-secondary">{{ chat.messageCount }}</span>
                  <button
                    type="button"
                    title="Delete"
                    class="opacity-0 group-hover:opacity-100 focus:opacity-100 p-0.5 rounded qt-text-secondary transition-all"
                    [disabled]="deleting().has(chat.id)"
                    [attr.aria-label]="'Delete ' + (chat.title || 'this conversation')"
                    (click)="askToDelete(chat)"
                  >
                    <qt-icon name="close" class="w-3.5 h-3.5" />
                  </button>
                </div>
              }
            </div>
          </div>
        } @else {
          <div class="p-4 text-sm qt-text-secondary">No prior conversations. Pose a question below to open a fresh line to the engine.</div>
        }
      } @else if (chatsFailure(); as failure) {
        <qt-error-alert rootClass="m-4" retryable [message]="failure" (retried)="chats.refetch()" />
      } @else {
        <qt-loading-state message="" />
      }
    </div>

    <qt-modal
      role="alertdialog"
      title="Delete this conversation?"
      maxWidth="md"
      overlayClass="qt-console-modal-layer"
      [open]="pending() !== null"
      [busy]="busy()"
      [dirty]="false"
      (closed)="pending.set(null)"
    >
      <p class="text-sm">
        “{{ pending()?.title || 'Untitled' }}” carries {{ pending()?.attachmentCount ?? 0 }} attached file{{ pending()?.attachmentCount === 1 ? '' : 's' }}, kept in the
        Brahma folder of Quilltap General. They leave with the conversation. A file you have since moved elsewhere stays where you put it.
      </p>
      <ng-container qtModalFooter>
        <qt-destructive-actions confirmLabel="Delete conversation" busyLabel="Deleting…" [busy]="busy()" (confirmed)="confirmed()" (cancelled)="pending.set(null)" />
      </ng-container>
    </qt-modal>
  `,
})
export class PastConsoleConversations {
  readonly seat = input.required<ConsoleSeat>();
  /** The Console is on screen, so the list is wanted. */
  readonly active = input(true);

  private readonly queryClient = inject(QueryClient);
  private readonly toasts = inject(ToastService);
  protected readonly engines = inject(ConsoleEngines);
  protected readonly chats = injectPastConsoleChats(() => this.active());
  protected readonly chatsFailure = injectLoadFailure(this.chats, 'The list of Console conversations', 'The past conversations could not be read.');
  protected readonly message = apiErrorMessage;
  protected readonly pending = signal<PastConsoleChat | null>(null);
  protected readonly deleting = signal<ReadonlySet<string>>(new Set());
  protected readonly busy = computed(() => this.deleting().has(this.pending()?.id ?? ''));

  protected askToDelete(chat: PastConsoleChat): void {
    if (chat.attachmentCount > 0) this.pending.set(chat);
    else void this.remove(chat);
  }

  protected async confirmed(): Promise<void> {
    const chat = this.pending();
    if (chat && (await this.remove(chat))) this.pending.set(null);
  }

  private async remove({ id }: PastConsoleChat): Promise<boolean> {
    this.deleting.update((ids) => new Set(ids).add(id));
    try {
      await deleteConsoleChat(id);
      this.queryClient.removeQueries({ queryKey: queryKeys.brahmaConsole.messages(id) });
      this.queryClient.removeQueries({ queryKey: queryKeys.brahmaConsole.chat(id) });
      await this.queryClient.invalidateQueries({ queryKey: queryKeys.brahmaConsole.pastChats });
      return true;
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, 'The conversation could not be deleted.'));
      return false;
    } finally {
      this.deleting.update((ids) => new Set([...ids].filter((one) => one !== id)));
    }
  }
}
