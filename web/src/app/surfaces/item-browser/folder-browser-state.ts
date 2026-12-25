/**
 * The state every folder-of-items browser keeps (the wardrobe's, the
 * Inventory's, the Library's), stated once: where in the tree the browser is (a
 * tier, meaning the container's own items or one borrowed tier, and a folder
 * within it), select mode and its selection, the inline new-folder draft, and
 * what the view shows there (`lib/folder-browser/view`).
 *
 * Each piece of view state remembers the container (or view) it was set in
 * and reads as its starting value anywhere else, so a new container opens at
 * its root with nothing selected, and leaving a folder or toggling search
 * drops the selection, without an effect to reset them.
 *
 * `itemFolderHandlers` is the other half: New folder / Rename / Delete over
 * an `ItemFolderOps` port, with the toasts and the delete confirmation worded
 * by the caller.
 */

import { computed, inject, signal, untracked, type Signal } from '@angular/core';

import { folderDeleteMessage, type ItemFolderOps, type ItemFolderWording } from '@/lib/folder-browser/folder-ops';
import {
  OWN_TIER,
  childFolderRows,
  pluralize,
  tierLabel,
  tierRows,
  type BrowserViewItem,
  type FolderRowView,
  type TierRowView,
} from '@/lib/folder-browser/view';
import { isSameFolder, isUnderFolder, joinFolder, parentFolder } from '@/lib/mount-index/item-folders';
import type { ConfirmFn } from '@/lib/ui/confirm';

import { ToastService } from '../../ui/toast.service';

export type { ItemFolderOps, ItemFolderWording } from '@/lib/folder-browser/folder-ops';

/** The least a browsed item is. */
export type BrowserItem = BrowserViewItem & { id: string };

export interface FolderBrowserStateOptions<T extends BrowserItem> {
  /** The browsed container's key; `''` when none is chosen. */
  containerKey: string;
  /** Every item in the view's pool, filters aside: what counts are judged by. */
  items: readonly T[];
  /** The items the browser's own filters let through, in display order. */
  filtered: readonly T[];
  /** The own tier's server folder tree (empty folders included). */
  tree: ReadonlyArray<{ path: string; itemCount: number }>;
  /** The view tier an item sits in: `OWN_TIER`, or a borrowed tier's key. */
  tierOf: (item: T) => string;
  /** A character's merged view offers borrowed tiers as tier rows. */
  characterView: boolean;
  /** "Show shared": off, a borrowed tier reads as the own tier's root. */
  showShared: boolean;
  /** A search is active: it looks everywhere and folder rows step aside. */
  searching: boolean;
}

export interface FolderBrowserState<T extends BrowserItem> {
  /** A search is active (echoed from the options). */
  readonly searching: Signal<boolean>;
  readonly currentTier: Signal<string>;
  readonly currentFolder: Signal<string>;
  readonly inOwnTier: Signal<boolean>;
  /** Folders are managed only in the container being browsed, never a borrowed tier. */
  readonly managed: Signal<boolean>;
  navigate: (tier: string, folder: string) => void;
  /** The label of the borrowed tier being browsed; null in the own tier. */
  readonly currentTierLabel: Signal<string | null>;

  readonly selectMode: Signal<boolean>;
  /** Turn select mode on or off; either way the selection empties. */
  setSelectMode: (on: boolean) => void;
  readonly selectedIds: Signal<ReadonlySet<string>>;
  readonly selectedItems: Signal<T[]>;
  toggleSelected: (item: T) => void;
  clearSelection: () => void;

  readonly newFolder: {
    readonly open: Signal<boolean>;
    readonly name: Signal<string>;
    /** Sets the draft's name; the first call opens the draft. */
    setName: (name: string) => void;
    close: () => void;
  };

  /** Everything in the tier being browsed, filters aside. */
  readonly tierItems: Signal<T[]>;
  readonly folderRows: Signal<FolderRowView[]>;
  readonly sharedTierRows: Signal<TierRowView[]>;
  readonly visible: Signal<T[]>;
  /** Nothing at all in this folder (as opposed to nothing matching the filters). */
  readonly folderIsEmpty: Signal<boolean>;
}

const EMPTY_SELECTION: ReadonlySet<string> = new Set();

/**
 * A browser's state. `options` is a function, so the signals it reads are
 * followed; it needs no injection context.
 *
 * @example
 * protected readonly state = folderBrowserState(() => ({
 *   containerKey: this.key(), items: this.items(), filtered: this.filtered(), tree: this.tree(),
 *   tierOf: () => OWN_TIER, characterView: false, showShared: false, searching: this.searching(),
 * }));
 */
export function folderBrowserState<T extends BrowserItem>(
  options: () => FolderBrowserStateOptions<T>,
): FolderBrowserState<T> {
  const current = computed(options);
  const containerKey = computed(() => current().containerKey);
  const items = computed(() => current().items);
  const tierOf = computed(() => current().tierOf);
  const showShared = computed(() => current().showShared);
  const searching = computed(() => current().searching);

  // Nothing is read while the state is made: `options` may read a component's
  // required inputs, which have no value yet. A key that is not the current
  // container's reads as the root with nothing selected, so '' will do.
  const view = signal({ key: '', tier: OWN_TIER, folder: '' });
  const selectModeState = signal({ key: '', on: false });
  const newFolderState = signal({ key: '', name: '' });

  // Hiding shared tiers while inside one reads as the container's root.
  const viewIsCurrent = computed(() => view().key === containerKey() && (showShared() || view().tier === OWN_TIER));
  const currentTier = computed(() => (viewIsCurrent() ? view().tier : OWN_TIER));
  const currentFolder = computed(() => (viewIsCurrent() ? view().folder : ''));
  const inOwnTier = computed(() => currentTier() === OWN_TIER);
  const managed = computed(() => inOwnTier() && containerKey() !== '');
  const navigate = (tier: string, folder: string) => view.set({ key: untracked(containerKey), tier, folder });

  const viewKey = computed(() => `${containerKey()}|${currentTier()}|${currentFolder()}|${searching()}`);
  const selection = signal<{ key: string; ids: ReadonlySet<string> }>({ key: '', ids: EMPTY_SELECTION });
  const selectedIds = computed(() => (selection().key === viewKey() ? selection().ids : EMPTY_SELECTION));
  const clearSelection = () => selection.set({ key: untracked(viewKey), ids: EMPTY_SELECTION });
  const selectMode = computed(() => selectModeState().key === containerKey() && selectModeState().on);
  const setSelectMode = (on: boolean) => {
    selectModeState.set({ key: untracked(containerKey), on });
    clearSelection();
  };
  const toggleSelected = (item: T) => {
    const next = new Set(untracked(selectedIds));
    if (next.has(item.id)) next.delete(item.id);
    else next.add(item.id);
    selection.set({ key: untracked(viewKey), ids: next });
  };
  const selectedItems = computed(() => items().filter((item) => selectedIds().has(item.id)));

  const newFolderOpen = computed(() => newFolderState().key === viewKey());
  const newFolder = {
    open: newFolderOpen,
    name: computed(() => (newFolderOpen() ? newFolderState().name : '')),
    setName: (name: string) => newFolderState.set({ key: untracked(viewKey), name }),
    close: () => newFolderState.set({ key: '', name: '' }),
  };

  const tierItems = computed(() => items().filter((item) => tierOf()(item) === currentTier()));
  const folderRows = computed(() =>
    searching() ? [] : childFolderRows(currentFolder(), tierItems(), managed() ? current().tree : []),
  );
  const sharedTierRows = computed(() =>
    current().characterView && inOwnTier() && !searching() && currentFolder() === '' && showShared()
      ? tierRows(items(), tierOf())
      : [],
  );
  const visible = computed(() =>
    searching()
      ? [...current().filtered]
      : current().filtered.filter(
          (item) => tierOf()(item) === currentTier() && isSameFolder(item.folder ?? '', currentFolder()),
        ),
  );
  const currentTierLabel = computed(() => {
    if (inOwnTier()) return null;
    const sample = items().find((item) => tierOf()(item) === currentTier());
    return sample ? tierLabel(sample.origin) : 'Shared';
  });
  const folderIsEmpty = computed(
    () =>
      !searching() &&
      folderRows().length === 0 &&
      sharedTierRows().length === 0 &&
      !tierItems().some((item) => isSameFolder(item.folder ?? '', currentFolder())),
  );

  return {
    searching,
    currentTier,
    currentFolder,
    inOwnTier,
    managed,
    navigate,
    currentTierLabel,
    selectMode,
    setSelectMode,
    selectedIds,
    selectedItems,
    toggleSelected,
    clearSelection,
    newFolder,
    tierItems,
    folderRows,
    sharedTierRows,
    visible,
    folderIsEmpty,
  };
}

// ---- folder handlers -------------------------------------------------------

export interface ItemFolderHandlersOptions<T extends BrowserItem> {
  state: FolderBrowserState<T>;
  /** The writes; answers null while no container is chosen, and every handler is then a no-op. */
  ops: () => ItemFolderOps | null;
  wording: ItemFolderWording;
  /** How many items a folder holds, for a view that lists only some of them; the listed ones by default. */
  itemsIn?: (path: string) => number;
  /** Asks before a folder goes; the button reads "Remove folder". */
  confirm: ConfirmFn;
  /** A refusal's message for a toast. */
  describeError: (error: unknown, fallback: string) => string;
}

export interface ItemFolderHandlers {
  submitNewFolder: () => Promise<void>;
  /** Resolves false when the rename was refused, and the box stays open. */
  renameFolder: (path: string, name: string) => Promise<boolean>;
  deleteFolder: (path: string) => Promise<void>;
}

/** New folder / Rename / Delete. Call it in an injection context. */
export function itemFolderHandlers<T extends BrowserItem>(options: ItemFolderHandlersOptions<T>): ItemFolderHandlers {
  const { state, wording, confirm, describeError } = options;
  const toasts = inject(ToastService);

  const submitNewFolder = async (): Promise<void> => {
    const name = untracked(state.newFolder.name).trim();
    const ops = untracked(options.ops);
    if (!name || !ops) return;
    try {
      const folder = await ops.create(joinFolder(untracked(state.currentFolder), name));
      toasts.success(wording.created(folder.name));
      state.newFolder.close();
    } catch (error) {
      toasts.error(describeError(error, 'The folder would not be made'));
    }
  };

  const renameFolder = async (path: string, name: string): Promise<boolean> => {
    const ops = untracked(options.ops);
    if (!ops) return false;
    try {
      const folder = await ops.rename(path, name);
      toasts.success(`Renamed to "${folder.name}"`);
      return true;
    } catch (error) {
      toasts.error(describeError(error, 'The folder would not be renamed'));
      return false;
    }
  };

  const deleteFolder = async (path: string): Promise<void> => {
    const ops = untracked(options.ops);
    if (!ops) return;
    // Where the browser was when Delete was chosen, whatever happens while it asks.
    const currentFolder = untracked(state.currentFolder);
    const currentTier = untracked(state.currentTier);
    const parent = parentFolder(path);
    const count = untracked(() =>
      options.itemsIn
        ? options.itemsIn(path)
        : state.tierItems().filter((item) => isUnderFolder(item.folder ?? '', path)).length,
    );
    const body = folderDeleteMessage(wording, path, parent, count);
    if (!(await confirm({ body, confirmLabel: 'Remove folder', tone: 'danger' }))) return;
    try {
      const result = await ops.remove(path);
      if (!result) return;
      toasts.success(
        result.movedItems > 0 ? wording.movedUp(pluralize(result.movedItems, wording.noun)) : 'Folder removed',
      );
      if (isUnderFolder(currentFolder, path)) state.navigate(currentTier, parent);
    } catch (error) {
      toasts.error(describeError(error, 'The folder would not be removed'));
    }
  };

  return { submitNewFolder, renameFolder, deleteFolder };
}
