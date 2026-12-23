import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';

import { containerOfDisguiseOrigin, type DisguiseContainer } from '@/lib/disguises/container';
import { itemContainerForContext, type DisguisesDialogContext } from '@/lib/folder-browser/item-dialog-contexts';

import { ITEM_CONTROL_SLOTS, ItemControlShell, itemControlState } from '../item-browser/item-control-shell';
import { injectItemDialog } from '../item-browser/item-dialog';
import { ItemImageViewer } from '../item-browser/item-image-viewer';
import { ITEM_PICTURE_FRAME } from '../item-browser/item-picture-frame';
import { CopyFromCharacterDialog } from './copy-from-character-dialog';
import { disguiseActions } from './disguise-actions';
import { DisguiseEditor } from './disguise-editor';
import { DisguiseTransferDialog } from './disguise-transfer-dialog';
import { DisguisesBrowser } from './disguises-browser';
import { injectDisguiseList } from './disguises-data';

/**
 * The operator's library of false faces, whatever frames it: the window-level
 * dialog or a card pinned to one shelf. The port of
 * `DisguisesControlDialogInner` (`components/disguises/disguises-control-dialog.tsx`).
 *
 * A container select covers every shelf a disguise can hang on; below it is
 * the Disguises browser for that shelf. It is browse-and-edit only: putting a
 * disguise on is the Salon's business, and no character can read a word of
 * what is kept here.
 */
@Component({
  selector: 'qt-disguises-control',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CopyFromCharacterDialog,
    DisguiseEditor,
    DisguiseTransferDialog,
    DisguisesBrowser,
    ItemControlShell,
    ItemImageViewer,
    ...ITEM_CONTROL_SLOTS,
  ],
  providers: [ITEM_PICTURE_FRAME],
  host: { class: 'contents' },
  template: `
    <qt-item-control-shell
      kind="disguises"
      [state]="state"
      [asTab]="asTab()"
      [fixedContainer]="fixedContainer()"
      [overlayOpen]="actions.overlayOpen()"
      (closed)="closed.emit()"
    >
      <qt-disguises-browser
        [container]="state.container()"
        [disguises]="list.disguises()"
        [loading]="list.loading()"
        [actions]="actions"
        [showArchived]="showArchived()"
        (showArchivedChanged)="showArchived.set($event)"
        [scrollList]="!fixedContainer()"
      />

      <ng-container qtItemControlOverlays>
        <!-- A row's portrait, full screen: above the dialog and the editor. -->
        @if (portrait(); as shown) {
          <qt-item-image-viewer
            kind="disguises"
            [itemId]="shown.disguise.id"
            [itemTitle]="shown.disguise.name"
            [container]="shown.container"
            [fileId]="shown.fileId"
            (closed)="actions.closeImage()"
          />
        }
        @if (editing(); as editor) {
          <qt-disguise-editor
            [container]="editor.container"
            [containerLabel]="state.containerLabel()"
            [disguise]="editor.disguise"
            [initialFolder]="editor.folder"
            [mutations]="actions.mutations"
            (closed)="actions.closeEditor()"
            (saved)="actions.closeEditor()"
          />
        }
        @if (state.container(); as container) {
          @if (actions.copyFromCharacter(); as copying) {
            <qt-copy-from-character-dialog
              [container]="container"
              [containerLabel]="state.containerLabel()"
              [folder]="copying.folder"
              [characters]="state.catalogue().characters"
              [mutations]="actions.mutations"
              (closed)="actions.closeCopyFromCharacter()"
              (copied)="actions.openCopied($event)"
            />
          }
          @if (actions.transfer(); as transfer) {
            <qt-disguise-transfer-dialog
              [disguise]="transfer.item"
              [mode]="transfer.mode"
              [from]="actions.addressOf(transfer.item)"
              [catalogue]="state.catalogue()"
              [mutations]="actions.mutations"
              (closed)="actions.closeTransfer()"
            />
          }
        }
      </ng-container>
    </qt-item-control-shell>`,
})
export class DisguisesControl {
  readonly initialContainer = input.required<DisguiseContainer>();
  readonly asTab = input(false);
  /** Hide the container select (a card shows one shelf). */
  readonly fixedContainer = input(false);

  readonly closed = output<void>();

  protected readonly state = itemControlState('disguises', () => this.initialContainer());
  protected readonly showArchived = signal(false);
  protected readonly list = injectDisguiseList(this.state.container, () => ({ includeArchived: this.showArchived() }));
  protected readonly actions = disguiseActions({
    container: this.state.container,
    requestConfirmation: this.state.requestConfirmation,
  });

  protected readonly portrait = computed(() => {
    const view = this.actions.imageView();
    return view?.item.imageFileId ? { disguise: view.item, container: view.container, fileId: view.item.imageFileId } : null;
  });

  /** What the editor is open on, and the shelf it saves to. */
  protected readonly editing = computed(() => {
    const editor = this.actions.editor();
    const container = this.state.container();
    if (!editor || !container) return null;
    return editor.kind === 'edit'
      ? { disguise: editor.disguise, container: containerOfDisguiseOrigin(editor.disguise.origin, container), folder: '' }
      : { disguise: null, container, folder: editor.folder };
  });
}

/**
 * The window-level dialog: draws the Disguises only while `DisguisesDialog` is
 * open, afresh for each thing it is opened on. The port of
 * `DisguisesControlDialog`. The service mounts it.
 */
@Component({
  selector: 'qt-disguises-control-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DisguisesControl],
  host: { class: 'contents' },
  template: `
    @if (dialog.isOpen()) {
      @for (key of [openedOn()]; track key) {
        <qt-disguises-control [initialContainer]="initialContainer()" (closed)="dialog.close()" />
      }
    }
  `,
})
export class DisguisesControlDialog {
  protected readonly dialog = injectItemDialog<DisguisesDialogContext>();
  protected readonly initialContainer = computed(() => itemContainerForContext(this.dialog.context()));
  protected readonly openedOn = computed(() => {
    const context = this.dialog.context();
    return [context?.characterId, context?.chatId, context?.projectId, context?.groupId].map((id) => id ?? '').join('|');
  });
}

/** The Disguises pinned to one shelf, for a card (Prospero's project page). The port of `DisguisesPanel`. */
@Component({
  selector: 'qt-disguises-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DisguisesControl],
  host: { class: 'contents' },
  template: `<qt-disguises-control [asTab]="true" [fixedContainer]="true" [initialContainer]="container()" />`,
})
export class DisguisesPanel {
  readonly container = input.required<DisguiseContainer>();
}
