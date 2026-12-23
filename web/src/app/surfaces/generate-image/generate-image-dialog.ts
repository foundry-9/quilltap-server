import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';

import type { KeptPictureGroup } from '@/lib/ui/image-generation/requests';

import { Icon } from '../../ui/icon';
import { Modal, ModalFooter } from '../../ui/modal';
import { injectGenerationSession } from './generation-session';
import { ImageGenerator, type GeneratorChat, type GeneratorParticipant } from './image-generator';

/**
 * The Salon's Generate Image dialog: the shared generator in a modal, with the
 * chat (#593). The port of `StandaloneGenerateImageDialog`
 * (`components/chat/StandaloneGenerateImageDialog.tsx`).
 *
 * It stays open while the user generates as often as they like; every attempt
 * stays in its log, and the pictures ticked are kept with one button: the
 * caller files them for the chat (`keepGeneratedImages`), enters them in the
 * transcript and attaches them to the next message. Pictures not ticked are
 * left where the Generate Image tab's go, unfiled. Closing keeps nothing for
 * the chat, so while a prompt is typed or a picture ticked the dialog is
 * `dirty`: Escape and the header close ask first (#682).
 *
 * Mount it with `@if`: each opening is a fresh session.
 *
 * @example
 * @if (generating()) {
 *   <qt-generate-image-dialog [chatId]="chatId()" [participants]="seats()" (closed)="generating.set(false)" (imagesKept)="keep($event)" />
 * }
 */
@Component({
  selector: 'qt-generate-image-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, ImageGenerator, Modal, ModalFooter],
  host: { class: 'contents' },
  template: `
    <!-- The footer's Close still closes at once, as a dialog's Cancel does. -->
    <qt-modal
      title="Generate Image"
      maxWidth="4xl"
      [dirty]="hasWork()"
      [showCloseButton]="true"
      footerClass="qt-dialog-footer-default flex items-center justify-between"
      (closed)="closed.emit()"
    >
      <qt-image-generator [session]="session" [chat]="chat()" (promptTypedChanged)="promptTyped.set($event)" />
      <ng-container qtModalFooter>
        <span class="qt-text-small qt-text-secondary" aria-live="polite">{{
          chosenCount() === 0
            ? 'Tick the pictures worth keeping.'
            : chosenCount() + ' picture' + (chosenCount() === 1 ? '' : 's') + ' chosen'
        }}</span>
        <div class="flex gap-3">
          <button type="button" class="qt-button qt-button-secondary" (click)="closed.emit()">Close</button>
          <button type="button" class="qt-button qt-button-primary" [disabled]="chosenCount() === 0" (click)="keepChosen()">
            <qt-icon name="paperclip" class="w-4 h-4" />
            Attach Chosen
          </button>
        </div>
      </ng-container>
    </qt-modal>
  `,
})
export class GenerateImageDialog {
  readonly chatId = input.required<string>();
  readonly participants = input.required<GeneratorParticipant[]>();
  /** Seats the user is impersonating: one may be the user's seat for `{{me}}`. */
  readonly impersonatingParticipantIds = input<readonly string[] | null>();

  readonly closed = output<void>();
  /** The ticked pictures, by the attempt they came from; the dialog closes after. */
  readonly imagesKept = output<KeptPictureGroup[]>();

  protected readonly session = injectGenerationSession();
  protected readonly promptTyped = signal(false);
  protected readonly chosenCount = computed(() => this.session.selected().size);
  /**
   * The prompt and the ticked pictures are lost on close (the pictures
   * themselves are stored, but unfiled for the chat).
   */
  protected readonly hasWork = computed(() => this.promptTyped() || this.chosenCount() > 0);
  protected readonly chat = computed<GeneratorChat>(() => ({
    chatId: this.chatId(),
    participants: this.participants(),
    impersonatingParticipantIds: this.impersonatingParticipantIds(),
  }));

  protected keepChosen(): void {
    const groups = this.session.chosenGroups();
    if (groups.length === 0) return;
    this.imagesKept.emit(groups);
    this.session.clearSelection();
    this.closed.emit();
  }
}
