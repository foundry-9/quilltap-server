import { ChangeDetectionStrategy, Component, inject, input, output } from '@angular/core';

import { CharacterPickerPanel } from './character-picker-panel';
import { NewChatForm } from './new-chat-form';
import { NewChatStore } from './new-chat-store';

/**
 * The New Chat dialog's body: the continuation's project picker, the cast
 * picker (with the mode card) and the form. The port of `NewChatDialogBody`
 * (`components/new-chat/NewChatDialogBody.tsx`). Whether the chat can start is
 * the store's `blocker`.
 */
@Component({
  selector: 'qt-new-chat-dialog-body',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CharacterPickerPanel, NewChatForm],
  host: { class: 'block space-y-6' },
  template: `
    @if (store.continuationFromChatId()) {
      <div class="rounded-xl border qt-border-default qt-bg-card p-4 space-y-2">
        <label for="continuation-project-select" class="qt-text-small font-medium">Project</label>
        <select
          #project
          id="continuation-project-select"
          [disabled]="store.creating()"
          class="qt-select w-full"
          (change)="store.selectedProjectId.set(project.value || null)"
        >
          <option value="" [selected]="!store.selectedProjectId()">— No project —</option>
          @for (p of store.availableProjects(); track p.id) {
            <option [value]="p.id" [selected]="p.id === store.selectedProjectId()">{{ p.name }}</option>
          }
        </select>
        <p class="qt-text-xs qt-text-muted">
          The new chat will be filed under this project. The original chat is unchanged.
        </p>
      </div>
    }

    @if (pickerExpanded()) {
      <qt-character-picker-panel />
    }

    <qt-new-chat-form [pickerFolded]="!pickerExpanded()" (pickerAsked)="pickerAsked.emit()" />
  `,
})
export class NewChatDialogBody {
  /** Show the cast picker (the dialog can fold it). */
  readonly pickerExpanded = input.required<boolean>();
  /** The form asks for a folded picker to be opened. */
  readonly pickerAsked = output<void>();

  protected readonly store = inject(NewChatStore);
}
