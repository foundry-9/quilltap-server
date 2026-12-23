import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';

import { folderCrumb, isSameFolder } from '@/lib/mount-index/item-folders';

import { Autofocus } from '../../ui/autofocus';

const NEW_FOLDER = '\u0000new';

/**
 * An item editor's Folder field: the root, every folder in the destination
 * tier, and "New folder…", which shows an input for a path to file the item
 * under (created on save). Filing only: a folder never changes what the item
 * does. The port of `ItemFolderField`
 * (`components/item-browser/ItemFolderField.tsx`).
 */
@Component({
  selector: 'qt-item-folder-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Autofocus],
  host: { class: 'block' },
  template: `
    <label [attr.for]="fieldId()" [class]="labelClass()">Folder</label>
    @if (typing()) {
      <div class="flex items-center gap-2">
        <input
          [id]="fieldId()"
          type="text"
          qtAutofocus
          aria-label="Folder"
          [value]="value()"
          (input)="changed.emit($any($event.target).value)"
          (keydown)="onKeydown($event)"
          [placeholder]="placeholder()"
          [class]="inputClass()"
        />
        <button type="button" class="qt-button-ghost qt-button-sm" (click)="typing.set(false)">Pick</button>
      </div>
    } @else {
      <select [id]="fieldId()" aria-label="Folder" [class]="selectClass()" (change)="choose($any($event.target).value)">
        <option value="" [selected]="selected() === ''">{{ rootLabel() }}</option>
        @for (path of options(); track path) {
          <option [value]="path" [selected]="path === selected()">{{ crumb(path) }}</option>
        }
        <option [value]="newFolder">New folder…</option>
      </select>
    }
    <p class="mt-1 text-xs qt-text-small">{{ hint() }}</p>
  `,
})
export class ItemFolderField {
  readonly fieldId = input.required<string>();
  /** The destination tier's folder tree. */
  readonly folders = input.required<ReadonlyArray<{ path: string }>>();
  readonly value = input.required<string>();
  /** The root option, e.g. `Wardrobe (top level)`. */
  readonly rootLabel = input.required<string>();
  /** The line under the field. */
  readonly hint = input.required<string>();
  /** The typed path's placeholder, e.g. `e.g., Formal/Evening`. */
  readonly placeholder = input.required<string>();
  readonly labelClass = input('qt-label mb-1');
  readonly inputClass = input('qt-input');
  readonly selectClass = input('qt-select');

  readonly changed = output<string>();

  protected readonly newFolder = NEW_FOLDER;
  protected readonly crumb = folderCrumb;
  protected readonly typing = signal(false);

  // A folder the tree doesn't list yet (a new one, or one in another tier
  // after the destination changed) is still offered as chosen.
  protected readonly options = computed(() => {
    const value = this.value();
    const paths = this.folders().map((folder) => folder.path);
    if (value && !paths.some((path) => isSameFolder(path, value))) paths.push(value);
    return paths.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  });
  protected readonly selected = computed(() => this.options().find((path) => isSameFolder(path, this.value())) ?? '');

  protected choose(value: string): void {
    if (value === NEW_FOLDER) this.typing.set(true);
    else this.changed.emit(value);
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    this.typing.set(false);
  }
}
