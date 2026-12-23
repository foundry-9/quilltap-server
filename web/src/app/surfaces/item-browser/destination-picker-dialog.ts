import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import { DESTINATION_VERBS, type DestinationMode } from '@/lib/folder-browser/destination';
import { folderName, folderSegments, isSameFolder, joinFolder } from '@/lib/mount-index/item-folders';

import { Autofocus } from '../../ui/autofocus';
import { Icon } from '../../ui/icon';
import { Modal, ModalFooter } from '../../ui/modal';
import { ToastService } from '../../ui/toast.service';

export type { DestinationMode } from '@/lib/folder-browser/destination';

/**
 * "Move to…" / "Copy to…" / "Hard link to…" for any folder-of-items browser
 * (the wardrobe's and the Inventory's tiers, the Library's stores): pick the
 * folder, and where the caller offers one the container, something goes to.
 * The port of `DestinationPickerDialog`
 * (`components/item-browser/DestinationPickerDialog.tsx`).
 *
 * The container's folder tree is an indented list, top level first; for a
 * move, the folder the items already share is shown but can't be chosen (a
 * copy or a link may land beside its original). **New folder…** opens an
 * input under the highlighted folder, creates it there through
 * `createFolder`, then highlights it.
 *
 * React's `container` is content marked `qtDestinationContainer`, drawn above
 * the tree (changing `containerKey` clears the highlight); its `children` is
 * the rest of the content, drawn under the list.
 *
 * @example
 * <qt-destination-picker-dialog mode="move" subject="3 files" [folders]="folders()" [loading]="loading()"
 *   rootLabel="Top of the store" [createFolder]="createFolder" [creating]="creating()" [currentFolder]="null"
 *   note="Choose a store and a folder." (closed)="close()" (submitted)="move($event)">
 *   <ng-container qtDestinationContainer><!-- a store select --></ng-container>
 * </qt-destination-picker-dialog>
 */
@Component({
  selector: 'qt-destination-picker-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Autofocus, Icon, Modal, ModalFooter, NgTemplateOutlet],
  host: { class: 'contents' },
  template: `
    <ng-template #newFolderInput>
      <div class="flex items-center gap-2 px-2 py-1" [style.padding-left.px]="newFolderIndent()">
        <input
          type="text"
          qtAutofocus
          [value]="newFolderName()"
          (input)="newFolderName.set($any($event.target).value)"
          (keydown)="onNewFolderKeydown($event)"
          placeholder="Folder name"
          aria-label="New folder name"
          class="qt-input qt-input-sm flex-1"
        />
        <button
          type="button"
          class="qt-button-secondary qt-button-sm"
          [disabled]="creating() || !newFolderName().trim()"
          (click)="submitNewFolder()"
        >Create</button>
      </div>
    </ng-template>

    <qt-modal
      [open]="open()"
      (closed)="closed.emit()"
      [title]="verbs().title + ' ' + subject() + ' to a folder'"
      maxWidth="md"
      [dirty]="false"
      [overlayClass]="overlayClass()"
      [closeOnClickOutside]="!working()"
      [closeOnEscape]="!working()"
    >
      <p class="qt-text-xs qt-text-secondary mb-2">{{ note() }}</p>
      <ng-content select="[qtDestinationContainer]" />
      @if (loading()) {
        <div class="text-sm qt-text-secondary px-2 py-3">Loading folders…</div>
      } @else {
        <ul role="listbox" aria-label="Folders" class="space-y-0.5 max-h-[50cqh] overflow-y-auto">
          @for (row of rows(); track row.path) {
            <li>
              <button
                type="button"
                role="option"
                [attr.aria-selected]="row.selected"
                [attr.aria-disabled]="row.current"
                [disabled]="row.current"
                (click)="setHighlighted(row.path)"
                class="w-full text-left px-2 py-1 rounded text-sm disabled:opacity-50"
                [class]="row.selected ? 'qt-bg-muted qt-text' : 'qt-text-secondary'"
                [style.padding-left.px]="row.depth * 16 + 8"
                [attr.title]="row.current ? 'Already here' : null"
              >
                <span class="inline-flex items-center gap-1.5">
                  @if (row.path) {
                    <qt-icon name="folder" class="w-3.5 h-3.5" />
                  }
                  {{ row.label }}
                </span>
                @if (row.current) {
                  <span class="qt-text-xs ml-2">(here now)</span>
                }
              </button>
              @if (newFolderOpen() && row.selected) {
                <ng-container [ngTemplateOutlet]="newFolderInput" />
              }
            </li>
          }
          @if (newFolderOpen() && highlighted() === null) {
            <ng-container [ngTemplateOutlet]="newFolderInput" />
          }
        </ul>
      }
      <ng-content />

      <ng-container qtModalFooter>
        <div class="flex items-center justify-between gap-2">
          <button
            type="button"
            class="qt-button-ghost qt-button-sm"
            (click)="newFolderOpen.set(true)"
            [disabled]="newFolderOpen()"
          >New folder…</button>
          <div class="flex gap-2">
            <button
              type="button"
              class="qt-button-secondary qt-button-sm"
              (click)="closed.emit()"
              [disabled]="working()"
            >Cancel</button>
            <button
              type="button"
              class="qt-button-primary qt-button-sm"
              [disabled]="!canSubmit()"
              (click)="submit()"
            >{{ working() ? verbs().working : verbs().verb }}</button>
          </div>
        </div>
      </ng-container>
    </qt-modal>
  `,
})
export class DestinationPickerDialog {
  readonly open = input(true);
  readonly mode = input.required<DestinationMode>();
  /** What is being moved, for the title. */
  readonly subject = input.required<string>();
  /** The chosen container's key; a change clears the highlighted folder. */
  readonly containerKey = input('');
  /** The container's folder paths. */
  readonly folders = input.required<ReadonlyArray<{ path: string }>>();
  readonly loading = input.required<boolean>();
  /** The root row's label, e.g. `Wardrobe (top level)`. */
  readonly rootLabel = input.required<string>();
  /** Create a folder (full path) and answer its stored path. */
  readonly createFolder = input.required<(path: string) => Promise<{ path: string }>>();
  readonly creating = input.required<boolean>();
  /** The folder every item already sits in (disabled for a move), or null. */
  readonly currentFolder = input.required<string | null>();
  readonly working = input(false);
  /** The explanatory line under the title. */
  readonly note = input.required<string>();
  /** The caller's own fields are not ready (an empty filename): hold the submit. */
  readonly submitBlocked = input(false);
  /** Extra overlay classes (a raised layer when opened over a floating surface). */
  readonly overlayClass = input('');

  readonly closed = output<void>();
  /** The chosen folder; `''` is the top level. */
  readonly submitted = output<string>();
  /** Another folder was highlighted. */
  readonly highlightChanged = output<void>();

  private readonly toasts = inject(ToastService);
  private readonly highlight = signal<{ key: string; path: string } | null>(null);
  // A save starts at the top of the store; the others wait for a choice.
  protected readonly highlighted = computed(() => {
    const highlight = this.highlight();
    if (highlight?.key === this.containerKey()) return highlight.path;
    return this.mode() === 'save' ? '' : null;
  });
  protected readonly newFolderOpen = signal(false);
  protected readonly newFolderName = signal('');

  protected readonly verbs = computed(() => DESTINATION_VERBS[this.mode()]);
  protected readonly rows = computed(() => {
    const highlighted = this.highlighted();
    return [{ path: '', label: this.rootLabel(), depth: 0 }]
      .concat(
        this.folders().map(({ path }) => ({ path, label: folderName(path), depth: folderSegments(path).length })),
      )
      .map((row) => ({
        ...row,
        current: this.isCurrent(row.path),
        selected: highlighted !== null && isSameFolder(highlighted, row.path),
      }));
  });
  protected readonly canSubmit = computed(() => {
    const target = this.highlighted();
    return target !== null && !this.isCurrent(target) && !this.working() && !this.submitBlocked();
  });
  protected readonly newFolderIndent = computed(() => {
    const highlighted = this.highlighted();
    return ((highlighted ? folderSegments(highlighted).length : 0) + 1) * 16 + 8;
  });

  protected setHighlighted(path: string): void {
    this.highlight.set({ key: this.containerKey(), path });
    this.highlightChanged.emit();
  }

  protected submit(): void {
    const target = this.highlighted();
    if (target !== null) this.submitted.emit(target);
  }

  protected onNewFolderKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      void this.submitNewFolder();
    } else if (event.key === 'Escape') {
      event.stopPropagation();
      this.closeNewFolder();
    }
  }

  protected async submitNewFolder(): Promise<void> {
    const name = this.newFolderName().trim();
    if (!name) return;
    try {
      const created = await this.createFolder()(joinFolder(this.highlighted() ?? '', name));
      this.setHighlighted(created.path);
      this.closeNewFolder();
    } catch (error) {
      this.toasts.error(getErrorMessage(error, 'The folder would not be made'));
    }
  }

  private closeNewFolder(): void {
    this.newFolderOpen.set(false);
    this.newFolderName.set('');
  }

  /** A copy may land in the folder it came from; a move there would do nothing. */
  private isCurrent(path: string): boolean {
    const current = this.currentFolder();
    return this.mode() === 'move' && current !== null && isSameFolder(path, current);
  }
}
