import { ChangeDetectionStrategy, Component, Directive, computed, contentChild, input } from '@angular/core';

import type { IconName } from '../../ui/icon';
import { ItemActionMenu, type MenuEntryLike } from './item-action-menu';
import { ItemThumbnail, ThumbnailPlaceholder } from './item-thumbnail';

/** What a row needs of its item. */
export interface NamedItem {
  name: string;
  aliases?: string[] | null;
  imageFileId: string | null;
  archivedAt?: string | null;
}

/** What a row's gestures do. */
export interface NamedItemRowActions<T> {
  edit: (item: T) => void;
  duplicate: (item: T) => void;
  moveToFolder: (item: T) => void;
  copyToFolder: (item: T) => void;
  transfer: (item: T, mode: 'move' | 'copy') => void;
  toggleArchived: (item: T) => void;
  remove: (item: T) => void;
  /** Open the item's current picture full screen. */
  openImage?: (item: T) => void;
}

/** How one family words and marks its rows. */
export interface NamedItemRowFamily {
  /** The row's test id. */
  rowTestId: string;
  /** The folder crumb's test id. */
  folderCrumbTestId: string;
  /** The open-picture button's test id. */
  openTestId: string;
  /** What the picture is called: "picture", "portrait". */
  pictureNoun: string;
  /** Drawn when there is no picture. */
  placeholderIcon: IconName;
  /** The tier, in "Move to another …": "atlas", "shelf". */
  tierNoun: string;
}

/** Marks the family's own chips, after *archived*. Leave it out of the template (`@if` around it) when there are none. */
@Directive({ selector: '[qtNamedItemChips]' })
export class NamedItemChips {}

/** Marks the glyph shown in the placeholder in place of the family's icon, when there is no picture. */
@Directive({ selector: '[qtNamedItemGlyph]' })
export class NamedItemGlyph {}

/**
 * One entry in a browser of named things with aliases and a picture: the
 * Atlas's entries and the Disguises' false faces. The port of `NamedItemRow`
 * (`components/item-browser/NamedItemRow.tsx`).
 *
 * The current picture as a thumbnail (the family's icon, or the item's glyph,
 * when there is none), a button that opens it full screen; the name, its
 * aliases, one truncated line of detail, and chips for the tier an item is
 * borrowed from, *archived* and whatever the family adds. The ⋮ menu holds
 * Edit, Duplicate, Move / Copy to folder…, Move / Copy to another tier…,
 * Archive / Restore and Delete.
 */
@Component({
  selector: 'qt-named-item-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ItemActionMenu, ItemThumbnail, ThumbnailPlaceholder],
  // A block, not `contents`: the list spaces its direct children.
  host: { class: 'block' },
  template: `
    <div class="qt-card qt-item-row" [class.qt-item-row-archived]="item().archivedAt" [attr.data-testid]="family().rowTestId">
      @if (selection(); as chosen) {
        @if (manageable()) {
          <input
            type="checkbox"
            class="qt-checkbox"
            [checked]="chosen.selected"
            (change)="chosen.toggle(item())"
            [attr.aria-label]="'Select ' + item().name"
          />
        }
      }
      <qt-item-thumbnail
        [fileId]="item().imageFileId"
        [size]="40"
        [alt]="pictureAlt()"
        [openable]="!!actions().openImage"
        [openLabel]="'View the ' + family().pictureNoun + ' of ' + item().name + ' full size'"
        [openTestId]="family().openTestId"
        [placeholderIcon]="family().placeholderIcon"
        (opened)="actions().openImage?.(item())"
      >
        @if (glyph()) {
          <ng-container qtThumbnailPlaceholder><ng-content select="[qtNamedItemGlyph]" /></ng-container>
        }
      </qt-item-thumbnail>
      <div class="flex-1 min-w-0">
        <div class="text-sm qt-text truncate" [attr.title]="item().name">
          <!-- No space before the aliases: their margin is the whole gap. -->
          {{ item().name }}@if (aliases().length > 0) {
            <span class="qt-text-xs qt-text-secondary ml-1">also {{ aliases().join(', ') }}</span>
          }
        </div>
        @if (line()) {
          <div class="qt-text-xs qt-text-secondary truncate" [attr.title]="line()">{{ line() }}</div>
        }
        @if (borrowedLabel() || item().archivedAt || chips() || folderCrumb()) {
          <div class="flex flex-wrap items-center gap-1 mt-0.5">
            @if (borrowedLabel()) {
              <span class="qt-badge qt-badge-wardrobe-shared">{{ borrowedLabel() }}</span>
            }
            @if (item().archivedAt) {
              <span class="qt-badge qt-badge-secondary">archived</span>
            }
            <ng-content select="[qtNamedItemChips]" />
            @if (folderCrumb()) {
              <span class="qt-text-xs qt-text-secondary" [attr.data-testid]="family().folderCrumbTestId">{{ folderCrumb() }}</span>
            }
          </div>
        }
      </div>
      <qt-item-action-menu [disabled]="!!selection()" [entries]="entries()" />
    </div>
  `,
})
export class NamedItemRow<T extends NamedItem> {
  readonly item = input.required<T>();
  readonly family = input.required<NamedItemRowFamily>();
  /** The item lives in the tier being browsed. */
  readonly manageable = input.required<boolean>();
  readonly actions = input.required<NamedItemRowActions<T>>();
  /** Present in select mode. */
  readonly selection = input<{ selected: boolean; toggle: (item: T) => void }>();
  /** A search hit's folder. */
  readonly folderCrumb = input<string | null>(null);
  /** The one truncated line under the name. */
  readonly detail = input<string | null>();
  /** The tier it is borrowed from, when it is. */
  readonly borrowedLabel = input<string | null>(null);

  protected readonly chips = contentChild(NamedItemChips);
  protected readonly glyph = contentChild(NamedItemGlyph);
  protected readonly aliases = computed(() => this.item().aliases ?? []);
  protected readonly line = computed(() => this.detail()?.trim() ?? '');
  protected readonly pictureAlt = computed(() => {
    if (this.actions().openImage) return '';
    const noun = this.family().pictureNoun;
    return `${noun.charAt(0).toUpperCase()}${noun.slice(1)} of ${this.item().name}`;
  });
  protected readonly entries = computed<MenuEntryLike[]>(() => {
    const item = this.item();
    const actions = this.actions();
    const own = this.manageable();
    const tier = this.family().tierNoun;
    return [
      own && { key: 'edit', label: 'Edit', onSelect: () => actions.edit(item) },
      own && { key: 'duplicate', label: 'Duplicate', onSelect: () => actions.duplicate(item) },
      own && { key: 'move-to-folder', label: 'Move to folder…', onSelect: () => actions.moveToFolder(item) },
      own && { key: 'copy-to-folder', label: 'Copy to folder…', onSelect: () => actions.copyToFolder(item) },
      own && { key: 'transfer-move', label: `Move to another ${tier}…`, onSelect: () => actions.transfer(item, 'move') },
      { key: 'transfer-copy', label: `Copy to another ${tier}…`, onSelect: () => actions.transfer(item, 'copy') },
      own && { key: 'archive', label: item.archivedAt ? 'Restore' : 'Archive', onSelect: () => actions.toggleArchived(item) },
      own && { key: 'delete', label: 'Delete', destructive: true, onSelect: () => actions.remove(item) },
    ];
  });
}
