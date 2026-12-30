import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';

import {
  INVENTORY_LIST_SORTS,
  INVENTORY_PICKER_WORDING,
  filterInventory,
  tierOfInventoryItem,
  type CarriedEntry,
  type InventoryKindFilter,
  type InventoryListSort,
} from '@/lib/inventory/browse';
import { encodeInventoryContainer, isInContainer, type InventoryContainer } from '@/lib/inventory/container';
import { folderCrumb } from '@/lib/inventory/folders';
import type { ResolvedInventoryItem } from '@/lib/schemas/inventory.types';

import { BROWSER_SLOTS, FolderBrowserShell, type BrowserFolderFiling, type BrowserToggles } from '../item-browser/folder-browser-shell';
import { folderBrowserState, itemFolderHandlers } from '../item-browser/folder-browser-state';
import { ItemFolderPickerDialog } from '../item-browser/item-folder-picker-dialog';
import { injectInventoryFolders } from './inventory-data';
import { describeInventoryRefusal, type InventoryItemActions } from './inventory-item-actions';
import { InventoryItemRow, type InventoryRowActions, type InventoryRowEquip, type InventoryRowGive } from './inventory-item-row';

/** Equip controls on each row: only when a character in a chat is chosen. */
export interface InventoryBrowserEquip {
  carried: CarriedEntry;
  equip: (item: ResolvedInventoryItem) => void;
  unequip: (item: ResolvedInventoryItem) => void;
}

const KIND_TABS: { kind: InventoryKindFilter; label: string }[] = [
  { kind: 'items', label: 'Items' },
  { kind: 'kits', label: 'Kits' },
  { kind: 'archetypes', label: 'Archetypes' },
];

/**
 * The Inventory browser: one tier's objects as a small file manager. A search
 * box that looks everywhere, the *Items / Kits / Archetypes* filter, the sort, *Equipped
 * only* (in a chat), *Show archived* and *Show shared*, the breadcrumb and
 * folder rows, a character's borrowed tiers as tier rows, select mode with
 * *Move / Copy to folder…*, and the rows themselves.
 *
 * Folders are the operator's filing (an object's folder is its path under
 * `Inventory/`); they never change what anyone carries.
 */
@Component({
  selector: 'qt-inventory-browser',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FolderBrowserShell, InventoryItemRow, ItemFolderPickerDialog, ...BROWSER_SLOTS],
  host: { class: 'contents' },
  template: `
    <qt-folder-browser-shell
      [state]="state"
      [hasContainer]="container() !== null"
      [loading]="loading()"
      testIdPrefix="inventory"
      rootLabel="Inventory"
      countNoun="object"
      [scrollList]="scrollList()"
      [folderHandlers]="folderHandlers"
      [text]="text"
      [toggles]="toggles()"
      [folderFiling]="filing"
    >
      <ng-container qtBrowserFilters>
        <input
          type="search"
          [value]="search()"
          (input)="search.set($any($event.target).value)"
          placeholder="Search the inventory…"
          class="qt-input qt-input-sm"
          aria-label="Search the inventory by name"
        />
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-1" role="tablist" aria-label="Object kind">
            @for (tab of kindTabs; track tab.kind) {
              <button
                type="button"
                role="tab"
                class="qt-button-sm"
                [class]="kindFilter() === tab.kind ? 'qt-button-secondary' : 'qt-button-ghost'"
                [attr.aria-selected]="kindFilter() === tab.kind"
                (click)="kindFilter.set(tab.kind)"
              >{{ tab.label }}</button>
            }
          </div>
          <label class="flex items-center gap-2 qt-text-xs qt-text-secondary">
            Sort
            <select class="qt-select qt-select-sm" aria-label="Sort the inventory" (change)="listSort.set($any($event.target).value)">
              @for (sort of sorts; track sort.value) {
                <option [value]="sort.value" [selected]="sort.value === listSort()">{{ sort.label }}</option>
              }
            </select>
          </label>
        </div>
      </ng-container>

      @if (equip()) {
        <ng-container qtBrowserTogglesBefore>
          <label class="flex items-center gap-2 qt-text-xs qt-text-secondary">
            <input
              type="checkbox"
              class="qt-checkbox"
              [checked]="equippedOnly()"
              (change)="equippedOnly.set($any($event.target).checked)"
            />
            Equipped only
          </label>
        </ng-container>
      }

      <ng-template [qtBrowserItem]="state" let-item>
        <qt-inventory-item-row
          [item]="item"
          [manageable]="canManage(item)"
          [actions]="rowActions"
          [equip]="rowEquip().get(item.id)"
          [give]="give()"
          [selection]="rowSelection().get(item.id)"
          [folderCrumb]="searching() && item.folder ? crumb(item.folder) : null"
        />
      </ng-template>

      <ng-container qtBrowserFooter>
        <button type="button" class="qt-button-ghost qt-button-sm" [disabled]="!container()" (click)="fromArchetype()">+ From archetype</button>
        <button
          type="button"
          class="qt-button-ghost qt-button-sm"
          [disabled]="!container()"
          (click)="actions().openCreate('kit', createFolder())"
        >+ New Kit</button>
        <button
          type="button"
          class="qt-button-ghost qt-button-sm"
          [disabled]="!container()"
          (click)="actions().openCreate('archetype', createFolder())"
        >+ New Archetype</button>
        <button
          type="button"
          class="qt-button-primary qt-button-sm"
          [disabled]="!container()"
          (click)="actions().openCreate('item', createFolder())"
        >+ New Item</button>
      </ng-container>

      @if (actions().folderPicker(); as picker) {
        <qt-item-folder-picker-dialog
          kind="inventory"
          [mode]="picker.mode"
          [items]="picker.items"
          [container]="actions().addressOf(picker.items[0])"
          [wording]="pickerWording"
          [file]="file"
          (filed)="state.setSelectMode(false)"
          (closed)="actions().closeFolderPicker()"
        />
      }
    </qt-folder-browser-shell>
  `,
})
export class InventoryBrowser {
  readonly container = input.required<InventoryContainer | null>();
  /** The tier's objects; a character's are the whole reachable pool. */
  readonly items = input.required<readonly ResolvedInventoryItem[]>();
  readonly loading = input.required<boolean>();
  readonly actions = input.required<InventoryItemActions>();
  readonly showArchived = input.required<boolean>();
  readonly equip = input<InventoryBrowserEquip>();
  /** *Give to…* on a character's own objects: only in a chat, with someone else seated. */
  readonly give = input<InventoryRowGive>();
  /** Cap the list's height (the dialog) instead of letting it grow (a card). */
  readonly scrollList = input(true);

  readonly showArchivedChanged = output<boolean>();

  protected readonly text = {
    noContainer: 'Select an inventory to browse.',
    folderEmpty: 'Nothing on this shelf yet.',
    noMatch: 'Nothing matches this filter.',
  };
  protected readonly kindTabs = KIND_TABS;
  protected readonly sorts = INVENTORY_LIST_SORTS;
  protected readonly pickerWording = INVENTORY_PICKER_WORDING;
  protected readonly crumb = folderCrumb;

  protected readonly showShared = signal(true);
  protected readonly equippedOnly = signal(false);
  protected readonly listSort = signal<InventoryListSort>('name');
  protected readonly kindFilter = signal<InventoryKindFilter>('items');
  protected readonly search = signal('');
  protected readonly searching = computed(() => this.search().trim().length > 0);
  private readonly isCharacterScope = computed(() => this.container()?.scope === 'character');

  /** True when the object lives in the tier being browsed. */
  protected readonly canManage = (item: ResolvedInventoryItem): boolean => {
    const container = this.container();
    return container !== null && isInContainer(item, container);
  };

  private readonly tree = injectInventoryFolders(() => this.container());
  private readonly filtered = computed(() =>
    filterInventory(this.items(), {
      sort: this.listSort(),
      search: this.search(),
      kind: this.kindFilter(),
      ownOnly: this.isCharacterScope() && !this.showShared(),
      canManage: this.canManage,
      carriedOnly: this.equippedOnly() ? (this.equip()?.carried ?? null) : null,
    }),
  );

  protected readonly state = folderBrowserState<ResolvedInventoryItem>(() => {
    const container = this.container();
    return {
      containerKey: container ? encodeInventoryContainer(container) : '',
      items: this.items(),
      filtered: this.filtered(),
      tree: this.tree.folders(),
      tierOf: (item) => tierOfInventoryItem(item, this.canManage(item)),
      characterView: this.isCharacterScope(),
      showShared: this.showShared(),
      searching: this.searching(),
    };
  });

  protected readonly folderHandlers = itemFolderHandlers({
    state: this.state,
    ops: () => {
      const container = this.container();
      const { mutations } = this.actions();
      return container
        ? {
            create: (path) => mutations.createFolder(container, path),
            rename: (path, name) => mutations.renameFolder(container, path, name),
            remove: (path) => mutations.deleteFolder(container, path),
          }
        : null;
    },
    wording: {
      noun: 'object',
      rootPhrase: 'the top of the inventory',
      created: (name) => `The folder "${name}" is ready for the stock`,
      movedUp: (count) => `Folder removed; ${count} moved up`,
    },
    confirm: (options) => this.actions().requestConfirmation(options),
    describeError: describeInventoryRefusal,
  });

  protected readonly toggles = computed<BrowserToggles>(() => ({
    archived: { checked: this.showArchived(), onChange: (next) => this.showArchivedChanged.emit(next) },
    shared: this.isCharacterScope()
      ? { checked: this.showShared(), onChange: (next) => this.showShared.set(next) }
      : undefined,
  }));

  protected readonly filing: BrowserFolderFiling<ResolvedInventoryItem> = {
    open: (items, mode) => this.actions().openFolderPicker(items, mode),
    copyBlocked: (items) => (items.some((item) => !item.canCopy) ? 'Some of these objects cannot be copied' : undefined),
  };

  protected readonly rowActions: InventoryRowActions = {
    edit: (item) => this.actions().openEditor(item),
    instantiate: (item) => this.actions().openInstantiateArchetype(item),
    detach: (item) => void this.actions().detach(item),
    duplicate: (item) => void this.actions().duplicate(item),
    moveToFolder: (item) => this.actions().openFolderPicker([item], 'move'),
    copyToFolder: (item) => this.actions().openFolderPicker([item], 'copy'),
    transfer: (item, mode) => this.actions().openTransfer(item, mode),
    toggleArchived: (item) => void this.actions().toggleArchived(item),
    toggleStarred: (item) => void this.actions().toggleStarred(item),
    remove: (item) => void this.actions().remove(item),
  };

  /** Each row's equip controls, by object id; empty out of a chat. */
  protected readonly rowEquip = computed(() => {
    const rows = new Map<string, InventoryRowEquip>();
    const equip = this.equip();
    if (!equip) return rows;
    const carried = new Set(equip.carried.equipped.map((item) => item.id));
    for (const item of this.items()) {
      rows.set(item.id, {
        equipped: carried.has(item.id),
        kitState: item.kind === 'kit' ? (equip.carried.kits[item.id] ?? 'none') : undefined,
        equip: equip.equip,
        unequip: equip.unequip,
      });
    }
    return rows;
  });

  /** Each row's checkbox, by object id; empty outside select mode. */
  protected readonly rowSelection = computed(() => {
    const rows = new Map<string, { selected: boolean; toggle: (item: ResolvedInventoryItem) => void }>();
    if (!this.state.selectMode()) return rows;
    const selected = this.state.selectedIds();
    for (const item of this.items()) {
      rows.set(item.id, { selected: selected.has(item.id), toggle: this.state.toggleSelected });
    }
    return rows;
  });

  /** Where a new object is filed: the folder being browsed, in the browser's own tier. */
  protected readonly createFolder = computed(() => (this.state.inOwnTier() ? this.state.currentFolder() : ''));

  protected fromArchetype(): void {
    const container = this.container();
    if (container) this.actions().openInstantiateInto(container, this.createFolder());
  }

  /** File what the picker was opened for. */
  protected readonly file = (folder: string) => {
    const actions = this.actions();
    const picker = actions.folderPicker();
    if (!picker) return Promise.resolve([]);
    return actions.mutations.fileItems(
      picker.mode,
      actions.addressOf(picker.items[0]),
      picker.items.map((item) => item.id),
      folder,
    );
  };
}
