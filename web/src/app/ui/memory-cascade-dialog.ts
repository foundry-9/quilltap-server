import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';

import type { MemoryCascadeAction } from '@/lib/schemas/settings.types';

import { DestructiveActions } from './destructive-actions';
import { Modal, ModalTitle } from './modal';

export type { MemoryCascadeAction };

/** What the person chose in the memory cascade dialog. */
export interface MemoryCascadeChoice {
  /** What to do with the message's memories. */
  action: MemoryCascadeAction;
  /** Use the same answer for later deletions without asking (changeable in Settings). */
  rememberChoice: boolean;
}

/**
 * Memory cascade confirmation dialog: the port of `MemoryCascadeDialog`
 * (`components/ui/MemoryCascadeDialog.tsx`).
 *
 * Shown when deleting a message that has associated memories. The person
 * chooses what becomes of the memories (delete, keep, or regenerate) and may
 * have the choice remembered for future deletions.
 *
 * @example
 * <qt-memory-cascade-dialog
 *   [open]="asking()" [memoryCount]="3" [isSwipeGroup]="false"
 *   (closed)="asking.set(false)" (confirmed)="deleteMessage($event.action, $event.rememberChoice)" />
 */
@Component({
  selector: 'qt-memory-cascade-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModalTitle, DestructiveActions],
  host: { class: 'contents' },
  template: `
    @if (open()) {
      <!-- The radios and the tick box hold a choice, not typed work, so
           closing the dialog loses nothing worth a discard question. -->
      <qt-modal
        role="alertdialog"
        maxWidth="md"
        dialogClass="p-6"
        bodyClass="overflow-y-auto"
        [open]="open()"
        [headerless]="true"
        [dirty]="false"
        (closed)="closed.emit()"
      >
        <qt-modal-title titleClass="qt-heading-sm mb-4">Delete Message</qt-modal-title>

        <p class="qt-text-small mb-4">{{ messageText() }}</p>

        <p class="qt-text-small mb-4">What would you like to do with the memories?</p>

        <div class="space-y-2 mb-4">
          <label class="flex items-start gap-3 cursor-pointer p-2 rounded-lg hover:qt-bg-surface-hover transition-colors">
            <input
              type="radio"
              name="cascadeAction"
              value="DELETE_MEMORIES"
              class="mt-0.5"
              [checked]="selectedAction() === 'DELETE_MEMORIES'"
              (change)="selectedAction.set('DELETE_MEMORIES')"
            />
            <div>
              <span class="qt-text-small font-medium">Delete memories too</span>
              <p class="qt-text-xs qt-text-secondary mt-0.5">Permanently remove associated memories</p>
            </div>
          </label>

          <label class="flex items-start gap-3 cursor-pointer p-2 rounded-lg hover:qt-bg-surface-hover transition-colors">
            <input
              type="radio"
              name="cascadeAction"
              value="KEEP_MEMORIES"
              class="mt-0.5"
              [checked]="selectedAction() === 'KEEP_MEMORIES'"
              (change)="selectedAction.set('KEEP_MEMORIES')"
            />
            <div>
              <span class="qt-text-small font-medium">Keep memories</span>
              <p class="qt-text-xs qt-text-secondary mt-0.5">Memories will be orphaned (no link to source message)</p>
            </div>
          </label>

          <label class="flex items-start gap-3 cursor-pointer p-2 rounded-lg hover:qt-bg-surface-hover transition-colors">
            <input
              type="radio"
              name="cascadeAction"
              value="REGENERATE_MEMORIES"
              class="mt-0.5"
              [checked]="selectedAction() === 'REGENERATE_MEMORIES'"
              (change)="selectedAction.set('REGENERATE_MEMORIES')"
            />
            <div>
              <span class="qt-text-small font-medium">Delete and regenerate</span>
              <p class="qt-text-xs qt-text-secondary mt-0.5">
                Delete old memories and extract new ones from conversation context
              </p>
            </div>
          </label>
        </div>

        <label class="flex items-center gap-2 cursor-pointer mb-6 p-2 rounded-lg hover:qt-bg-surface-hover transition-colors">
          <input type="checkbox" #remember [checked]="rememberChoice()" (change)="rememberChoice.set(remember.checked)" />
          <span class="qt-text-xs qt-text-secondary">Remember this choice (can be changed in Settings)</span>
        </label>

        <qt-destructive-actions confirmLabel="Delete message" (confirmed)="confirm()" (cancelled)="closed.emit()" />
      </qt-modal>
    }
  `,
})
export class MemoryCascadeDialog {
  /** Whether the dialog is open. */
  readonly open = input.required<boolean>();
  /** Number of memories associated with the message. */
  readonly memoryCount = input.required<number>();
  /** Whether the message is part of a swipe group. */
  readonly isSwipeGroup = input.required<boolean>();
  /** Number of swipes in the group (if applicable). */
  readonly swipeCount = input(1);

  /** The dialog was cancelled. */
  readonly closed = output<void>();
  /** The person confirmed, with their chosen action. */
  readonly confirmed = output<MemoryCascadeChoice>();

  // Both outlive a close, as React's state does while the dialog stays
  // mounted: reopened, it shows the last choice.
  protected readonly rememberChoice = signal(false);
  protected readonly selectedAction = signal<MemoryCascadeAction>('DELETE_MEMORIES');

  protected readonly messageText = computed(() => {
    const memoryCount = this.memoryCount();
    const swipeCount = this.swipeCount();
    return this.isSwipeGroup()
      ? `This message has ${swipeCount} ${swipeCount === 1 ? 'swipe' : 'swipes'} with a total of ${memoryCount} associated ${memoryCount === 1 ? 'memory' : 'memories'}.`
      : `This message has ${memoryCount} associated ${memoryCount === 1 ? 'memory' : 'memories'}.`;
  });

  protected confirm(): void {
    this.confirmed.emit({ action: this.selectedAction(), rememberChoice: this.rememberChoice() });
  }
}
