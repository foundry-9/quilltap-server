import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import { WARDROBE_SLOT_META, isComposite, type WardrobeItem } from '@/lib/schemas/wardrobe.types';
import {
  SLOT_FILTERS,
  WARDROBE_PICKER_WORDING,
  filterWardrobeItems,
  outfitComponentsLegend,
  wardrobeFolderDeleteMessage,
  type SlotFilter,
  type WardrobeKindFilter,
} from '@/lib/ui/wardrobe/browse';
import { defaultComponentMode, type ComponentMode } from '@/lib/ui/wardrobe/component-mode';
import type { TierItem } from '@/lib/ui/wardrobe/tier-item.types';
import { viewTierOf } from '@/lib/wardrobe/folder-view';
import { folderCrumb } from '@/lib/wardrobe/folders';
import { encodeWardrobeContainer, type WardrobeContainer } from '@/lib/wardrobe/wardrobe-container';
import { WARDROBE_LIST_SORTS, type WardrobeListSort } from '@/lib/wardrobe/wear-display';

import { BROWSER_SLOTS, FolderBrowserShell, type BrowserFolderFiling, type BrowserToggles } from '../item-browser/folder-browser-shell';
import { folderBrowserState, itemFolderHandlers } from '../item-browser/folder-browser-state';
import { FilingChoice, ItemFolderPickerDialog } from '../item-browser/item-folder-picker-dialog';
import { WardrobeComponentModeFieldset } from './component-mode-fieldset';
import { PronounAwareToggle } from './pronoun-aware-toggle';
import { PronounGuidanceScopeDialog } from './pronoun-guidance-scope-dialog';
import {
  injectWardrobeFolderMutations,
  injectWardrobeFolders,
  type PronounGuidanceFilter,
  type WardrobeListData,
} from './wardrobe-data';
import type { WardrobeItemActions } from './wardrobe-item-actions';
import { WardrobeItemRow, type WardrobeRowActions, type WardrobeRowWear } from './wardrobe-item-row';

const KIND_TABS: { kind: WardrobeKindFilter; label: string }[] = [
  { kind: 'items', label: 'Items' },
  { kind: 'outfits', label: 'Outfits' },
];

/**
 * The wardrobe browser: one wardrobe as a small file manager. A search box
 * that looks everywhere, the kind, slot, sort, visibility and pronoun-aware
 * filters, the breadcrumb and folder rows, a character's borrowed wardrobes
 * as rows of their own, select mode for filing several items at once, and the
 * item rows. The port of `WardrobeBrowser`
 * (`components/wardrobe/WardrobeBrowser.tsx`).
 *
 * Folders are the operator's filing (an item's folder is its path under
 * `Wardrobe/`); they never change what a character can wear, and are never
 * merged across tiers.
 *
 * The overlays its row actions open are `qt-wardrobe-item-overlays`, which
 * the caller draws beside it.
 */
@Component({
  selector: 'qt-wardrobe-browser',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FilingChoice,
    FolderBrowserShell,
    ItemFolderPickerDialog,
    PronounAwareToggle,
    PronounGuidanceScopeDialog,
    WardrobeComponentModeFieldset,
    WardrobeItemRow,
    ...BROWSER_SLOTS,
  ],
  host: { class: 'contents' },
  template: `
    <qt-folder-browser-shell
      [state]="state"
      [hasContainer]="container() !== null"
      [loading]="data().loading()"
      testIdPrefix="wardrobe"
      rootLabel="Wardrobe"
      [scrollList]="scrollList()"
      [folderHandlers]="folderHandlers"
      [text]="text"
      [toggles]="toggles()"
      [folderFiling]="filing"
    >
      <ng-container qtBrowserFilters>
        <input
          type="search"
          [value]="titleFilter()"
          (input)="titleFilter.set($any($event.target).value)"
          placeholder="Search wardrobe…"
          class="qt-input qt-input-sm"
          aria-label="Search wardrobe by title"
        />
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div role="tablist" aria-label="Item kind" class="inline-flex gap-1 qt-bg-muted/50 rounded-lg p-1 self-start">
            @for (tab of kindTabs; track tab.kind) {
              <button
                type="button"
                role="tab"
                [attr.aria-selected]="kindFilter() === tab.kind"
                (click)="kindFilter.set(tab.kind)"
                class="qt-segmented-item px-3 py-1 rounded text-xs font-medium transition-colors"
                [class.qt-segmented-item-active]="kindFilter() === tab.kind"
              >{{ tab.label }}</button>
            }
          </div>
          <label class="flex items-center gap-2 qt-text-xs qt-text-secondary">
            Sort
            <select class="qt-select qt-select-sm" aria-label="Sort wardrobe" (change)="listSort.set($any($event.target).value)">
              @for (sort of sorts; track sort.value) {
                <option [value]="sort.value" [selected]="sort.value === listSort()">{{ sort.label }}</option>
              }
            </select>
          </label>
        </div>
        <div class="flex flex-wrap gap-1">
          @for (slot of slotFilters; track slot.slot) {
            <button
              type="button"
              (click)="slotFilter.set(slot.slot)"
              [attr.aria-pressed]="slotFilter() === slot.slot"
              class="qt-button-sm"
              [class]="slotFilter() === slot.slot ? 'qt-button-secondary' : 'qt-button-ghost'"
            >{{ slot.label }}</button>
          }
        </div>
      </ng-container>

      <ng-container qtBrowserTogglesAfter>
        <label class="flex items-center gap-2 qt-text-xs qt-text-secondary">
          <input
            type="checkbox"
            [checked]="neverWornOnly()"
            (change)="neverWornOnly.set($any($event.target).checked)"
            class="qt-checkbox"
          />
          Never worn
        </label>
        @if (guidance(); as filter) {
          <qt-pronoun-aware-toggle [filter]="filter" [items]="data().listItems()" />
        }
      </ng-container>

      <ng-template [qtBrowserItem]="state" let-item>
        <qt-wardrobe-item-row
          [item]="item"
          [allItems]="data().resolutionPool()"
          [canManage]="data().canManage"
          [actions]="rowActions"
          [wear]="wear()"
          [updatingDefault]="actions().updatingDefaultId() === item.id"
          [generatingImageIds]="actions().generatingImageIds()"
          [selection]="rowSelection().get(item.id)"
          [folderCrumb]="searching() && item.folder ? crumb(item.folder) : null"
        />
      </ng-template>

      <ng-container qtBrowserFooter>
        @if (canImportFromImage()) {
          <button
            type="button"
            (click)="importFromImage.emit()"
            class="qt-button-ghost qt-button-sm"
            title="Import wardrobe items from a reference image"
          >Import from image</button>
        }
        @if (canImportFromInstructions()) {
          <button
            type="button"
            (click)="importFromInstructions.emit(openFolder())"
            class="qt-button-ghost qt-button-sm"
            title="Have Aurora design pieces from a written brief"
          >Import from instructions</button>
        }
        @if (canOptimizePrompts()) {
          <button
            type="button"
            (click)="optimizePrompts.emit()"
            class="qt-button-ghost qt-button-sm"
            title="Check every garment's image prompt against its description"
          >Polish portrait cues</button>
        }
        <button
          type="button"
          class="qt-button-primary qt-button-sm"
          [disabled]="!container()"
          (click)="actions().openCreate('single', [], { folder: openFolder() })"
        >+ New Item</button>
      </ng-container>

      @if (filingHome(); as picker) {
        <qt-item-folder-picker-dialog
          #folderPicker
          kind="wardrobe"
          [mode]="picker.mode"
          [items]="picker.items"
          [container]="picker.home"
          [wording]="pickerWording"
          [file]="file"
          (filed)="state.setSelectMode(false)"
          (closed)="closeFolderPicker()"
        >
          @if (picker.legend; as legend) {
            <qt-wardrobe-component-mode-fieldset
              qtFilingChoice
              [mode]="picker.mode"
              [value]="filingComponents() ?? defaultMode(picker.mode)"
              [legend]="legend"
              destination="folder"
              name="wardrobe-folder-components"
              [disabled]="folderPicker.working()"
              (changed)="filingComponents.set($event)"
            />
          }
        </qt-item-folder-picker-dialog>
      }
      @if (actions().guidancePrompt(); as prompt) {
        <qt-pronoun-guidance-scope-dialog [prompt]="prompt" (answered)="actions().answerGuidancePrompt($event)" />
      }
    </qt-folder-browser-shell>
  `,
})
export class WardrobeBrowser {
  readonly container = input.required<WardrobeContainer | null>();
  readonly data = input.required<WardrobeListData>();
  readonly actions = input.required<WardrobeItemActions>();
  readonly showArchived = input.required<boolean>();
  /** Wear controls on each row: only when a character is being dressed. */
  readonly wear = input<WardrobeRowWear>();
  /** Offer Import from image, which reads a photograph against a character. */
  readonly canImportFromImage = input(false);
  readonly canImportFromInstructions = input(false);
  /** Offer the portrait-cue wizard. */
  readonly canOptimizePrompts = input(false);
  /** Cap the list's height (the dialog) instead of letting it grow (a card). */
  readonly scrollList = input(true);
  /** A character's view: the pronoun-aware filter, the caller's, so the composers beside the list share its switch. */
  readonly pronounFilter = input<PronounGuidanceFilter>();

  readonly showArchivedChanged = output<boolean>();
  readonly importFromImage = output<void>();
  /** With the folder to file into: the open one when it is this wardrobe's own, else the root. */
  readonly importFromInstructions = output<string>();
  readonly optimizePrompts = output<void>();

  protected readonly text = {
    noContainer: 'Select a wardrobe to browse.',
    folderEmpty: 'Nothing hangs here yet.',
    noMatch: 'No items match this filter.',
  };
  protected readonly kindTabs = KIND_TABS;
  protected readonly sorts = WARDROBE_LIST_SORTS;
  protected readonly slotFilters = SLOT_FILTERS.map((slot) => ({
    slot,
    label: slot === 'all' ? 'All' : WARDROBE_SLOT_META[slot].label,
  }));
  protected readonly pickerWording = WARDROBE_PICKER_WORDING;
  protected readonly crumb = folderCrumb;
  protected readonly defaultMode = defaultComponentMode;

  // "Show shared" is a filter of what is loaded: a character's list *is* the
  // merge of their own garments with every shared tier above them.
  protected readonly showShared = signal(true);
  protected readonly listSort = signal<WardrobeListSort>('title');
  protected readonly neverWornOnly = signal(false);
  protected readonly slotFilter = signal<SlotFilter>('all');
  protected readonly kindFilter = signal<WardrobeKindFilter>('items');
  protected readonly titleFilter = signal('');
  protected readonly searching = computed(() => this.titleFilter().trim().length > 0);
  private readonly isCharacterScope = computed(() => this.container()?.scope === 'character');
  /** The pronoun-aware filter, where it may narrow the list. */
  protected readonly guidance = computed(() => (this.isCharacterScope() ? this.pronounFilter() : undefined));

  private readonly tree = injectWardrobeFolders(() => this.container());
  private readonly folderOps = injectWardrobeFolderMutations();

  // Pronoun guidance narrows the pool itself, so tier and folder counts agree
  // with the rows beneath them.
  private readonly offered = computed(() => {
    const items = this.data().listItems();
    return this.guidance()?.offer(items) ?? items;
  });
  private readonly filtered = computed(() =>
    filterWardrobeItems(this.offered(), {
      sort: this.listSort(),
      neverWornOnly: this.neverWornOnly(),
      slot: this.slotFilter(),
      kind: this.kindFilter(),
      title: this.titleFilter(),
      ownOnly: this.isCharacterScope() && !this.showShared(),
      canManage: this.data().canManage,
    }),
  );

  protected readonly state = folderBrowserState<TierItem>(() => {
    const container = this.container();
    const { canManage } = this.data();
    const characterView = this.isCharacterScope();
    return {
      containerKey: container ? encodeWardrobeContainer(container) : '',
      items: this.offered(),
      filtered: this.filtered(),
      tree: this.tree.folders(),
      tierOf: (item) => viewTierOf(item, canManage(item), characterView),
      characterView,
      showShared: this.showShared(),
      searching: this.searching(),
    };
  });

  protected readonly folderHandlers = itemFolderHandlers({
    state: this.state,
    ops: () => {
      const container = this.container();
      return container
        ? {
            create: (path) => this.folderOps.createFolder(container, path),
            rename: (path, name) => this.folderOps.renameFolder(container, path, name),
            remove: (path) => this.folderOps.deleteFolder(container, path),
          }
        : null;
    },
    wording: {
      noun: 'item',
      rootPhrase: 'the top of the wardrobe',
      created: (name) => `The folder "${name}" is ready for hanging things in`,
      movedUp: (count) => `Folder removed; ${count} moved up a peg`,
      deleteMessage: (folder) => wardrobeFolderDeleteMessage(folder, this.showArchived()),
    },
    confirm: (options) => this.actions().confirm(options),
    describeError: getErrorMessage,
  });

  protected readonly toggles = computed<BrowserToggles>(() => ({
    archived: { checked: this.showArchived(), onChange: (next) => this.showArchivedChanged.emit(next) },
    shared: this.isCharacterScope()
      ? { checked: this.showShared(), onChange: (next) => this.showShared.set(next) }
      : undefined,
  }));
  protected readonly filing: BrowserFolderFiling<TierItem> = {
    open: (items, mode) => this.actions().openFolderPicker(items, mode),
  };

  protected readonly rowActions: WardrobeRowActions = {
    toggleDefault: (item) => void this.actions().toggleDefault(item),
    toggleArchived: (item) => void this.actions().toggleArchived(item),
    generateImage: (item) => void this.actions().generateImage(item),
    changePronounGuidance: (item, change) => {
      const filter = this.guidance();
      this.actions().requestPronounGuidance(item, change, {
        pool: this.data().resolutionPool(),
        // Only a character's list is narrowed by guidance.
        shows: filter?.applies() ? filter.shows : undefined,
      });
    },
    openImage: (item) => this.actions().openImage(item),
    edit: (item) => this.actions().openEditor(item),
    duplicate: (item) => void this.actions().duplicate(item),
    transfer: (item, mode) => this.actions().openTransfer(item, mode),
    toFolder: (item, mode) => this.actions().openFolderPicker([item], mode),
    remove: (item) => void this.actions().remove(item),
  };

  /** Each row's checkbox, by item id; empty outside select mode. */
  protected readonly rowSelection = computed(() => {
    const rows = new Map<string, { selected: boolean; toggle: () => void }>();
    if (!this.state.selectMode()) return rows;
    const selected = this.state.selectedIds();
    for (const item of this.offered()) {
      rows.set(item.id, { selected: selected.has(item.id), toggle: () => this.state.toggleSelected(item) });
    }
    return rows;
  });

  /** Where a new item is filed: the folder being browsed, in the browser's own tier. */
  protected readonly openFolder = computed(() => (this.state.inOwnTier() ? this.state.currentFolder() : ''));

  // ---- filing items --------------------------------------------------------

  /** What the folder picker is up for, with the wardrobe the items live in. */
  protected readonly filingHome = computed(() => {
    const picker = this.actions().folderPicker();
    const home = picker ? this.actions().addressOf(picker.items[0]) : null;
    if (!picker || !home) return null;
    const outfits = picker.items.filter(isComposite);
    return { ...picker, home, legend: outfits.length > 0 ? outfitComponentsLegend(outfits) : null };
  });
  /** What becomes of an outfit's pieces; null until the operator says. */
  protected readonly filingComponents = signal<ComponentMode | null>(null);

  protected readonly file = (folder: string): Promise<WardrobeItem[]> => {
    const picker = this.filingHome();
    if (!picker) return Promise.resolve([]);
    const ids = picker.items.map((item) => item.id);
    const components = picker.legend ? (this.filingComponents() ?? defaultComponentMode(picker.mode)) : undefined;
    return picker.mode === 'copy'
      ? this.folderOps.copyItems(picker.home, ids, folder, components === 'move' ? undefined : components)
      : this.folderOps.moveItems(picker.home, ids, folder, components);
  };

  protected closeFolderPicker(): void {
    this.filingComponents.set(null);
    this.actions().closeFolderPicker();
  }
}

