import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import type { WardrobeContainer } from '@/lib/wardrobe/wardrobe-container';

import { ItemImageViewer } from '../item-browser/item-image-viewer';
import { WardrobeItemEditor } from './item-editor/item-editor';
import type { WardrobeListData } from './wardrobe-data';
import type { WardrobeItemActions } from './wardrobe-item-actions';
import { WardrobeTransferDialog } from './wardrobe-transfer-dialog';

/**
 * What a browser's row actions open, above it: a row's picture full screen,
 * the item editor and the move / copy dialog. The port of
 * `WardrobeItemOverlays` (`components/wardrobe/WardrobeBrowser.tsx`).
 */
@Component({
  selector: 'qt-wardrobe-item-overlays',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ItemImageViewer, WardrobeItemEditor, WardrobeTransferDialog],
  host: { class: 'contents' },
  template: `
    @if (picture(); as shown) {
      <qt-item-image-viewer
        kind="wardrobe"
        [itemId]="shown.item.id"
        [itemTitle]="shown.item.title"
        [container]="shown.container"
        [fileId]="shown.fileId"
        (closed)="actions().closeImage()"
      />
    }

    @if (editing(); as editor) {
      <qt-wardrobe-item-editor
        [characterId]="characterId()"
        [item]="editor.item"
        [projectId]="data().projectId()"
        [container]="container()"
        [containerLabel]="containerLabel()"
        [initialMode]="editor.mode"
        [initialComponentItemIds]="editor.componentItemIds"
        [autoFocusTitle]="editor.mode === 'bundle'"
        [initialFolder]="editor.folder"
        (closed)="actions().closeEditor()"
        (saved)="finishEditing()"
        (imageChanged)="actions().refresh()"
      />
    }

    @if (transferring(); as transfer) {
      <qt-wardrobe-transfer-dialog
        [mode]="transfer.mode"
        [item]="transfer.item"
        [sourceCharacterId]="characterId()"
        [sourceProjectId]="data().projectId()"
        [source]="transfer.source"
        [excludeDestination]="transfer.home"
        (closed)="actions().closeTransfer()"
        (transferred)="finishTransfer()"
      />
    }
  `,
})
export class WardrobeItemOverlays {
  readonly container = input.required<WardrobeContainer | null>();
  /** Display name of `container`, for the editor's note of where a new item goes. */
  readonly containerLabel = input.required<string>();
  readonly data = input.required<WardrobeListData>();
  readonly actions = input.required<WardrobeItemActions>();

  protected readonly characterId = computed(() => {
    const container = this.container();
    return container?.scope === 'character' ? container.id : null;
  });

  protected readonly picture = computed(() => {
    const view = this.actions().imageView();
    return view?.item.imageFileId ? { ...view, fileId: view.item.imageFileId } : null;
  });

  protected readonly editing = computed(() => {
    const request = this.actions().editor();
    if (!request || !this.container()) return null;
    return request.kind === 'edit'
      ? { item: request.item, mode: undefined, componentItemIds: undefined, folder: '' }
      : {
          item: null,
          mode: request.mode,
          componentItemIds: request.mode === 'bundle' ? request.componentItemIds : undefined,
          folder: request.folder ?? '',
        };
  });

  protected readonly transferring = computed(() => {
    const request = this.actions().transfer();
    const container = this.container();
    if (!request || !container) return null;
    if (container.scope !== 'character') return { ...request, source: container, home: container };
    // Name the item's home whenever it is known: the wardrobe its origin
    // names. Only an item without one falls back to the server's own search
    // through what the character can reach.
    const { item } = request;
    const home = item.origin || item.characterId ? this.actions().addressOf(item) : null;
    return { ...request, source: item.origin ? home : null, home };
  });

  protected finishEditing(): void {
    this.actions().closeEditor();
    void this.actions().refresh();
  }

  protected finishTransfer(): void {
    this.actions().closeTransfer();
    void this.actions().refresh();
  }
}
