import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';

import { buildMountFileRawUrl } from '@/lib/files/mount-file-url';
import type { LibraryEntry } from '@/lib/library/source';
import type { LibraryItemAction } from '@/lib/library/views';
import { folderCrumb } from '@/lib/mount-index/item-folders';

import { IMAGES_HIDDEN } from '../../ui/avatar';
import { HiddenImageTile } from '../../ui/hidden-image-tile';
import { Icon } from '../../ui/icon';
import { ItemActionMenu, type MenuTrigger } from '../item-browser/item-action-menu';
import { DocumentRenameInput, KIND_ICONS, documentItem, formatModified, rollNote, type DocumentAction, type RenameDocument } from './document-item';
import { UncensoredBadge } from './uncensored-badge';

/**
 * One file in the Library's picture view: a large square with the image
 * itself or the glyph for its kind, its name and date laid over the foot, and
 * the checkbox and ⋮ menu over the top corners. The port of `DocumentTile`
 * (`components/library/DocumentTile.tsx`). The menu and the rename box sit
 * beside the tile's button: a button may not hold another control.
 */
@Component({
  selector: 'qt-document-tile',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DocumentRenameInput, HiddenImageTile, Icon, ItemActionMenu, UncensoredBadge],
  host: { class: 'block' },
  template: `
    <div class="relative" data-testid="document-tile" [attr.data-path]="entry().relativePath">
      <button
        type="button"
        class="qt-card-interactive p-0 relative block w-full aspect-square overflow-hidden"
        [class.qt-border-primary]="selected()"
        [attr.title]="entry().relativePath"
        [attr.aria-label]="(selectMode() ? 'Select ' : 'Open ') + entry().fileName"
        [attr.aria-pressed]="selectMode() ? selected() : null"
        (click)="press()"
      >
        @if (item.kind() === 'image') {
          @if (imagesHidden()) {
            <span class="absolute inset-0"><qt-hidden-image-tile [label]="entry().fileName" /></span>
          } @else {
            <img [src]="src()" alt="" loading="lazy" decoding="async" class="absolute inset-0 w-full h-full object-cover" />
          }
          <qt-uncensored-badge [moderation]="entry().moderation" badgeClass="absolute left-2 top-2" />
        } @else {
          <span class="absolute inset-0 flex items-center justify-center pb-8 qt-text-secondary">
            <qt-icon [name]="icon()" class="w-12 h-12" />
          </span>
        }
        @if (!item.renaming()) {
          <span class="qt-gallery-caption absolute inset-x-0 bottom-0 px-2 pt-6 pb-1.5 text-left pointer-events-none">
            <span class="qt-gallery-caption-title block truncate text-xs">{{ entry().fileName }}</span>
            <span class="qt-gallery-caption-detail block truncate">{{ detail() }}</span>
          </span>
        }
      </button>
      @if (item.renaming()) {
        <div class="absolute inset-x-1 bottom-1 z-10">
          <qt-document-rename-input [fileName]="entry().fileName" [name]="item.name()" (named)="item.name.set($event)" (submitted)="item.submit()" (cancelled)="item.cancel()" />
        </div>
      }
      @if (selectMode()) {
        <input type="checkbox" class="absolute top-2 left-2 z-10" [checked]="selected()" [attr.aria-label]="'Select ' + entry().fileName" (change)="toggled.emit()" />
      }
      @if (!item.renaming()) {
        <div class="absolute top-1 right-1 z-10">
          <qt-item-action-menu [label]="menuLabel()" [entries]="item.menuEntries()" [disabled]="selectMode()" [trigger]="trigger()" />
        </div>
      }
    </div>
  `,
})
export class DocumentTile {
  readonly entry = input.required<LibraryEntry>();
  readonly actions = input.required<readonly LibraryItemAction[]>();
  readonly rename = input.required<RenameDocument>();
  readonly selectMode = input(false);
  readonly selected = input(false);
  /** Show the folder in the caption (a search hit). */
  readonly showFolder = input(false);

  readonly acted = output<DocumentAction>();
  readonly toggled = output<void>();

  // The Salon's quick-hide covers a picture's thumbnail here too (#290).
  protected readonly imagesHidden = inject(IMAGES_HIDDEN);
  protected readonly item = documentItem({
    entry: this.entry,
    actions: this.actions,
    act: (action) => this.acted.emit({ action, entry: this.entry() }),
    rename: this.rename,
  });
  protected readonly src = computed(() => buildMountFileRawUrl(this.entry().mountPointId, this.entry().relativePath));
  protected readonly icon = computed(() => KIND_ICONS[this.item.kind()]);
  protected readonly detail = computed(() => {
    const entry = this.entry();
    const modified = formatModified(entry.lastModified);
    return rollNote(entry) ?? (this.showFolder() && entry.folder ? `${folderCrumb(entry.folder)} · ${modified}` : modified);
  });
  protected readonly menuLabel = computed(() => `Actions for ${this.entry().fileName}`);
  protected readonly trigger = computed<MenuTrigger>(() => ({
    content: '⋮',
    ariaLabel: this.menuLabel(),
    className: 'qt-bg-overlay-caption qt-text-overlay hover:qt-bg-overlay-btn rounded px-2 py-0.5 text-sm',
  }));

  protected press(): void {
    if (this.selectMode()) this.toggled.emit();
    else this.acted.emit({ action: 'open', entry: this.entry() });
  }
}
