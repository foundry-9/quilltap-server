import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  Directive,
  TemplateRef,
  computed,
  contentChild,
  inject,
  input,
} from '@angular/core';

import { OWN_TIER, type FolderRowView } from '@/lib/folder-browser/view';

import type { BrowserItem, FolderBrowserState, ItemFolderHandlers } from './folder-browser-state';
import type { MenuEntryLike } from './item-action-menu';
import { ItemFolderBar, NewFolderInput } from './item-folder-bar';
import { ItemFolderRow } from './item-folder-row';
import { ItemSelectBar } from './item-select-bar';
import { ItemTierRow } from './item-tier-row';

/** A labelled checkbox in the toggles row. */
export interface BrowserToggle {
  checked: boolean;
  onChange: (next: boolean) => void;
}

/** The toggles row's shared pair. A browser's own toggles are content marked `qtBrowserTogglesBefore` / `After`. */
export interface BrowserToggles {
  /** *Show archived*: re-reads with archived rows rather than filtering. */
  archived?: BrowserToggle;
  /**
   * *Show shared*: a character's merged view only. Turning it off from
   * inside a borrowed tier goes back to the character's own root.
   */
  shared?: BrowserToggle;
}

/** The select bar's *Move to folder…* / *Copy to folder…* pair. */
export interface BrowserFolderFiling<T> {
  open: (items: T[], mode: 'move' | 'copy') => void;
  /** Why the selection cannot be copied, or undefined when it can. */
  copyBlocked?: (items: T[]) => string | undefined;
}

/**
 * How one item is drawn. Given the browser's state, so the template's variable
 * has the item's type.
 *
 * The list spaces its direct children, so a row's component is a block
 * (`host: { class: 'block' }`), never `contents`.
 *
 * @example
 * <ng-template [qtBrowserItem]="state" let-item><!-- the row --></ng-template>
 */
@Directive({ selector: 'ng-template[qtBrowserItem]' })
export class BrowserItemTemplate<T extends BrowserItem> {
  readonly state = input.required<FolderBrowserState<T>>({ alias: 'qtBrowserItem' });
  readonly template = inject<TemplateRef<{ $implicit: T }>>(TemplateRef);

  static ngTemplateContextGuard<T extends BrowserItem>(
    _directive: BrowserItemTemplate<T>,
    _context: unknown,
  ): _context is { $implicit: T } {
    return true;
  }
}

/** Marks the search box and filters above the folder bar: `<ng-container qtBrowserFilters>`. */
@Directive({ selector: '[qtBrowserFilters]' })
export class BrowserFilters {}

/** Marks toggles before the shared ones (the Inventory's *Equipped only*). */
@Directive({ selector: '[qtBrowserTogglesBefore]' })
export class BrowserTogglesBefore {}

/** Marks toggles after the shared ones (the wardrobe's *Never worn*, pronoun filter). */
@Directive({ selector: '[qtBrowserTogglesAfter]' })
export class BrowserTogglesAfter {}

/** Marks the select bar's other filing buttons. */
@Directive({ selector: '[qtBrowserSelectActions]' })
export class BrowserSelectActions {}

/** Marks the sticky footer's create buttons. */
@Directive({ selector: '[qtBrowserFooter]' })
export class BrowserFooter {}

/** What a browser offers for its folders: New folder, Rename, Delete, and Select for what is in them. */
export interface FolderControls {
  make: boolean;
  rename: boolean;
  remove: boolean;
  select: boolean;
}

/** The slot markers a browser imports together. */
export const BROWSER_SLOTS = [
  BrowserItemTemplate,
  BrowserFilters,
  BrowserTogglesBefore,
  BrowserTogglesAfter,
  BrowserSelectActions,
  BrowserFooter,
] as const;

/**
 * The layout every folder-of-items browser shares: the browser's own filter strip,
 * the folder bar (breadcrumb, New folder, Select) and the inline new-folder input,
 * then the list (folder rows, a character's borrowed tier rows, the empty and
 * no-match states, the item rows), the select bar with the browser's filing
 * buttons, and the sticky footer of create buttons.
 *
 * The state is `folderBrowserState`'s and the folder writes
 * `itemFolderHandlers`'; this component only lays them out. The slots:
 * `<ng-container qtBrowserFilters>`, `qtBrowserTogglesBefore`,
 * `qtBrowserTogglesAfter`, `qtBrowserSelectActions` and `qtBrowserFooter`; an
 * item is `<ng-template [qtBrowserItem]="state" let-item>`; anything else (the
 * dialogs a browser mounts) is the content.
 *
 * @example
 * <qt-folder-browser-shell [state]="state" [hasContainer]="true" [loading]="loading()" testIdPrefix="documents"
 *   rootLabel="Store" countNoun="file" [text]="text" [folderHandlers]="handlers" [layout]="layout()">
 *   <ng-container qtBrowserFilters><!-- a search box --></ng-container>
 *   <ng-template [qtBrowserItem]="state" let-entry><!-- the row, or a tile --></ng-template>
 *   <ng-container qtBrowserFooter><!-- create buttons --></ng-container>
 * </qt-folder-browser-shell>
 */
@Component({
  selector: 'qt-folder-browser-shell',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ItemFolderBar, ItemFolderRow, ItemSelectBar, ItemTierRow, NewFolderInput, NgTemplateOutlet],
  host: { class: 'contents' },
  template: `
    @let browser = state();

    <ng-template #folderNodes>
      @for (row of folders(); track row.view.path) {
        <qt-item-folder-row
          [row]="row.view"
          [renamable]="controls().rename"
          [deletable]="controls().remove"
          [rename]="row.rename"
          [extraEntries]="row.extraEntries"
          [testId]="testIdPrefix() + '-folder-row'"
          [countNoun]="countNoun()"
          [tile]="layout() === 'grid'"
          (opened)="browser.navigate(browser.currentTier(), row.view.path)"
          (deleteChosen)="folderHandlers().deleteFolder(row.view.path)"
        />
      }
    </ng-template>
    <ng-template #tierNodes>
      @for (row of browser.sharedTierRows(); track row.key) {
        <qt-item-tier-row
          [class.col-span-full]="layout() === 'grid'"
          [label]="row.label"
          [scope]="row.scope"
          [itemCount]="row.itemCount"
          [testId]="testIdPrefix() + '-tier-row'"
          [countNoun]="countNoun()"
          (opened)="browser.navigate(row.key, '')"
        />
      }
    </ng-template>
    <ng-template #itemNodes>
      @for (item of items(); track item.id) {
        <ng-container [ngTemplateOutlet]="itemTemplate().template" [ngTemplateOutletContext]="{ $implicit: item }" />
      }
    </ng-template>

    <section class="flex flex-col min-h-0 relative">
      <div class="flex flex-col gap-2 mb-2">
        <ng-content select="[qtBrowserFilters]" />
        @if (showToggles()) {
          <div class="flex flex-wrap items-center gap-x-4 gap-y-1">
            <ng-content select="[qtBrowserTogglesBefore]" />
            @if (toggles()?.archived; as archived) {
              <label class="flex items-center gap-2 qt-text-xs qt-text-secondary">
                <input
                  type="checkbox"
                  [checked]="archived.checked"
                  (change)="archived.onChange($any($event.target).checked)"
                  class="qt-checkbox"
                />
                Show archived
              </label>
            }
            @if (toggles()?.shared; as shared) {
              <label class="flex items-center gap-2 qt-text-xs qt-text-secondary">
                <input
                  type="checkbox"
                  [checked]="shared.checked"
                  (change)="setShared(shared, $any($event.target).checked)"
                  class="qt-checkbox"
                />
                Show shared
              </label>
            }
            <ng-content select="[qtBrowserTogglesAfter]" />
          </div>
        }
        @if (hasContainer()) {
          <qt-item-folder-bar
            [rootLabel]="rootLabel()"
            [navLabel]="rootLabel() + ' folders'"
            [searching]="browser.searching()"
            [tierLabel]="browser.inOwnTier() ? null : browser.currentTierLabel()"
            [currentFolder]="browser.currentFolder()"
            [canMakeFolder]="controls().make"
            [selectable]="controls().select"
            [newFolderOpen]="browser.newFolder.open()"
            [selectMode]="browser.selectMode()"
            [testId]="testIdPrefix() + '-folder-bar'"
            (rootChosen)="browser.navigate(ownTier, '')"
            (tierChosen)="browser.navigate(browser.currentTier(), '')"
            (folderChosen)="browser.navigate(browser.currentTier(), $event)"
            (newFolderChosen)="browser.newFolder.setName('')"
            (selectToggled)="browser.setSelectMode(!browser.selectMode())"
          />
        }
        @if (browser.newFolder.open() && controls().make && !browser.searching()) {
          <qt-new-folder-input
            [name]="browser.newFolder.name()"
            (nameChanged)="browser.newFolder.setName($event)"
            (submitted)="folderHandlers().submitNewFolder()"
            (cancelled)="browser.newFolder.close()"
          />
        }
      </div>

      <div class="flex-1 space-y-1 pb-12" [class]="scrollList() ? 'overflow-y-auto max-h-[55cqh]' : ''">
        @if (!hasContainer()) {
          <div class="text-sm qt-text-secondary px-3 py-4">{{ text().noContainer }}</div>
        } @else if (loading()) {
          <div class="text-sm qt-text-secondary px-3 py-4">Loading…</div>
        } @else {
          @if (layout() === 'grid') {
            @if (folders().length > 0 || browser.sharedTierRows().length > 0 || items().length > 0) {
              <div
                class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3"
                [attr.data-testid]="testIdPrefix() + '-grid'"
              >
                <ng-container [ngTemplateOutlet]="folderNodes" />
                <ng-container [ngTemplateOutlet]="tierNodes" />
                <ng-container [ngTemplateOutlet]="itemNodes" />
              </div>
            }
          } @else {
            <ng-container [ngTemplateOutlet]="folderNodes" />
            <ng-container [ngTemplateOutlet]="tierNodes" />
            <ng-container [ngTemplateOutlet]="itemNodes" />
          }
          @if (emptyText() !== null) {
            <div class="text-sm qt-text-secondary px-3 py-4">{{ emptyText() }}</div>
          }
          @if (browser.selectMode()) {
            <qt-item-select-bar
              [count]="browser.selectedIds().size"
              [sticky]="scrollList()"
              [testId]="testIdPrefix() + '-select-bar'"
              (cancelled)="browser.setSelectMode(false)"
            >
              @if (folderFiling(); as filing) {
                <button
                  type="button"
                  class="qt-button-secondary qt-button-sm"
                  [disabled]="browser.selectedItems().length === 0"
                  (click)="filing.open(browser.selectedItems(), 'move')"
                >Move to folder…</button>
                <button
                  type="button"
                  class="qt-button-secondary qt-button-sm"
                  [disabled]="browser.selectedItems().length === 0 || copyBlocked() !== undefined"
                  [attr.title]="copyBlocked() ?? null"
                  (click)="filing.open(browser.selectedItems(), 'copy')"
                >Copy to folder…</button>
              }
              <ng-content select="[qtBrowserSelectActions]" />
            </qt-item-select-bar>
          }
        }
      </div>

      <div
        class="sticky bottom-0 -mx-1 px-1 pt-2 pb-1 qt-bg-default border-t qt-border-default flex flex-wrap items-center gap-2 justify-end"
      >
        <ng-content select="[qtBrowserFooter]" />
      </div>

      <ng-content />
    </section>
  `,
})
export class FolderBrowserShell<T extends BrowserItem> {
  readonly state = input.required<FolderBrowserState<T>>();
  /** False while no container is chosen. */
  readonly hasContainer = input.required<boolean>();
  readonly loading = input.required<boolean>();
  /** Prefix of every `data-testid`, e.g. `wardrobe` gives `wardrobe-folder-row`. */
  readonly testIdPrefix = input.required<string>();
  /** The root crumb, e.g. `Wardrobe`. */
  readonly rootLabel = input.required<string>();
  /** The noun folder and tier rows count, e.g. `item`. */
  readonly countNoun = input('item');
  readonly text = input.required<{ noContainer: string; folderEmpty: string; noMatch: string }>();
  /** The shared toggles after the filters. */
  readonly toggles = input<BrowserToggles>();
  /** The select bar's folder-filing pair, ahead of `qtBrowserSelectActions`. */
  readonly folderFiling = input<BrowserFolderFiling<T>>();
  /** Folder handlers from `itemFolderHandlers`. */
  readonly folderHandlers = input.required<ItemFolderHandlers>();
  /** More ⋮ entries on a folder row (Move to…, Copy to…). */
  readonly folderEntries = input<(row: FolderRowView) => readonly MenuEntryLike[]>();
  /**
   * What can be done with the folders here, all of it or each by itself (an archived
   * character's vault gives up a folder and takes none). Defaults to all, and the
   * state's `managed` goes first.
   */
  readonly manageFolders = input<boolean | FolderControls>();
  /** Cap the list's height (a dialog) instead of letting it grow (a card). */
  readonly scrollList = input(true);
  /**
   * `list` (default) stacks folder and item rows; `grid` lays folders and
   * items out as square tiles (a picture view). In `grid`, the item template
   * draws a tile.
   */
  readonly layout = input<'list' | 'grid'>('list');

  protected readonly itemTemplate = contentChild.required<BrowserItemTemplate<T>>(BrowserItemTemplate);
  private readonly togglesBefore = contentChild(BrowserTogglesBefore);
  private readonly togglesAfter = contentChild(BrowserTogglesAfter);

  protected readonly ownTier = OWN_TIER;
  protected readonly showToggles = computed(
    () => this.toggles() !== undefined || !!this.togglesBefore() || !!this.togglesAfter(),
  );
  protected readonly controls = computed((): FolderControls => {
    const manage = this.state().managed() && (this.manageFolders() ?? true);
    return typeof manage === 'boolean' ? { make: manage, rename: manage, remove: manage, select: manage } : manage;
  });
  protected readonly copyBlocked = computed(() => this.folderFiling()?.copyBlocked?.(this.state().selectedItems()));
  protected readonly folders = computed(() => {
    const handlers = this.folderHandlers();
    // Where nothing may be done with the folders, their rows have no menu at all.
    const entriesFor = Object.values(this.controls()).some(Boolean) ? this.folderEntries() : undefined;
    return this.state()
      .folderRows()
      .map((view) => ({
        view,
        rename: (name: string) => handlers.renameFolder(view.path, name),
        extraEntries: entriesFor?.(view),
      }));
  });
  /** The line in place of the items when there are none to show; null when there are. */
  protected readonly emptyText = computed(() => {
    const state = this.state();
    if (state.folderIsEmpty()) return this.text().folderEmpty;
    const nothing =
      state.visible().length === 0 && state.folderRows().length === 0 && state.sharedTierRows().length === 0;
    return nothing ? this.text().noMatch : null;
  });
  protected readonly items = computed(() => (this.emptyText() === null ? this.state().visible() : []));

  protected setShared(shared: BrowserToggle, checked: boolean): void {
    const inOwnTier = this.state().inOwnTier();
    shared.onChange(checked);
    if (!checked && !inOwnTier) this.state().navigate(OWN_TIER, '');
  }
}
