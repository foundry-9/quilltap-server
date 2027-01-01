import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { folderSegments } from '@/lib/mount-index/item-folders';

import { Autofocus } from '../../ui/autofocus';

/**
 * The folder bar of a folder-of-items browser: the breadcrumb (root, the
 * borrowed tier when inside one, then each folder), and New folder and Select
 * where each is offered. While searching it says so instead.
 */
@Component({
  selector: 'qt-item-folder-bar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <div class="flex flex-wrap items-center justify-between gap-2" [attr.data-testid]="testId()">
      <nav [attr.aria-label]="navLabel()" class="flex flex-wrap items-center gap-1 qt-text-xs min-w-0">
        @if (searching()) {
          <span class="qt-text-secondary">Searching everywhere</span>
        } @else {
          <button
            type="button"
            class="qt-text-secondary hover:qt-text"
            (click)="rootChosen.emit()"
            [attr.aria-current]="tierLabel() === null && currentFolder() === '' ? 'page' : null"
          >{{ rootLabel() }}</button>
          @if (tierLabel() !== null) {
            <span class="qt-text-secondary" aria-hidden="true">›</span>
            <button
              type="button"
              class="qt-text-secondary hover:qt-text"
              (click)="tierChosen.emit()"
              [attr.aria-current]="currentFolder() === '' ? 'page' : null"
            >{{ tierLabel() }}</button>
          }
          @for (crumb of crumbs(); track crumb.path) {
            <span class="inline-flex items-center gap-1">
              <span class="qt-text-secondary" aria-hidden="true">›</span>
              <button
                type="button"
                [class]="crumb.last ? 'qt-text font-medium' : 'qt-text-secondary hover:qt-text'"
                (click)="folderChosen.emit(crumb.path)"
                [attr.aria-current]="crumb.last ? 'page' : null"
              >{{ crumb.name }}</button>
            </span>
          }
        }
      </nav>
      @if (canMakeFolder() || selectable()) {
        <div class="flex items-center gap-1">
          @if (canMakeFolder() && !searching()) {
            <button
              type="button"
              class="qt-button-ghost qt-button-sm"
              (click)="newFolderChosen.emit()"
              [disabled]="newFolderOpen()"
            >New folder</button>
          }
          @if (selectable()) {
            <button
              type="button"
              class="qt-button-sm"
              [class]="selectMode() ? 'qt-button-secondary' : 'qt-button-ghost'"
              [attr.aria-pressed]="selectMode()"
              (click)="selectToggled.emit()"
            >Select</button>
          }
        </div>
      }
    </div>
  `,
})
export class ItemFolderBar {
  /** The root crumb, e.g. `Wardrobe`. */
  readonly rootLabel = input.required<string>();
  /** The breadcrumb's accessible name, e.g. `Wardrobe folders`. */
  readonly navLabel = input.required<string>();
  readonly searching = input.required<boolean>();
  /** The borrowed tier's label, or null in the browser's own tier. */
  readonly tierLabel = input.required<string | null>();
  readonly currentFolder = input.required<string>();
  /** New folder is offered. */
  readonly canMakeFolder = input.required<boolean>();
  /** Select is offered. */
  readonly selectable = input.required<boolean>();
  readonly newFolderOpen = input.required<boolean>();
  readonly selectMode = input.required<boolean>();
  /** `data-testid`, e.g. `wardrobe-folder-bar`. */
  readonly testId = input.required<string>();

  readonly rootChosen = output<void>();
  readonly tierChosen = output<void>();
  /** A folder crumb was pressed: its path. */
  readonly folderChosen = output<string>();
  readonly newFolderChosen = output<void>();
  readonly selectToggled = output<void>();

  protected readonly crumbs = computed(() =>
    folderSegments(this.currentFolder()).map((name, index, all) => ({
      name,
      path: all.slice(0, index + 1).join('/'),
      last: index === all.length - 1,
    })),
  );
}

/** The inline "new folder" name input under the folder bar. */
@Component({
  selector: 'qt-new-folder-input',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Autofocus],
  host: { class: 'contents' },
  template: `
    <div class="flex items-center gap-2">
      <input
        type="text"
        qtAutofocus
        [value]="name()"
        (input)="nameChanged.emit($any($event.target).value)"
        (keydown)="onKeydown($event)"
        placeholder="Folder name — Enter to make it, Esc to think better of it"
        aria-label="New folder name"
        class="qt-input qt-input-sm flex-1"
      />
    </div>
  `,
})
export class NewFolderInput {
  readonly name = input.required<string>();

  readonly nameChanged = output<string>();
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
