import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';

import type { UserControlledCharacter } from '@/lib/ui/character/types';

import { Modal, ModalFooter } from '../../ui/modal';

/**
 * Picks the character the operator plays whose name takes the place of every
 * `{{user}}` in this character's prompts. The port of `ReverseUserDialog`
 * (`app/aurora/[id]/components/ReverseUserDialog.tsx`). Mounted while open,
 * so it starts on the first of the list as it is then.
 */
@Component({
  selector: 'qt-reverse-user-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModalFooter],
  host: { class: 'contents' },
  template: `
    <!-- A choice, not typed work: closing loses nothing. -->
    <qt-modal [title]="title" maxWidth="md" [dirty]="false" (closed)="closed.emit()">
      <div class="space-y-4">
        <p class="qt-text-small">
          Choose which character you play should lend their name to every <code class="rounded qt-bg-muted px-1 text-xs">{{ token }}</code> token in this character's prompts.
        </p>
        <select
          #choice
          aria-label="Character you play"
          class="w-full rounded-lg border qt-border-default qt-bg-card px-3 py-2 qt-text qt-shadow-sm focus:outline-none focus:ring-2 qt-focus-ring"
          (change)="pickedId.set(choice.value)"
        >
          @for (one of characters(); track one.id) {
            <option [value]="one.id" [selected]="one.id === selected()?.id">{{ one.name }}{{ one.title ? ' - ' + one.title : '' }}</option>
          }
        </select>
      </div>

      <ng-container qtModalFooter>
        <button type="button" class="qt-button-secondary" (click)="closed.emit()">Cancel</button>
        <button type="button" class="qt-button-primary" [disabled]="!selected()" (click)="confirm()">Replace {{ token }}</button>
      </ng-container>
    </qt-modal>
  `,
})
export class ReverseUserDialog {
  /** The characters to choose from, this one left out. */
  readonly characters = input.required<readonly UserControlledCharacter[]>();
  readonly closed = output<void>();
  /** The chosen character's name. */
  readonly confirmed = output<string>();

  protected readonly token = '{{user}}';
  protected readonly title = 'Restore {{user}} to a name';
  protected readonly pickedId = signal<string | null>(null);
  protected readonly selected = computed(
    () => this.characters().find((one) => one.id === this.pickedId()) ?? this.characters()[0],
  );

  protected confirm(): void {
    const selected = this.selected();
    if (selected) this.confirmed.emit(selected.name);
  }
}
