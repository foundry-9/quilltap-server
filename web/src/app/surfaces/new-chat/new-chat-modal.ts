import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';

import { Modal, ModalTitle } from '../../ui/modal';
import { NewChatDialogBody } from './new-chat-dialog-body';
import { NewChatRequest } from './new-chat-request';
import { NewChatStore } from './new-chat-store';

/**
 * The New Chat dialog. Mounted only by `NewChatDialogs`, whose `open` is the
 * one way it appears; closing it leaves the operator wherever they opened it
 * from.
 *
 * The card draws its own header. The form does not close on a stray backdrop
 * press, and Escape asks before it throws typed notes away (#619).
 */
@Component({
  selector: 'qt-new-chat-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModalTitle, NewChatDialogBody],
  providers: [NewChatStore],
  host: { class: 'contents' },
  template: `
    <qt-modal
      [headerless]="true"
      maxWidth="md"
      [busy]="store.creating()"
      [dirty]="store.hasTypedWork()"
      [closeOnClickOutside]="false"
      overlayClass="new-chat-modal"
      [dialogClass]="dialogClass()"
      bodyClass="flex flex-col flex-1 min-h-0"
      (closed)="request.close()"
    >
      <div class="mb-4 flex items-start justify-between gap-4 flex-shrink-0">
        <qt-modal-title titleClass="qt-dialog-title">{{ title() }}</qt-modal-title>
        <button
          type="button"
          class="qt-action flex-shrink-0"
          [disabled]="store.creating()"
          (click)="togglePicker()"
        >
          {{ pickerExpanded() ? '− Hide character picker' : '+ Add another character' }}
        </button>
      </div>

      @if (store.loading()) {
        <div class="qt-loading-state">
          <p class="qt-text-secondary">Loading...</p>
        </div>
      } @else {
        <div class="overflow-y-auto flex-1 pr-2 -mr-2">
          <qt-new-chat-dialog-body [pickerExpanded]="pickerExpanded()" (pickerAsked)="pickerExpanded.set(true)" />
        </div>
      }

      <div class="mt-6 flex flex-wrap items-center justify-end gap-3 flex-shrink-0">
        @if (!store.loading() && store.blocker()) {
          <p id="new-chat-blocker" role="status" class="qt-text-small qt-text-muted mr-auto" data-testid="new-chat-blocker">{{ store.blocker() }}</p>
        }
        <button type="button" class="qt-button qt-button-secondary" (click)="request.close()">Cancel</button>
        <!-- A disabled button hears no click; the press on it is heard here. -->
        <span class="inline-flex" (pointerdown)="store.noteRefusal()">
          <button
            type="button"
            class="qt-button-success"
            [disabled]="store.creating() || !!store.blocker()"
            [attr.aria-describedby]="store.blocker() ? 'new-chat-blocker' : null"
            (click)="start()"
          >
            {{ startLabel() }}
          </button>
        </span>
      </div>
    </qt-modal>
  `,
})
export class NewChatModal {
  protected readonly request = inject(NewChatRequest);
  protected readonly store = inject(NewChatStore);

  private readonly isContinuation = computed(() => this.store.continuationFromChatId() !== null);
  private readonly isAutonomous = computed(() => this.store.state().autonomous.enabled);

  /**
   * Open from the start in a continuation (so the carried-over cast is seen),
   * for an autonomous room (which needs two characters), and with no character
   * to start from. Otherwise folded, while the default seat rule finds someone
   * for the operator to play.
   */
  protected readonly pickerExpanded = signal(
    untracked(() => {
      const { continuationFromChatId, initialCharacterId, initialAutonomous } = this.request.options();
      return Boolean(continuationFromChatId) || !initialCharacterId || Boolean(initialAutonomous);
    }),
  );

  protected readonly dialogClass = computed(
    () =>
      `${this.pickerExpanded() ? 'md:max-w-5xl' : 'md:max-w-3xl'} rounded-2xl border qt-border-default qt-bg-card p-6 qt-shadow-lg`,
  );

  protected readonly title = computed(() => {
    const count = this.store.selectedCharacters().length;
    const characterName = this.request.characterName();
    if (this.isAutonomous()) return 'New Autonomous Room';
    if (this.isContinuation()) return 'Continue Conversation Elsewhere';
    if (count > 1) return `Start Chat (${count} characters)`;
    return characterName ? `Start Chat with ${characterName}` : 'Start Chat';
  });

  protected readonly startLabel = computed(() => {
    if (this.store.creating()) return this.isContinuation() ? 'Continuing...' : 'Creating...';
    if (this.isAutonomous()) return 'Create Autonomous Room';
    return this.isContinuation() ? 'Continue' : 'Start Chat';
  });

  constructor() {
    // A folded picker opens (and stays open) once the seed is known to have
    // left the operator nobody to play: the choice is theirs to make in it.
    effect(() => {
      if (this.pickerExpanded() || !this.store.castSeeded() || this.isAutonomous()) return;
      if (this.store.playedSeats().length === 0) this.pickerExpanded.set(true);
    });
  }

  protected togglePicker(): void {
    this.pickerExpanded.update((open) => !open);
  }

  protected async start(): Promise<void> {
    // The chat exists once this returns; the Salon runs its opening, so the
    // dialog closes at once.
    if (await this.store.create()) this.request.close();
  }
}
