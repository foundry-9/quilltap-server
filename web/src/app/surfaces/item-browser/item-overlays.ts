import { computed, signal, type Signal } from '@angular/core';

import type { WardrobeContainer } from '@/lib/wardrobe/wardrobe-container';

export type FilingMode = 'move' | 'copy';

/** The folder picker: file the items themselves, or copies of them. */
export interface FolderPickerRequest<T> {
  items: T[];
  mode: FilingMode;
}

/** The cross-tier move / copy dialog. */
export interface TransferRequest<T> {
  item: T;
  mode: FilingMode;
}

/** A row's current picture on show, addressed through the tier it lives in. */
export interface ImageViewRequest<T> {
  item: T;
  container: WardrobeContainer;
}

export interface ItemOverlays<T, E> {
  readonly editor: Signal<E | null>;
  openEditorWith: (request: E) => void;
  closeEditor: () => void;
  readonly folderPicker: Signal<FolderPickerRequest<T> | null>;
  /** Open the picker; an empty selection opens nothing. */
  openFolderPicker: (items: T[], mode?: FilingMode) => void;
  closeFolderPicker: () => void;
  readonly transfer: Signal<TransferRequest<T> | null>;
  openTransfer: (item: T, mode: FilingMode) => void;
  closeTransfer: () => void;
  readonly imageView: Signal<ImageViewRequest<T> | null>;
  openImageView: (request: ImageViewRequest<T>) => void;
  closeImage: () => void;
  /** True while any overlay (these, or the kind's `extraOpen`) is up. */
  readonly overlayOpen: Signal<boolean>;
}

/**
 * The overlays a tiered item browser's row actions open: the item editor, the
 * move/copy-to-folder picker, the cross-tier transfer and a row's picture full
 * screen. The port of `useItemOverlays`
 * (`components/item-browser/useItemOverlays.ts`).
 *
 * Every overlay lives here so `overlayOpen` sees it: the hosting dialog would
 * otherwise take a click inside one for a click outside the dialog and close
 * both (bug 229). A kind with more overlays (the Inventory's instantiate
 * picker, the Atlas's lore wizard) passes them as `extraOpen`.
 */
export function itemOverlays<T, E>(extraOpen: () => boolean = () => false): ItemOverlays<T, E> {
  const editor = signal<E | null>(null);
  const folderPicker = signal<FolderPickerRequest<T> | null>(null);
  const transfer = signal<TransferRequest<T> | null>(null);
  const imageView = signal<ImageViewRequest<T> | null>(null);
  return {
    editor: editor.asReadonly(),
    openEditorWith: (request) => editor.set(request),
    closeEditor: () => editor.set(null),
    folderPicker: folderPicker.asReadonly(),
    openFolderPicker: (items, mode = 'move') => {
      if (items.length > 0) folderPicker.set({ items, mode });
    },
    closeFolderPicker: () => folderPicker.set(null),
    transfer: transfer.asReadonly(),
    openTransfer: (item, mode) => transfer.set({ item, mode }),
    closeTransfer: () => transfer.set(null),
    imageView: imageView.asReadonly(),
    openImageView: (request) => imageView.set(request),
    closeImage: () => imageView.set(null),
    overlayOpen: computed(
      () =>
        extraOpen() ||
        editor() !== null ||
        folderPicker() !== null ||
        transfer() !== null ||
        imageView() !== null,
    ),
  };
}
