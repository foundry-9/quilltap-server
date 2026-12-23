import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';

import { buildMountFileRawUrl } from '@/lib/files/mount-file-url';
import type { LibraryEntry } from '@/lib/library/source';
import type { LibraryItemAction } from '@/lib/library/views';
import { folderCrumb } from '@/lib/mount-index/item-folders';
import { formatBytes } from '@/lib/utils/format-bytes';

import { IMAGES_HIDDEN } from '../../ui/avatar';
import { HiddenImageTile } from '../../ui/hidden-image-tile';
import { Icon } from '../../ui/icon';
import { ItemActionMenu } from '../item-browser/item-action-menu';
import { DocumentRenameInput, KIND_ICONS, documentItem, formatModified, rollNote, type DocumentAction, type RenameDocument } from './document-item';
import { UncensoredBadge } from './uncensored-badge';

/**
 * One file in the Library's list: a thumbnail or the glyph for its kind, the
 * name (press to open), size and modified date, chips for a hard link and a
 * conversion that is pending or failed, and the ⋮ menu. The port of
 * `DocumentRow` (`components/library/DocumentRow.tsx`); the picture view's
 * counterpart is `qt-document-tile`.
 */
@Component({
  selector: 'qt-document-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DocumentRenameInput, HiddenImageTile, Icon, ItemActionMenu, UncensoredBadge],
  host: { class: 'block' },
  template: `
    <div class="qt-card-interactive py-2 px-3 flex items-center gap-3" data-testid="document-row" [attr.data-path]="entry().relativePath">
      @if (selectMode()) {
        <input type="checkbox" class="flex-shrink-0" [checked]="selected()" [attr.aria-label]="'Select ' + entry().fileName" (change)="toggled.emit()" />
      }
      @if (item.kind() === 'image') {
        @if (imagesHidden()) {
          <span class="w-8 h-8 flex-shrink-0"><qt-hidden-image-tile [label]="entry().fileName" tileClass="rounded" /></span>
        } @else {
          <img [src]="src()" alt="" loading="lazy" class="w-8 h-8 rounded object-cover flex-shrink-0 border qt-border-default" />
        }
      } @else {
        <qt-icon [name]="icon()" class="w-5 h-5 qt-text-secondary flex-shrink-0 mx-1.5" />
      }
      <div class="flex-1 min-w-0">
        @if (item.renaming()) {
          <qt-document-rename-input [fileName]="entry().fileName" [name]="item.name()" (named)="item.name.set($event)" (submitted)="item.submit()" (cancelled)="item.cancel()" />
        } @else {
          <button type="button" class="block w-full text-left text-sm qt-text truncate" [attr.title]="entry().relativePath" (click)="press()">{{ entry().fileName }}</button>
        }
        @if (showFolder() && entry().folder) {
          <div class="qt-text-xs qt-text-secondary truncate">{{ crumb() }}</div>
        }
        @if (note(); as words) {
          <div class="qt-text-xs qt-text-secondary truncate">{{ words }}</div>
        }
      </div>
      <div class="hidden sm:flex items-center gap-1.5 flex-shrink-0">
        @if (item.kind() === 'image') {
          <qt-uncensored-badge [moderation]="entry().moderation" />
        }
        @if (entry().linkGroupId) {
          <span class="qt-badge-info" title="Hard-linked: an edit here reaches every twin">Hard-linked</span>
        }
        @if (entry().conversionStatus === 'failed') {
          <span class="qt-badge-destructive" [attr.title]="entry().conversionError">Conversion failed</span>
        }
        @if (converting()) {
          <span class="qt-badge-warning">Converting</span>
        }
      </div>
      <span class="qt-text-xs qt-text-secondary flex-shrink-0 w-16 text-right">{{ size() }}</span>
      <span class="qt-text-xs qt-text-secondary flex-shrink-0 w-24 text-right hidden md:inline">{{ modified() }}</span>
      <qt-item-action-menu [label]="'Actions for ' + entry().fileName" [entries]="item.menuEntries()" [disabled]="selectMode()" />
    </div>
  `,
})
export class DocumentRow {
  readonly entry = input.required<LibraryEntry>();
  readonly actions = input.required<readonly LibraryItemAction[]>();
  readonly rename = input.required<RenameDocument>();
  readonly selectMode = input(false);
  readonly selected = input(false);
  /** Show the folder under the name (a search hit). */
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
  protected readonly crumb = computed(() => folderCrumb(this.entry().folder));
  protected readonly note = computed(() => rollNote(this.entry()));
  protected readonly size = computed(() => formatBytes(this.entry().fileSizeBytes));
  protected readonly modified = computed(() => formatModified(this.entry().lastModified));
  protected readonly converting = computed(
    () => this.entry().conversionStatus === 'pending' && ['pdf', 'docx'].includes(this.entry().fileType),
  );

  protected press(): void {
    if (this.selectMode()) this.toggled.emit();
    else this.acted.emit({ action: 'open', entry: this.entry() });
  }
}
