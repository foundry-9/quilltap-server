import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';

import { postWhisper } from '../../data/salon-staff';
import { Autofocus } from '../../ui/autofocus';
import { Modal, ModalFooter } from '../../ui/modal';
import { ToastService } from '../../ui/toast.service';
import { SalonDialogRef } from '../salon/salon-dialogs';
import { SalonSession } from '../salon/salon-session';

/**
 * A word to one seat that only the two of them hear, opened by name:
 * `SalonDialogs.open('whisper', { participantId })`.
 */
@Component({
  selector: 'qt-whisper-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Autofocus, Modal, ModalFooter],
  host: { class: 'contents' },
  template: `
    <qt-modal
      [title]="'Whisper to ' + name()"
      maxWidth="md"
      dialogClass="mx-4"
      bodyClass="qt-dialog-body-default"
      [dirty]="words() !== ''"
      (closed)="dialog.close()"
    >
      <p class="text-sm qt-text-muted mb-3">This message will only be visible to you and {{ name() }}.</p>
      <textarea
        #field
        qtAutofocus
        class="qt-input w-full min-h-[100px] resize-y"
        [attr.aria-label]="'Whisper to ' + name()"
        [placeholder]="'Write a private message to ' + name() + '...'"
        [value]="words()"
        [disabled]="sending()"
        (input)="words.set(field.value)"
        (keydown.enter)="enter($event)"
      ></textarea>
      <ng-container qtModalFooter>
        <button type="button" class="qt-button qt-button-secondary" [disabled]="sending()" (click)="dialog.close()">Cancel</button>
        <button type="button" class="qt-button qt-button-primary" [disabled]="!words().trim() || sending()" (click)="send()">
          {{ sending() ? 'Sending...' : 'Whisper' }}
        </button>
      </ng-container>
    </qt-modal>
  `,
})
export class WhisperDialog {
  protected readonly dialog = inject<SalonDialogRef<{ participantId: string }>>(SalonDialogRef);
  private readonly session = inject(SalonSession);
  private readonly toasts = inject(ToastService);

  protected readonly name = computed(() => this.session.participantNames()[this.dialog.payload.participantId] ?? 'Unknown');
  protected readonly words = signal('');
  protected readonly sending = signal(false);

  protected enter(event: Event): void {
    const { shiftKey, isComposing } = event as KeyboardEvent;
    if (shiftKey || isComposing) return;
    event.preventDefault();
    void this.send();
  }

  protected async send(): Promise<void> {
    const content = this.words().trim();
    if (!content || this.sending()) return;
    this.sending.set(true);
    let reply: Awaited<ReturnType<typeof postWhisper>>;
    try {
      reply = await postWhisper(this.session.chatId(), {
        content,
        targetParticipantIds: [this.dialog.payload.participantId],
        speakingAsParticipantId: this.session.activeTypingParticipantId() ?? undefined,
      });
    } catch (error) {
      console.error('Failed to send whisper:', error);
      // The words stay, to be tried again.
      this.toasts.error(`The whisper to ${this.name()} did not go through.`);
      this.sending.set(false);
      return;
    }
    // The person is not kept waiting for the answer; the chat is read when it has come.
    const name = this.name();
    this.dialog.close();
    const failed = await reply.replied;
    if (failed) this.toasts.error(`The whisper reached ${name}, but no answer came back. ${failed.reason}`);
    void this.session.data.fetchChat();
  }
}
