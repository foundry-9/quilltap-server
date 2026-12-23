import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import { containerOfAtlasOrigin, type AtlasContainer } from '@/lib/atlas/container';
import { itemContainerForContext, type AtlasDialogContext } from '@/lib/folder-browser/item-dialog-contexts';
import { queryKeys } from '@/lib/query/keys';
import type { AtlasTabPayload } from '@/lib/workspace/types';

import { WorkspaceTabRef, onTabActivated } from '../../workspace/workspace-tab';
import { ITEM_CONTROL_SLOTS, ItemControlShell, itemControlState } from '../item-browser/item-control-shell';
import { injectItemDialog } from '../item-browser/item-dialog';
import { ItemImageViewer } from '../item-browser/item-image-viewer';
import { ITEM_PICTURE_FRAME } from '../item-browser/item-picture-frame';
import { AtlasBrowser } from './atlas-browser';
import { injectAtlasList } from './atlas-data';
import { atlasEntryActions } from './atlas-entry-actions';
import { AtlasEntryEditor } from './atlas-entry-editor';
import { AtlasLoreWizard } from './atlas-lore-wizard';
import { AtlasLorebookImportDialog } from './atlas-lorebook-import-dialog';
import { AtlasTransferDialog } from './atlas-transfer-dialog';

/**
 * The Atlas, the operator's register of the named things of a story that are
 * not characters, whatever frames it: the window-level dialog, the workspace
 * tab or a card pinned to one tier. The port of `AtlasControlDialogInner`
 * (`components/atlas/atlas-control-dialog.tsx`).
 *
 * A container select covers every tier an entry can live in; below it is the
 * Atlas browser for that tier. It is browse-and-edit only: nothing here is
 * chat-scoped, and characters have no tools for it.
 */
@Component({
  selector: 'qt-atlas-control',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AtlasBrowser,
    AtlasEntryEditor,
    AtlasLoreWizard,
    AtlasLorebookImportDialog,
    AtlasTransferDialog,
    ItemControlShell,
    ItemImageViewer,
    ...ITEM_CONTROL_SLOTS,
  ],
  providers: [ITEM_PICTURE_FRAME],
  host: { class: 'contents' },
  template: `
    <qt-item-control-shell
      kind="atlas"
      [state]="state"
      [asTab]="asTab()"
      [fixedContainer]="fixedContainer()"
      [overlayOpen]="actions.overlayOpen()"
      (closed)="closed.emit()"
    >
      <qt-atlas-browser
        [container]="state.container()"
        [entries]="list.entries()"
        [loading]="list.loading()"
        [actions]="actions"
        [showArchived]="showArchived()"
        (showArchivedChanged)="showArchived.set($event)"
        [scrollList]="!fixedContainer()"
      />

      <ng-container qtItemControlOverlays>
        <!-- A row's picture, full screen: above the dialog and the editor. -->
        @if (picture(); as shown) {
          <qt-item-image-viewer
            kind="atlas"
            [itemId]="shown.entry.id"
            [itemTitle]="shown.entry.name"
            [container]="shown.container"
            [fileId]="shown.fileId"
            (closed)="actions.closeImage()"
          />
        }
        @if (editing(); as editor) {
          <qt-atlas-entry-editor
            [container]="editor.container"
            [containerLabel]="state.containerLabel()"
            [entry]="editor.entry"
            [initialFolder]="editor.folder"
            [initialDraft]="editor.draft"
            [mutations]="actions.mutations"
            (closed)="actions.closeEditor()"
            (saved)="actions.closeEditor()"
          />
        }
        @if (state.container(); as container) {
          @if (actions.loreWizard()) {
            <qt-atlas-lore-wizard
              [container]="container"
              [containerLabel]="state.containerLabel()"
              (closed)="actions.closeLoreWizard()"
              (drafted)="actions.openCreateFromDraft($event)"
            />
          }
          @if (actions.lorebookImport(); as request) {
            <qt-atlas-lorebook-import-dialog
              [container]="container"
              [containerLabel]="state.containerLabel()"
              [source]="request.source"
              [baseFolder]="request.folder"
              [existingNames]="names()"
              [mutations]="actions.mutations"
              (closed)="actions.closeLorebookImport()"
            />
          }
          @if (actions.transfer(); as transfer) {
            <qt-atlas-transfer-dialog
              [entry]="transfer.item"
              [mode]="transfer.mode"
              [from]="actions.addressOf(transfer.item)"
              [catalogue]="state.catalogue()"
              [mutations]="actions.mutations"
              (closed)="actions.closeTransfer()"
            />
          }
        }
      </ng-container>
    </qt-item-control-shell>
  `,
})
export class AtlasControl {
  readonly initialContainer = input.required<AtlasContainer>();
  readonly asTab = input(false);
  /** Hide the container select (a card shows one tier). */
  readonly fixedContainer = input(false);

  readonly closed = output<void>();

  protected readonly state = itemControlState('atlas', () => this.initialContainer());
  protected readonly showArchived = signal(false);
  protected readonly list = injectAtlasList(this.state.container, () => ({ includeArchived: this.showArchived() }));
  protected readonly actions = atlasEntryActions({
    container: this.state.container,
    requestConfirmation: this.state.requestConfirmation,
  });
  protected readonly names = computed(() => this.list.entries().map((entry) => entry.name));

  protected readonly picture = computed(() => {
    const view = this.actions.imageView();
    return view?.item.imageFileId ? { entry: view.item, container: view.container, fileId: view.item.imageFileId } : null;
  });

  /** What the editor is open on, and the tier it saves to. */
  protected readonly editing = computed(() => {
    const editor = this.actions.editor();
    const container = this.state.container();
    if (!editor || !container) return null;
    return editor.kind === 'edit'
      ? { entry: editor.entry, container: containerOfAtlasOrigin(editor.entry.origin, container), folder: '', draft: undefined }
      : { entry: null, container, folder: editor.folder, draft: editor.draft };
  });

  constructor() {
    const queryClient = inject(QueryClient);
    onTabActivated(() => void queryClient.invalidateQueries({ queryKey: queryKeys.atlas.all }));
  }
}

/**
 * The window-level dialog: draws the Atlas only while `AtlasDialog` is open,
 * afresh for each thing it is opened on. The port of `AtlasControlDialog`.
 * The service mounts it.
 */
@Component({
  selector: 'qt-atlas-control-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AtlasControl],
  host: { class: 'contents' },
  template: `
    @if (dialog.isOpen()) {
      @for (key of [openedOn()]; track key) {
        <qt-atlas-control [initialContainer]="initialContainer()" (closed)="dialog.close()" />
      }
    }
  `,
})
export class AtlasControlDialog {
  protected readonly dialog = injectItemDialog<AtlasDialogContext>();
  protected readonly initialContainer = computed(() => itemContainerForContext(this.dialog.context()));
  protected readonly openedOn = computed(() => {
    const context = this.dialog.context();
    return [context?.characterId, context?.chatId, context?.projectId, context?.groupId].map((id) => id ?? '').join('|');
  });
}

/** The Atlas as a workspace tab: browse and edit. The port of `AtlasView`. */
@Component({
  selector: 'qt-atlas-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AtlasControl],
  host: { class: 'contents' },
  template: `<qt-atlas-control [asTab]="true" [initialContainer]="initialContainer" />`,
})
export class AtlasView {
  // Read once: like React's view, it opens on what the tab was opened with.
  protected readonly initialContainer = itemContainerForContext(
    inject(WorkspaceTabRef).tab().payload as AtlasTabPayload | undefined,
  );
}

/** The Atlas pinned to one tier, for a card (Prospero's project page). The port of `AtlasPanel`. */
@Component({
  selector: 'qt-atlas-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AtlasControl],
  host: { class: 'contents' },
  template: `<qt-atlas-control [asTab]="true" [fixedContainer]="true" [initialContainer]="container()" />`,
})
export class AtlasPanel {
  readonly container = input.required<AtlasContainer>();
}
