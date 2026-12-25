import { ChangeDetectionStrategy, Component, computed, input, output, signal, type Signal, type WritableSignal } from '@angular/core';

import { documentPreviewKind } from '@/lib/folder-browser/document-actions';
import type { PreviewKind } from '@/lib/folder-browser/preview-kind';
import { ACTION_LABELS } from '@/lib/library/document-item';
import type { LibraryEntry } from '@/lib/library/source';
import type { LibraryItemAction } from '@/lib/library/views';

import { Autofocus } from '../../ui/autofocus';
import type { MenuEntryLike } from '../item-browser/item-action-menu';

export { KIND_ICONS, formatModified, rollNote } from '@/lib/library/document-item';

/** An action chosen on a file, other than Rename (which the row or tile does itself). */
export interface DocumentAction {
  action: LibraryItemAction;
  entry: LibraryEntry;
}

/** Renames a file; resolves false when it was refused, and the box stays open. */
export type RenameDocument = (entry: LibraryEntry, name: string) => Promise<boolean>;

/** The kind, the rename state and the ⋮ entries of one file. */
export interface DocumentItem {
  kind: Signal<PreviewKind>;
  renaming: Signal<boolean>;
  /** A rename has been sent and not yet answered: the box is read-only and Rename is not offered. */
  pending: Signal<boolean>;
  name: WritableSignal<string>;
  submit: () => Promise<void>;
  cancel: () => void;
  menuEntries: Signal<MenuEntryLike[]>;
}

/**
 * What a listed file's row and its picture tile share. The words and icons are
 * `lib/library/document-item.ts`.
 */
export function documentItem(options: {
  entry: () => LibraryEntry;
  actions: () => readonly LibraryItemAction[];
  act: (action: LibraryItemAction) => void;
  rename: () => RenameDocument;
}): DocumentItem {
  const { entry } = options;
  const renaming = signal(false);
  const name = signal('');
  const submitting = signal(false);

  return {
    kind: computed(() => documentPreviewKind(entry())),
    renaming: renaming.asReadonly(),
    pending: submitting.asReadonly(),
    name,
    submit: async () => {
      // Enter and blur both submit. The box can lose focus while the answer is
      // pending, and taking it away blurs it: either would send the rename again.
      if (!renaming() || submitting()) return;
      const next = name().trim();
      if (!next || next === entry().fileName) {
        renaming.set(false);
        return;
      }
      submitting.set(true);
      try {
        if (await options.rename()(entry(), next)) renaming.set(false);
      } finally {
        submitting.set(false);
      }
    },
    cancel: () => {
      name.set(entry().fileName);
      renaming.set(false);
    },
    menuEntries: computed(() =>
      options.actions().map(
        (action): MenuEntryLike =>
          // A box reopened during a rename would be closed by its answer.
          !(action === 'rename' && submitting()) && {
            key: action,
            label: ACTION_LABELS[action],
            destructive: action === 'delete',
            onSelect: () => {
              if (action === 'rename') {
                name.set(entry().fileName);
                renaming.set(true);
              } else {
                options.act(action);
              }
            },
          },
      ),
    ),
  };
}

/** The in-place rename box. */
@Component({
  selector: 'qt-document-rename-input',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Autofocus],
  host: { class: 'contents' },
  template: `
    <input
      #box
      type="text"
      qtAutofocus
      class="qt-input qt-input-sm w-full"
      [attr.aria-label]="'Rename ' + fileName()"
      [value]="name()"
      [readOnly]="pending()"
      (input)="named.emit(box.value)"
      (keydown)="onKeydown($event)"
      (blur)="submitted.emit()"
    />
  `,
})
export class DocumentRenameInput {
  readonly fileName = input.required<string>();
  readonly name = input.required<string>();
  /** The rename is being saved. Read-only, not disabled: a disabled box loses its focus. */
  readonly pending = input(false);
  readonly named = output<string>();
  /** Enter, or the box lost focus. */
  readonly submitted = output<void>();
  readonly cancelled = output<void>();

  protected onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      this.submitted.emit();
    } else if (event.key === 'Escape') {
      event.stopPropagation();
      this.cancelled.emit();
    }
  }
}
