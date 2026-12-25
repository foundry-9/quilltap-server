import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';

import { Modal, ModalTitle } from '../../../ui/modal';

export interface NewGroup {
  name: string;
  description: string | null;
}

let nextCreateGroupId = 0;

/**
 * Names a new group. The shelf mounts it with `@if`, so each opening starts
 * empty.
 */
@Component({
  selector: 'qt-create-group-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModalTitle],
  host: { class: 'contents' },
  template: `
    <qt-modal
      maxWidth="md"
      dialogClass="rounded-2xl border qt-border-default qt-bg-card shadow-2xl"
      bodyClass="p-6 overflow-y-auto"
      [headerless]="true"
      [busy]="creating()"
      [dirty]="dirty()"
      (closed)="closed.emit()"
    >
      <qt-modal-title titleClass="mb-4 qt-dialog-title qt-text">Create Group</qt-modal-title>
      <form (submit)="submit($event)">
        <div class="mb-4">
          <label [attr.for]="id + '-name'" class="mb-2 block text-sm font-medium qt-text">Group Name *</label>
          <input
            #nameField
            [id]="id + '-name'"
            type="text"
            class="w-full px-4 py-2 rounded-lg border qt-border-default bg-transparent qt-text text-sm"
            placeholder="e.g., Adventuring Party"
            required
            data-autofocus
            [value]="name()"
            (input)="name.set(nameField.value)"
          />
        </div>
        <div class="mb-6">
          <label [attr.for]="id + '-description'" class="mb-2 block text-sm font-medium qt-text">Description (optional)</label>
          <textarea
            #descriptionField
            [id]="id + '-description'"
            rows="3"
            class="w-full px-4 py-2 rounded-lg border qt-border-default bg-transparent qt-text text-sm resize-none"
            placeholder="Optional description of this group"
            [value]="description()"
            (input)="description.set(descriptionField.value)"
          ></textarea>
        </div>
        <div class="flex gap-2 justify-end">
          <button type="button" class="qt-button-secondary" [disabled]="creating()" (click)="closed.emit()">Cancel</button>
          <button type="submit" class="qt-button qt-button-primary" [disabled]="creating() || !name().trim()">
            {{ creating() ? 'Creating...' : 'Create' }}
          </button>
        </div>
      </form>
    </qt-modal>
  `,
})
export class CreateGroupDialog {
  /** The group is being made: the buttons wait. */
  readonly creating = input(false);
  readonly submitted = output<NewGroup>();
  readonly closed = output<void>();

  protected readonly id = `qt-create-group-${++nextCreateGroupId}`;
  protected readonly name = signal('');
  protected readonly description = signal('');
  /** Something is typed, and closing would throw it away. */
  protected readonly dirty = computed(() => this.name() !== '' || this.description() !== '');

  protected submit(event: Event): void {
    event.preventDefault();
    if (!this.name().trim()) return;
    this.submitted.emit({ name: this.name(), description: this.description() || null });
  }
}
