import { ChangeDetectionStrategy, Component, computed, input, linkedSignal, output } from '@angular/core';

import type { EditedMessageMemorySourceKind } from '@/lib/schemas/message-edit-impact.types';
import type { MemoryCascadeAction } from '@/lib/schemas/settings.types';
import { memorySubject } from '@/lib/ui/salon/message-row';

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

interface MemoryOption {
  value: MemoryCascadeAction;
  label: string;
  detail: string;
}

const DELETE_OPTIONS: readonly MemoryOption[] = [
  { value: 'DELETE_MEMORIES', label: 'Delete memories too', detail: 'Permanently remove every one of them' },
  { value: 'KEEP_MEMORIES', label: 'Keep memories', detail: 'Memories will be orphaned (no link to source message)' },
  {
    value: 'REGENERATE_MEMORIES',
    label: 'Delete and regenerate',
    detail: 'Delete old memories and extract new ones from what is left of the turn',
  },
];

/**
 * Memory cascade confirmation dialog.
 *
 * Shown when deleting a message whose turn has memories. The count is the whole
 * turn's, as in the notice of the message editor, and a warning says how many of
 * them belong to other lines. The person chooses what becomes of the memories
 * (delete, keep, or regenerate) and may have the choice remembered. Asked in
 * spite of a saved choice, it opens on that choice and marks it.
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

        @if (warning(); as words) {
          <div class="qt-alert-warning text-sm mb-4" data-testid="memory-cascade-warning">{{ words }}</div>
        }

        <p class="qt-text-small mb-4">What would you like to do with the memories?</p>

        <div class="space-y-2 mb-4">
          @for (option of options(); track option.value) {
            <label class="flex items-start gap-3 cursor-pointer p-2 rounded-lg hover:qt-bg-surface-hover transition-colors">
              <input
                type="radio"
                name="cascadeAction"
                [value]="option.value"
                class="mt-0.5"
                [checked]="selectedAction() === option.value"
                (change)="chosen.set(option.value)"
              />
              <div>
                <span class="qt-text-small font-medium">{{ option.label }}</span>
                @if (savedAction() === option.value) {
                  <span class="qt-text-xs qt-text-secondary"> (your standing instruction)</span>
                }
                <p class="qt-text-xs qt-text-secondary mt-0.5">{{ option.detail }}</p>
              </div>
            </label>
          }
          @if (!rereadable()) {
            <p class="qt-text-xs qt-text-secondary p-2">
              With this line struck out, nothing remains from which fresh memories might be drawn.
            </p>
          }
        </div>

        <label class="flex items-center gap-2 cursor-pointer mb-6 p-2 rounded-lg hover:qt-bg-surface-hover transition-colors">
          <input type="checkbox" #remember [checked]="rememberChoice()" (change)="rememberChoice.set(remember.checked)" />
          <span class="qt-text-xs qt-text-secondary">Remember this choice (can be changed in Settings)</span>
        </label>

        <qt-destructive-actions
          [confirmLabel]="busy() ? 'Deleting…' : 'Delete message'"
          [confirmDisabled]="busy()"
          (confirmed)="confirm()"
          (cancelled)="closed.emit()"
        />
      </qt-modal>
    }
  `,
})
export class MemoryCascadeDialog {
  /** Whether the dialog is open. */
  readonly open = input.required<boolean>();
  /** Number of memories that go with the message: for a conversation line, those of its whole turn. */
  readonly memoryCount = input.required<number>();
  /** How many of them belong to other lines of the turn. Above zero, the dialog warns. */
  readonly memoryCountBeyondLine = input(0);
  /** The saved choice that was not followed without asking; null when none is saved. */
  readonly savedAction = input<MemoryCascadeAction | null>(null);
  /** What formed them. */
  readonly memorySource = input<EditedMessageMemorySourceKind | null>('turn');
  /** Whether anything of the turn would be left to read; without it, "Delete and regenerate" is not offered. */
  readonly rereadable = input(true);
  /**
   * The deletion is under way: a second click must not ask for another. The
   * dialog can still be left, as the answer may be a long time coming.
   */
  readonly busy = input(false);
  /** Whether the message is part of a swipe group. */
  readonly isSwipeGroup = input.required<boolean>();
  /** Number of swipes in the group (if applicable). */
  readonly swipeCount = input(1);

  /** The dialog was cancelled. */
  readonly closed = output<void>();
  /** The person confirmed, with their chosen action. */
  readonly confirmed = output<MemoryCascadeChoice>();

  // Both outlive a close while the dialog stays mounted: reopened, it shows the
  // last choice. Asked in spite of a saved one, it opens on that one afresh.
  protected readonly rememberChoice = this.keptUnlessSaved(false, () => false);
  protected readonly chosen = this.keptUnlessSaved<MemoryCascadeAction>('DELETE_MEMORIES', (saved) => saved);
  protected readonly options = computed(() =>
    DELETE_OPTIONS.filter((option) => option.value !== 'REGENERATE_MEMORIES' || this.rereadable()),
  );
  /** The choice as it can be made here: one that is not offered falls back to the first. */
  protected readonly selectedAction = computed<MemoryCascadeAction>(() => {
    const options = this.options();
    return (options.find((option) => option.value === this.chosen()) ?? options[0]).value;
  });
  /** What the person must hear before memories of other lines go; null when none would. */
  protected readonly warning = computed<string | null>(() => {
    const all = this.memoryCount();
    const others = this.memoryCountBeyondLine();
    if (!(others > 0)) return null;
    const which = others < all ? `${others} of these ${all} ${others === 1 ? 'belongs' : 'belong'}` : all === 1 ? 'This one belongs' : `All ${all} belong`;
    return `Take heed: a turn is remembered all of a piece, and its memories all go together. ${which} to ${others === 1 ? 'another line' : 'other lines'} of the turn, not to the one you are deleting, and would be struck out too, unless you keep the memories.`;
  });

  protected readonly messageText = computed(() => {
    const memoryCount = this.memoryCount();
    const swipeCount = this.swipeCount();
    const held =
      `The Commonplace Book holds ${memoryCount} ${memoryCount === 1 ? 'memory' : 'memories'} drawn from ` +
      `${memorySubject({ memorySource: this.memorySource() })}.`;
    return this.isSwipeGroup()
      ? `This message has ${swipeCount} ${swipeCount === 1 ? 'swipe' : 'swipes'}. ${held}`
      : held;
  });

  protected confirm(): void {
    if (this.busy()) return;
    this.confirmed.emit({ action: this.selectedAction(), rememberChoice: this.rememberChoice() });
  }

  /** A signal that keeps its value from one question to the next, and starts again from a saved choice at each question that has one. */
  private keptUnlessSaved<T>(first: T, from: (saved: MemoryCascadeAction) => T) {
    return linkedSignal<{ open: boolean; saved: MemoryCascadeAction | null }, T>({
      source: () => ({ open: this.open(), saved: this.savedAction() }),
      computation: ({ open, saved }, previous) => (open && saved ? from(saved) : previous ? previous.value : first),
    });
  }
}
