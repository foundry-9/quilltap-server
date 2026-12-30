import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { inventoryOriginLabel } from '@/lib/inventory/container';
import type { KitState, ResolvedInventoryItem } from '@/lib/schemas/inventory.types';

import { ItemActionMenu, type MenuEntryLike } from '../item-browser/item-action-menu';
import { InventoryGlyph } from './inventory-glyph';

/** What a row's gestures do. */
export interface InventoryRowActions {
  edit: (item: ResolvedInventoryItem) => void;
  instantiate: (item: ResolvedInventoryItem) => void;
  detach: (item: ResolvedInventoryItem) => void;
  duplicate: (item: ResolvedInventoryItem) => void;
  moveToFolder: (item: ResolvedInventoryItem) => void;
  /** Copy into another folder of the same tier (copyable objects only). */
  copyToFolder: (item: ResolvedInventoryItem) => void;
  transfer: (item: ResolvedInventoryItem, mode: 'move' | 'copy') => void;
  toggleArchived: (item: ResolvedInventoryItem) => void;
  /** Star or unstar the object. */
  toggleStarred: (item: ResolvedInventoryItem) => void;
  remove: (item: ResolvedInventoryItem) => void;
}

export interface InventoryRowEquip {
  equipped: boolean;
  equip: (item: ResolvedInventoryItem) => void;
  unequip: (item: ResolvedInventoryItem) => void;
  /** A kit's state in the chat. */
  kitState?: KitState;
}

/** Handing an object to another character seated in the chat. */
export interface InventoryRowGive {
  /** The other seated characters. */
  recipients: ReadonlyArray<{ id: string; name: string }>;
  give: (item: ResolvedInventoryItem, recipient: { id: string; name: string }) => void;
}

/**
 * One object in the Inventory browser.
 *
 * The star (a button on an object of the tier being browsed, a mark on a
 * borrowed one), the glyph (SVG, emoji, default; never the picture), the title with the name
 * beside it when both differ, and chips: *Archetype*, *Instance of X*,
 * *Kit · all/some/none* (in a chat), *Equipped*, *Default*, the tier an object
 * is borrowed from, and *archived*. In a chat an Equip / Unequip button sits
 * on the row (never on an archetype), and the ⋮ menu gains *Give to…*, a
 * submenu of the other characters seated there, for a character's own objects
 * (never a kit, an archetype or an archived one). A row borrowed from another
 * tier keeps only the cross-tier Copy: it is filed by whoever manages its own
 * tier.
 */
@Component({
  selector: 'qt-inventory-item-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [InventoryGlyph, ItemActionMenu],
  // A block, not `contents`: the list spaces its direct children.
  host: { class: 'block' },
  template: `
    @let thing = item();
    <div class="qt-card qt-item-row" [class.qt-item-row-archived]="thing.archivedAt" data-testid="inventory-item-row">
      @if (selection(); as chosen) {
        @if (manageable()) {
          <input
            type="checkbox"
            class="qt-checkbox"
            [checked]="chosen.selected"
            (change)="chosen.toggle(thing)"
            [attr.aria-label]="'Select ' + label()"
          />
        }
      }
      @if (manageable()) {
        <button
          type="button"
          class="leading-none w-4 text-center transition-transform hover:scale-110"
          [class]="thing.starred ? 'qt-text-favorite' : 'qt-text-secondary'"
          [disabled]="!!selection()"
          [attr.title]="thing.starred ? 'Remove the star' : 'Star it: starred objects lead the list'"
          [attr.aria-label]="'Star ' + label()"
          [attr.aria-pressed]="!!thing.starred"
          data-testid="inventory-star"
          (click)="actions().toggleStarred(thing)"
        ><span aria-hidden="true">{{ thing.starred ? '★' : '☆' }}</span></button>
      } @else if (thing.starred) {
        <span class="qt-text-favorite leading-none w-4 text-center" title="Starred" data-testid="inventory-star"><span aria-hidden="true">★</span><span class="sr-only">Starred</span></span>
      } @else {
        <span class="inline-block w-4" aria-hidden="true"></span>
      }
      <qt-inventory-glyph [item]="thing" />
      <div class="flex-1 min-w-0">
        <div class="text-sm qt-text truncate" [attr.title]="label()">
          {{ label() }}
          @if (showName()) {
            <span class="qt-text-xs qt-text-secondary ml-1">({{ thing.name }})</span>
          }
        </div>
        <div class="flex flex-wrap items-center gap-1 mt-0.5">
          @if (thing.isArchetype) {
            <span class="qt-badge qt-badge-primary">Archetype</span>
          }
          @if (thing.parentId) {
            <span class="qt-badge qt-badge-outline" [attr.title]="thing.parentMissing ? 'Its archetype could not be found' : null">{{
              thing.parentMissing ? 'Instance (archetype missing)' : 'Instance of ' + (thing.parentName ?? 'an archetype')
            }}</span>
          }
          @if (thing.kind === 'kit') {
            <span class="qt-badge qt-badge-info">Kit{{ kitDetail() }}</span>
          }
          @if (equip()?.equipped) {
            <span class="qt-badge qt-badge-success">Equipped</span>
          }
          @if (thing.equippedByDefault && !thing.isArchetype) {
            <span class="qt-badge qt-badge-secondary">Default</span>
          }
          @if (borrowed()) {
            <span class="qt-badge qt-badge-wardrobe-shared">{{ borrowed() }}</span>
          }
          @if (thing.archivedAt) {
            <span class="qt-badge qt-badge-secondary">archived</span>
          }
          @if (folderCrumb()) {
            <span class="qt-text-xs qt-text-secondary" data-testid="inventory-folder-crumb">{{ folderCrumb() }}</span>
          }
        </div>
      </div>

      @if (equip(); as gesture) {
        @if (!thing.isArchetype && !thing.archivedAt) {
          @if (thing.kind === 'kit' || !gesture.equipped) {
            <button type="button" class="qt-button-secondary qt-button-sm" [disabled]="!!selection()" (click)="gesture.equip(thing)">Equip</button>
          } @else {
            <button type="button" class="qt-button-ghost qt-button-sm" [disabled]="!!selection()" (click)="gesture.unequip(thing)">Unequip</button>
          }
        }
      }

      <qt-item-action-menu [disabled]="!!selection()" [entries]="entries()" />
    </div>
  `,
})
export class InventoryItemRow {
  readonly item = input.required<ResolvedInventoryItem>();
  /** The object lives in the tier being browsed. */
  readonly manageable = input.required<boolean>();
  readonly actions = input.required<InventoryRowActions>();
  /** Present only when the browser is opened from a chat with a character. */
  readonly equip = input<InventoryRowEquip>();
  /** Present only when the browser is opened from a chat with a character and someone else is seated. */
  readonly give = input<InventoryRowGive>();
  /** Present in select mode. */
  readonly selection = input<{ selected: boolean; toggle: (item: ResolvedInventoryItem) => void }>();
  /** A search hit's folder. */
  readonly folderCrumb = input<string | null>(null);

  protected readonly label = computed(() => this.item().title || this.item().name);
  protected readonly showName = computed(() => {
    const { title, name } = this.item();
    return !!title && title.trim().toLowerCase() !== name.trim().toLowerCase();
  });
  /** A kit's state in the chat, or how many members it has. */
  protected readonly kitDetail = computed(() => ` · ${this.equip()?.kitState || this.item().itemIds.length}`);
  protected readonly borrowed = computed(() => (this.manageable() ? null : inventoryOriginLabel(this.item().origin)));

  protected readonly entries = computed<MenuEntryLike[]>(() => {
    const item = this.item();
    const actions = this.actions();
    const own = this.manageable();
    const equip = this.equip();
    const give = this.give();
    // Only a character's own single object changes hands: the same rule `inventory_give` keeps.
    const givable =
      !!give && give.recipients.length > 0 && own && item.kind !== 'kit' && !item.isArchetype && !item.archivedAt;
    return [
      own && { key: 'edit', label: 'Edit', onSelect: () => actions.edit(item) },
      !!equip &&
        item.kind === 'kit' &&
        !!equip.kitState &&
        equip.kitState !== 'none' && { key: 'unequip-kit', label: 'Unequip the kit', onSelect: () => equip.unequip(item) },
      givable && {
        key: 'give',
        label: 'Give to…',
        children: give.recipients.map((recipient) => ({
          key: `give-${recipient.id}`,
          label: recipient.name,
          onSelect: () => give.give(item, recipient),
        })),
      },
      item.isArchetype &&
        !item.archivedAt && { key: 'instantiate', label: 'Instantiate…', onSelect: () => actions.instantiate(item) },
      own && !!item.parentId && { key: 'detach', label: 'Detach from archetype…', onSelect: () => actions.detach(item) },
      own && item.canCopy && { key: 'duplicate', label: 'Duplicate', onSelect: () => actions.duplicate(item) },
      own && { key: 'move-to-folder', label: 'Move to folder…', onSelect: () => actions.moveToFolder(item) },
      own && item.canCopy && { key: 'copy-to-folder', label: 'Copy to folder…', onSelect: () => actions.copyToFolder(item) },
      own && { key: 'transfer-move', label: 'Move to another inventory…', onSelect: () => actions.transfer(item, 'move') },
      item.canCopy && { key: 'transfer-copy', label: 'Copy to another inventory…', onSelect: () => actions.transfer(item, 'copy') },
      own && { key: 'archive', label: item.archivedAt ? 'Restore' : 'Archive', onSelect: () => actions.toggleArchived(item) },
      own && { key: 'delete', label: 'Delete', destructive: true, onSelect: () => actions.remove(item) },
    ];
  });
}
