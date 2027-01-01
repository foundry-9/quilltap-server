import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';

import { pluralize, type FolderRowView } from '@/lib/folder-browser/view';

import { Autofocus } from '../../ui/autofocus';
import { Icon } from '../../ui/icon';
import { ItemActionMenu, type MenuEntryLike, type MenuTrigger } from './item-action-menu';

/**
 * One subfolder in a folder-of-items browser: open it, or, where the browser
 * manages folders, rename or delete it from its ⋮ menu. `tile` draws it as a
 * square for a browser's picture view.
 *
 * `rename` is a function, not an output: the box stays open when it resolves
 * false.
 */
@Component({
  selector: 'qt-item-folder-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Autofocus, Icon, ItemActionMenu, NgTemplateOutlet],
  // A block, not `contents`: the list spaces its direct children.
  host: { class: 'block' },
  template: `
    <ng-template #renameBox let-boxClass>
      <input
        type="text"
        qtAutofocus
        [value]="name()"
        [readOnly]="submitting()"
        (input)="name.set($any($event.target).value)"
        (keydown)="onRenameKeydown($event)"
        (blur)="submit()"
        [attr.aria-label]="'Rename folder ' + row().name"
        [class]="boxClass"
      />
    </ng-template>

    @if (tile()) {
      <!-- The menu and the rename box sit beside the button, not in it: a
           button may not hold another control, and the fixed ⋮ menu needs an
           ancestor that is neither transformed nor clipped. -->
      <div class="relative" [attr.data-testid]="testId()">
        <button
          type="button"
          class="qt-card-interactive p-0 relative block w-full aspect-square overflow-hidden"
          [attr.title]="row().path"
          [attr.aria-label]="'Open folder ' + row().name"
          (click)="opened.emit()"
        >
          <span class="absolute inset-0 flex items-center justify-center pb-8 qt-text-secondary">
            <qt-icon name="folder" class="w-14 h-14" />
          </span>
          @if (!renaming()) {
            <span class="qt-gallery-caption absolute inset-x-0 bottom-0 px-2 pt-6 pb-1.5 text-left pointer-events-none">
              <span class="qt-gallery-caption-title block truncate text-xs">{{ row().name }}</span>
              <span class="qt-gallery-caption-detail block truncate">{{ count() }}</span>
            </span>
          }
        </button>
        @if (renaming()) {
          <div class="absolute inset-x-1 bottom-1 z-10">
            <ng-container
              [ngTemplateOutlet]="renameBox"
              [ngTemplateOutletContext]="{ $implicit: 'qt-input qt-input-sm w-full' }"
            />
          </div>
        }
        <div class="absolute top-1 right-1 z-10">
          @if (hasMenu() && !renaming()) {
            <qt-item-action-menu
              [label]="menuLabel()"
              [room]="120"
              minWidthClass="min-w-[10rem]"
              [trigger]="tileTrigger()"
              [entries]="entries()"
            />
          }
        </div>
      </div>
    } @else {
      <div class="qt-card-interactive py-2 px-3 flex items-center gap-2" [attr.data-testid]="testId()">
        <qt-icon name="folder" class="w-4 h-4 qt-text-secondary flex-shrink-0" />
        @if (renaming()) {
          <ng-container
            [ngTemplateOutlet]="renameBox"
            [ngTemplateOutletContext]="{ $implicit: 'qt-input qt-input-sm flex-1' }"
          />
        } @else {
          <button type="button" class="flex-1 min-w-0 text-left text-sm qt-text truncate" (click)="opened.emit()">{{
            row().name
          }}</button>
        }
        <span class="qt-text-xs qt-text-secondary flex-shrink-0">{{ count() }}</span>
        @if (hasMenu() && !renaming()) {
          <qt-item-action-menu
            [label]="menuLabel()"
            [room]="120"
            minWidthClass="min-w-[10rem]"
            [entries]="entries()"
          />
        }
      </div>
    }
  `,
})
export class ItemFolderRow {
  readonly row = input.required<FolderRowView>();
  readonly renamable = input.required<boolean>();
  readonly deletable = input.required<boolean>();
  /** Rename the folder; resolves false when it was refused. */
  readonly rename = input.required<(name: string) => Promise<boolean>>();
  /** `data-testid` of the row, e.g. `wardrobe-folder-row`. */
  readonly testId = input.required<string>();
  /** The noun counted, e.g. `item`. */
  readonly countNoun = input('item');
  /** More ⋮ entries, between Rename and Delete (Move to…, Copy to…). */
  readonly extraEntries = input<readonly MenuEntryLike[]>();
  /** Draw it as a square tile (a browser's picture view) rather than a row. */
  readonly tile = input(false);

  readonly opened = output<void>();
  /** Delete was chosen; the browser asks before anything goes. */
  readonly deleteChosen = output<void>();

  protected readonly renaming = signal(false);
  protected readonly name = signal('');
  /** A rename has been sent and not yet answered. The box is read-only, not disabled: a disabled box loses its focus. */
  protected readonly submitting = signal(false);
  protected readonly count = computed(() => pluralize(this.row().itemCount, this.countNoun()));
  protected readonly menuLabel = computed(() => `Folder actions for ${this.row().name}`);
  protected readonly tileTrigger = computed<MenuTrigger>(() => ({
    content: '⋮',
    ariaLabel: this.menuLabel(),
    className: 'qt-bg-overlay-caption qt-text-overlay hover:qt-bg-overlay-btn rounded px-2 py-0.5 text-sm',
  }));
  protected readonly hasMenu = computed(() => this.renamable() || this.deletable() || (this.extraEntries() ?? []).some(Boolean));
  protected readonly entries = computed<MenuEntryLike[]>(() => [
    // A box reopened during a rename would be closed by its answer.
    this.renamable() && !this.submitting() && {
      key: 'rename',
      label: 'Rename',
      onSelect: () => {
        this.name.set(this.row().name);
        this.renaming.set(true);
      },
    },
    ...(this.extraEntries() ?? []),
    this.deletable() && { key: 'delete', label: 'Delete', destructive: true, onSelect: () => this.deleteChosen.emit() },
  ]);

  protected onRenameKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      void this.submit();
    } else if (event.key === 'Escape') {
      event.stopPropagation();
      this.name.set(this.row().name);
      this.renaming.set(false);
    }
  }

  protected async submit(): Promise<void> {
    // Enter and blur both submit. The box can lose focus while the answer is
    // pending, and taking it away blurs it: either would send the rename again.
    if (!this.renaming() || this.submitting()) return;
    const next = this.name().trim();
    if (!next || next === this.row().name) {
      this.renaming.set(false);
      return;
    }
    this.submitting.set(true);
    try {
      if (await this.rename()(next)) this.renaming.set(false);
    } finally {
      this.submitting.set(false);
    }
  }
}
