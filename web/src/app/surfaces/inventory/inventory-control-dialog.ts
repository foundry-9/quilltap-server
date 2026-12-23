import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import { inventoryContainerForContext, type InventoryDialogContext } from '@/lib/folder-browser/item-dialog-contexts';
import { containerOfOrigin, type InventoryContainer } from '@/lib/inventory/container';
import { InventoryRequestError } from '@/lib/inventory/request';
import { inventoryDisplayName } from '@/lib/inventory/display';
import { queryKeys } from '@/lib/query/keys';
import type { ResolvedInventoryItem } from '@/lib/schemas/inventory.types';
import { compareTitles } from '@/lib/utils/title-sort';
import type { InventoryTabPayload } from '@/lib/workspace/types';

import { ToastService } from '../../ui/toast.service';
import { WorkspaceTabRef, onTabActivated } from '../../workspace/workspace-tab';
import { injectItemDialog } from '../item-browser/item-dialog';
import { ITEM_CONTROL_SLOTS, ItemControlShell, itemControlState } from '../item-browser/item-control-shell';
import { ITEM_PICTURE_FRAME } from '../item-browser/item-picture-frame';
import { CarryingNowPane } from './carrying-now-pane';
import { InventoryBrowser, type InventoryBrowserEquip } from './inventory-browser';
import { injectChatInventory, injectInventoryList } from './inventory-data';
import { InventoryInstantiateDialog } from './inventory-instantiate-dialog';
import { describeInventoryRefusal, inventoryItemActions } from './inventory-item-actions';
import { InventoryItemEditor } from './inventory-item-editor';
import type { InventoryRowGive } from './inventory-item-row';
import { InventoryTransferDialog } from './inventory-transfer-dialog';

/**
 * Pascal the Croupier's table of things to carry, whatever frames it: the
 * window-level dialog, the workspace tab or a card pinned to one tier. The
 * port of `InventoryControlDialogInner`
 * (`components/inventory/inventory-control-dialog.tsx`).
 *
 * A container select covers every tier an object can live in; the left column
 * is the Inventory browser for it. Opened from a chat with a character chosen,
 * rows gain Equip / Unequip and a right-hand *Carrying now* pane shows what
 * that cast member carries there. Out of a chat it is browse-and-edit only.
 */
@Component({
  selector: 'qt-inventory-control',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CarryingNowPane,
    InventoryBrowser,
    InventoryInstantiateDialog,
    InventoryItemEditor,
    InventoryTransferDialog,
    ItemControlShell,
    ...ITEM_CONTROL_SLOTS,
  ],
  providers: [ITEM_PICTURE_FRAME],
  host: { class: 'contents' },
  template: `
    <qt-item-control-shell
      kind="inventory"
      [state]="state"
      [asTab]="asTab()"
      [fixedContainer]="fixedContainer()"
      [overlayOpen]="actions.overlayOpen() || picking()"
      (closed)="closed.emit()"
    >
      <div class="grid gap-4" [class]="inChat() ? 'md:grid-cols-2' : ''">
        <qt-inventory-browser
          [container]="state.container()"
          [items]="list.items()"
          [loading]="list.loading()"
          [actions]="actions"
          [showArchived]="showArchived()"
          (showArchivedChanged)="showArchived.set($event)"
          [scrollList]="!fixedContainer()"
          [equip]="equip()"
          [give]="give()"
        />
        @if (inChat()) {
          <qt-carrying-now-pane
            [characterName]="characterName()"
            [carried]="carried()"
            [pool]="list.items()"
            [busy]="chat.pending()"
            [picking]="picking()"
            (pickingChanged)="picking.set($event)"
            (equipChosen)="gesture('equip', $event)"
            (unequipChosen)="gesture('unequip', $event)"
            (resetChosen)="reset()"
          />
        }
      </div>

      <ng-container qtItemControlOverlays>
        @if (editing(); as editor) {
          <qt-inventory-item-editor
            [container]="editor.container"
            [containerLabel]="state.containerLabel()"
            [item]="editor.item"
            [createMode]="editor.mode"
            [initialFolder]="editor.folder"
            [poolItems]="list.items()"
            [projectId]="effectiveProjectId()"
            [mutations]="actions.mutations"
            (closed)="actions.closeEditor()"
            (saved)="actions.closeEditor()"
          />
        }
        @if (state.container() && actions.transfer(); as transfer) {
          <qt-inventory-transfer-dialog
            [item]="transfer.item"
            [mode]="transfer.mode"
            [from]="actions.addressOf(transfer.item)"
            [catalogue]="state.catalogue()"
            [mutations]="actions.mutations"
            (closed)="actions.closeTransfer()"
          />
        }
        @if (actions.instantiateFor(); as request) {
          <qt-inventory-instantiate-dialog
            [request]="request"
            [projectId]="effectiveProjectId()"
            [catalogue]="state.catalogue()"
            [mutations]="actions.mutations"
            (closed)="actions.closeInstantiate()"
          />
        }
      </ng-container>
    </qt-item-control-shell>
  `,
})
export class InventoryControl {
  readonly initialContainer = input.required<InventoryContainer | null>();
  readonly chatId = input<string | null>(null);
  /** The project tier for a character's pool (a chat's project, or the card's). */
  readonly projectId = input<string | null>(null);
  readonly asTab = input(false);
  /** Hide the container select (a card shows one tier). */
  readonly fixedContainer = input(false);

  readonly closed = output<void>();

  private readonly toasts = inject(ToastService);
  protected readonly state = itemControlState('inventory', () => this.initialContainer());
  protected readonly showArchived = signal(false);
  /** The *Take up…* picker is open. */
  protected readonly picking = signal(false);
  protected readonly chat = injectChatInventory(() => this.chatId());
  // A chat names its own project tier; otherwise the opener's.
  protected readonly effectiveProjectId = computed(() => this.chat.projectId() ?? this.projectId());
  /** The tier's objects; for a character the whole reachable pool, each tagged with its tier. */
  protected readonly list = injectInventoryList(this.state.container, () => ({
    includeArchived: this.showArchived(),
    shared: this.state.container()?.scope === 'character',
    projectId: this.effectiveProjectId(),
  }));
  protected readonly actions = inventoryItemActions({
    container: this.state.container,
    requestConfirmation: this.state.requestConfirmation,
    requestAlert: this.state.requestAlert,
  });

  private readonly characterId = computed(() => {
    const container = this.state.container();
    return container?.scope === 'character' ? container.id : null;
  });
  protected readonly inChat = computed(() => this.chatId() !== null && this.characterId() !== null);
  protected readonly characterName = computed(
    () => this.state.catalogue().characters.find((c) => c.id === this.characterId())?.name ?? 'this character',
  );
  protected readonly carried = computed(() => this.chat.carriedBy(this.characterId()));

  protected readonly equip = computed<InventoryBrowserEquip | undefined>(() =>
    this.inChat()
      ? {
          carried: this.carried(),
          equip: (item) => void this.gesture('equip', [item.id]),
          unequip: (item) => void this.gesture('unequip', [item.id]),
        }
      : undefined,
  );

  // Everyone else seated in the chat, by name: who an own object may be handed to.
  protected readonly give = computed<InventoryRowGive | undefined>(() => {
    const characterId = this.characterId();
    if (!this.inChat()) return undefined;
    const { characters } = this.state.catalogue();
    const recipients = this.chat
      .seatedCharacterIds()
      .filter((id) => id !== characterId)
      .map((id) => ({ id, name: characters.find((c) => c.id === id)?.name ?? '' }))
      .filter((recipient) => recipient.name)
      .sort((a, b) => compareTitles(a.name, b.name));
    return recipients.length > 0
      ? { recipients, give: (item, recipient) => void this.handOver(item, recipient) }
      : undefined;
  });

  /** What the editor is open on, and the tier it saves to. */
  protected readonly editing = computed(() => {
    const editor = this.actions.editor();
    const container = this.state.container();
    if (!editor || !container) return null;
    return editor.kind === 'edit'
      ? { item: editor.item, container: containerOfOrigin(editor.item.origin, container), mode: 'item' as const, folder: '' }
      : { item: null, container, mode: editor.mode, folder: editor.folder };
  });

  constructor() {
    const queryClient = inject(QueryClient);
    onTabActivated(() => void queryClient.invalidateQueries({ queryKey: queryKeys.inventory.all }));
  }

  protected async gesture(kind: 'equip' | 'unequip', ids: string[]): Promise<void> {
    const characterId = this.characterId();
    if (!characterId) return;
    try {
      const result = (kind === 'equip'
        ? await this.chat.equip(characterId, ids)
        : await this.chat.unequip(characterId, ids)) as { skipped?: { reason: string }[] };
      const left = result.skipped?.length ?? 0;
      if (left > 0) {
        this.toasts.success(`Done — ${left} kit member${left === 1 ? '' : 's'} could not be carried and stayed behind`);
      }
    } catch (error) {
      const message = describeInventoryRefusal(error, `The object would not ${kind}`);
      if (error instanceof InventoryRequestError && error.code === 'CAP_EXCEEDED') {
        await this.state.requestAlert(message, ['Understood']);
      } else {
        this.toasts.error(message);
      }
    }
  }

  protected async reset(): Promise<void> {
    const characterId = this.characterId();
    const characterName = this.characterName();
    if (!characterId) return;
    const confirmed = await this.state.requestConfirmation({
      body: `Put back everything ${characterName} carries here and start again from their equipped-by-default objects?`,
      confirmLabel: 'Start over',
      tone: 'danger',
    });
    if (!confirmed) return;
    try {
      await this.chat.resetToDefaults(characterId);
      this.toasts.success(`${characterName} is carrying their defaults again`);
    } catch (error) {
      this.toasts.error(describeInventoryRefusal(error, 'The inventory would not reset'));
    }
  }

  private async handOver(item: ResolvedInventoryItem, recipient: { id: string; name: string }): Promise<void> {
    const characterId = this.characterId();
    const characterName = this.characterName();
    if (!characterId) return;
    try {
      await this.chat.give(characterId, item.id, recipient.id);
      this.toasts.success(`${characterName} has handed ${inventoryDisplayName(item)} to ${recipient.name}`);
    } catch (error) {
      this.toasts.error(describeInventoryRefusal(error, 'The object would not change hands'));
    }
  }
}

/**
 * The window-level dialog: draws the Inventory only while `InventoryDialog` is
 * open, afresh for each thing it is opened on. The port of
 * `InventoryControlDialog`. The service mounts it.
 */
@Component({
  selector: 'qt-inventory-control-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [InventoryControl],
  host: { class: 'contents' },
  template: `
    @if (dialog.isOpen()) {
      @for (key of [openedOn()]; track key) {
        <qt-inventory-control
          [initialContainer]="initialContainer()"
          [chatId]="dialog.context()?.chatId ?? null"
          [projectId]="dialog.context()?.projectId ?? null"
          (closed)="dialog.close()"
        />
      }
    }
  `,
})
export class InventoryControlDialog {
  protected readonly dialog = injectItemDialog<InventoryDialogContext>();
  protected readonly initialContainer = computed(() => inventoryContainerForContext(this.dialog.context()));
  protected readonly openedOn = computed(() => {
    const context = this.dialog.context();
    return [context?.characterId, context?.chatId, context?.projectId, context?.groupId].map((id) => id ?? '').join('|');
  });
}

/** The Inventory as a workspace tab: browse and edit, no chat. The port of `InventoryView`. */
@Component({
  selector: 'qt-inventory-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [InventoryControl],
  host: { class: 'contents' },
  template: `<qt-inventory-control [asTab]="true" [initialContainer]="initialContainer" [projectId]="projectId" />`,
})
export class InventoryView {
  // Read once: like React's view, it opens on what the tab was opened with.
  private readonly payload = inject(WorkspaceTabRef).tab().payload as InventoryTabPayload | undefined;
  protected readonly projectId = this.payload?.projectId ?? null;
  protected readonly initialContainer = inventoryContainerForContext(this.payload);
}

/** The Inventory pinned to one tier, for a card (Prospero's project page). The port of `InventoryPanel`. */
@Component({
  selector: 'qt-inventory-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [InventoryControl],
  host: { class: 'contents' },
  template: `
    <qt-inventory-control
      [asTab]="true"
      [fixedContainer]="true"
      [initialContainer]="container()"
      [projectId]="projectId()"
    />
  `,
})
export class InventoryPanel {
  readonly container = input.required<InventoryContainer>();
  readonly projectId = input<string | null>(null);
}
