import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';

import type { WardrobeItem, WardrobeItemType } from '@/lib/schemas/wardrobe.types';
import { addToSlotGesture, wearGesture } from '@/lib/wardrobe/staged-live-outfits';
import type { WardrobeContainer } from '@/lib/wardrobe/wardrobe-container';
import { wearRefusal } from '@/lib/wardrobe/wearable';
import type { WardrobeTabPayload } from '@/lib/workspace/types';

import { PageTitle } from '../../ui/page-title';
import { ToastService } from '../../ui/toast.service';
import { WorkspaceTabRef, onTabActivated } from '../../workspace/workspace-tab';
import { ItemActionMenu, type MenuEntryLike } from '../item-browser/item-action-menu';
import { ITEM_CONTROL_SLOTS, ItemControlShell, itemControlState } from '../item-browser/item-control-shell';
import { injectItemDialog } from '../item-browser/item-dialog';
import { ITEM_PICTURE_FRAME } from '../item-browser/item-picture-frame';
import { AvatarGenerationPane } from './avatar-generation-pane';
import { composerHandlers } from './composer-handlers';
import { fittingRoom } from './fitting-room';
import { ImagePromptOptimizerModal } from './image-prompt-optimizer-modal';
import { ImportFromImageModal } from './import-from-image-modal';
import { ImportFromInstructionsModal } from './import-from-instructions-modal';
import { OutfitComposer } from './outfit-composer';
import { OutfitHistoryTab } from './outfit-history-tab';
import { stagedLiveOutfits } from './staged-live-outfits';
import { WardrobeBrowser } from './wardrobe-browser';
import {
  injectCharacterWardrobe,
  injectChatOutfit,
  injectPronounGuidanceFilter,
  injectWardrobeListData,
} from './wardrobe-data';
import type { WardrobeDialogContext } from './wardrobe-dialog';
import { WardrobeInstructionsSection } from './wardrobe-instructions-section';
import { wardrobeItemActions } from './wardrobe-item-actions';
import { WardrobeItemOverlays } from './wardrobe-item-overlays';
import type { WardrobeRowWear } from './wardrobe-item-row';

type RightTab = 'live' | 'builder' | 'history';

/**
 * The Wardrobe, whatever frames it: the window-level dialog or the workspace
 * tab.
 *
 * The left column browses any wardrobe: a character's, Quilltap General's, a
 * project's or a group's. With a character chosen the right one is the Outfit
 * Builder: compose an outfit, save it as a bundle, or draw a portrait in it.
 * Opened from a chat it has two more tabs, the Live outfit (changes to what
 * the character wears stage there and go on once, at Done) and the History,
 * and the Builder can be tried on.
 */
@Component({
  selector: 'qt-wardrobe-control',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AvatarGenerationPane,
    ImagePromptOptimizerModal,
    ImportFromImageModal,
    ImportFromInstructionsModal,
    ItemActionMenu,
    ItemControlShell,
    OutfitComposer,
    OutfitHistoryTab,
    WardrobeBrowser,
    WardrobeInstructionsSection,
    WardrobeItemOverlays,
    ...ITEM_CONTROL_SLOTS,
  ],
  providers: [ITEM_PICTURE_FRAME],
  host: { class: 'contents' },
  template: `
    <qt-item-control-shell
      kind="wardrobe"
      [state]="state"
      [asTab]="asTab()"
      [overlayOpen]="overlayOpen()"
      (closed)="requestClose()"
    >
      @if (character()?.avatarUrl; as avatar) {
        <img
          qtItemControlAdornment
          [src]="avatar"
          alt=""
          class="w-6 h-6 rounded-full object-cover qt-bg-muted border qt-border-default flex-shrink-0"
        />
      }

      <qt-wardrobe-instructions-section [container]="state.container()" />

      <div class="grid md:grid-cols-2 gap-4">
        <qt-wardrobe-browser
          [container]="state.container()"
          [data]="data"
          [actions]="actions"
          [showArchived]="showArchived()"
          (showArchivedChanged)="showArchived.set($event)"
          [pronounFilter]="pronounFilter"
          [wear]="wear()"
          [canImportFromImage]="characterId() !== null"
          [canImportFromInstructions]="state.container() !== null"
          [canOptimizePrompts]="state.container() !== null"
          (importFromImage)="importingFromImage.set(true)"
          (importFromInstructions)="instructionsFolder.set($event)"
          (optimizePrompts)="optimizing.set(true)"
        />

        @if (characterId(); as id) {
          <section class="flex flex-col min-h-0">
            <div class="flex items-center gap-1 mb-2 qt-tab-group">
              @if (inChat()) {
                <button
                  type="button"
                  (click)="rightTab.set('live')"
                  [attr.aria-pressed]="rightTab() === 'live'"
                  class="qt-tab"
                  [class.qt-tab-active]="rightTab() === 'live'"
                >
                  Live outfit
                  @if (character(); as shown) {
                    <span class="qt-text-xs qt-text-secondary ml-1">· {{ shown.name }} in this chat</span>
                  }
                </button>
              }
              <button
                type="button"
                (click)="rightTab.set('builder')"
                [attr.aria-pressed]="rightTab() === 'builder'"
                class="qt-tab"
                [class.qt-tab-active]="rightTab() === 'builder'"
              >Outfit Builder</button>
              @if (inChat()) {
                <button
                  type="button"
                  (click)="rightTab.set('history')"
                  [attr.aria-pressed]="rightTab() === 'history'"
                  class="qt-tab"
                  [class.qt-tab-active]="rightTab() === 'history'"
                >History</button>
              }
            </div>

            @switch (rightTab()) {
              @case ('history') {
                <qt-outfit-history-tab
                  [chatId]="chatId()!"
                  [characterId]="id"
                  [characterName]="character()?.name ?? 'this character'"
                  [hasStagedEdits]="live.isDirty(id)"
                  [stagedIndex]="live.stagedRollbackIndex(id)"
                  [requestConfirmation]="state.requestConfirmation"
                  (staged)="live.stageRollback($event)"
                  (unstaged)="live.discard(id)"
                />
              }
              @case ('live') {
                <div class="space-y-2 mb-3">
                  <p class="qt-text-xs qt-text-secondary px-1">
                    Edits stage here and apply when you click Done. Nothing happens until then.
                  </p>
                  <qt-outfit-composer
                    [items]="items()"
                    [pickableItems]="pickable()"
                    [slots]="live.displaySlots()"
                    [handlers]="liveHandlers"
                  />
                </div>
              }
              @case ('builder') {
                <div class="space-y-2 mb-3">
                  <p class="qt-text-xs qt-text-secondary px-1">
                    Compose an outfit. Save it as a reusable bundle, try it on, or generate a preview avatar.
                  </p>
                  <div class="flex flex-wrap gap-1 px-1 items-center">
                    <button
                      type="button"
                      (click)="actions.openCreate('bundle', fitting.componentIds())"
                      class="qt-button-primary qt-button-sm"
                      title="Save this composition as a new outfit bundle"
                    >Save as outfit</button>
                    @if (inChat()) {
                      <button
                        type="button"
                        (click)="tryOn()"
                        [disabled]="committing() || !fitting.ready()"
                        class="qt-button-secondary qt-button-sm"
                        title="Replace what the character is wearing with this composition"
                      >Try on</button>
                    }
                    <qt-item-action-menu
                      label="Reset the staged composition"
                      [trigger]="{ content: 'Reset…' }"
                      [entries]="resets()"
                    />
                  </div>
                  <qt-outfit-composer
                    [items]="items()"
                    [pickableItems]="pickable()"
                    [slots]="fitting.slots()"
                    [handlers]="fittingHandlers"
                  />
                </div>
                <qt-avatar-generation-pane
                  [characterId]="id"
                  [characterName]="character()?.name ?? ''"
                  [chatId]="chatId()"
                  [slots]="fitting.slots()"
                />
              }
            }
          </section>
        }
      </div>

      <ng-container qtItemControlOverlays>
        @if (importingFromImage() && characterId(); as id) {
          <qt-import-from-image-modal
            [characterId]="id"
            (closed)="importingFromImage.set(false)"
            (imported)="actions.refresh()"
          />
        }
        @if (instructionsTarget(); as target) {
          <qt-import-from-instructions-modal
            [container]="target.container"
            [containerLabel]="state.containerLabel()"
            [folder]="target.folder"
            (closed)="instructionsFolder.set(null)"
            (imported)="actions.refresh()"
          />
        }
        @if (optimizing() && state.container(); as reviewed) {
          <qt-image-prompt-optimizer-modal
            [container]="reviewed"
            [ownerName]="ownerName()"
            (closed)="optimizing.set(false)"
            (applied)="actions.refresh()"
          />
        }
        <qt-wardrobe-item-overlays
          [container]="state.container()"
          [containerLabel]="state.containerLabel()"
          [data]="data"
          [actions]="actions"
        />
      </ng-container>
    </qt-item-control-shell>
  `,
})
export class WardrobeControl {
  readonly initialCharacterId = input<string | null>(null);
  readonly chatId = input<string | null>(null);
  /** Drawn bare for a workspace tab instead of inside the floating modal. */
  readonly asTab = input(false);

  readonly closed = output<void>();

  private readonly toasts = inject(ToastService);

  // ---- which wardrobe -----------------------------------------------------------

  protected readonly state = itemControlState('wardrobe', () => {
    const id = this.initialCharacterId();
    return id ? { scope: 'character', id } : null;
  });
  protected readonly inChat = computed(() => this.chatId() !== null);
  protected readonly characterId = computed(() => {
    const container = this.state.container();
    return container?.scope === 'character' ? container.id : null;
  });
  protected readonly character = computed(
    () => this.state.catalogue().characters.find((character) => character.id === this.characterId()) ?? null,
  );
  /** The browsed wardrobe's owner, for the portrait-cue wizard's words. */
  protected readonly ownerName = computed(() => {
    const container = this.state.container();
    const { projects, groups } = this.state.catalogue();
    if (container?.scope === 'project') return projects.find((project) => project.id === container.id)?.name;
    if (container?.scope === 'group') return groups.find((group) => group.id === container.id)?.name;
    return this.character()?.name;
  });

  /** "Show archived" re-reads every tier rather than filtering what is loaded: the server owns the hiding. */
  protected readonly showArchived = signal(false);
  protected readonly data = injectWardrobeListData(this.state.container, () => ({
    chatId: this.chatId(),
    includeArchived: this.showArchived(),
  }));
  protected readonly items = this.data.characterItems;
  /** Archived garments too, whatever the switch says: the default outfit is picked out against them. */
  private readonly reachable = injectCharacterWardrobe(this.characterId, () => ({
    chatId: this.chatId(),
    includeArchived: true,
  }));

  // One switch for the list and both composers' pickers. Worn chips still
  // resolve against every item.
  protected readonly pronounFilter = injectPronounGuidanceFilter(this.characterId);
  protected readonly pickable = computed(() => this.pronounFilter.offer(this.items()));

  protected readonly actions = wardrobeItemActions({
    container: this.state.container,
    chatId: this.chatId,
    requestConfirmation: this.state.requestConfirmation,
  });

  // ---- what they wear, and what is being tried --------------------------------------

  private readonly outfit = injectChatOutfit(this.chatId);
  private readonly wornBy = (id: string | null) => (this.inChat() ? this.outfit.slotsFor(id) : undefined);
  private readonly worn = computed(() => this.wornBy(this.characterId()));
  private readonly itemsById = computed(() => new Map(this.items().map((item) => [item.id, item])));

  protected readonly live = stagedLiveOutfits({
    chatId: this.chatId,
    characterId: this.characterId,
    wornSlots: this.wornBy,
    wornLoading: this.outfit.loading,
    characterName: (id) => this.state.catalogue().characters.find((character) => character.id === id)?.name,
    requestConfirmation: this.state.requestConfirmation,
  });
  protected readonly fitting = fittingRoom({
    chatId: this.chatId,
    characterId: this.characterId,
    wornSlots: this.worn,
    items: this.items,
    reachable: this.reachable.items,
    reachableReady: this.reachable.fetched,
    requestConfirmation: this.state.requestConfirmation,
  });

  // An archived garment is retired: every wear gesture refuses it with the
  // words the equip route and `wardrobe_wear` use (bug 191).
  private readonly refuse = (item: WardrobeItem): boolean => {
    const refusal = wearRefusal(item);
    if (refusal) this.toasts.error(refusal);
    return refusal !== null;
  };
  protected readonly liveHandlers = composerHandlers({
    itemsById: this.itemsById,
    apply: this.live.apply,
    refuse: this.refuse,
  });
  protected readonly fittingHandlers = composerHandlers({
    itemsById: this.itemsById,
    apply: this.fitting.apply,
    refuse: this.refuse,
  });

  protected readonly rightTab = linkedSignal<RightTab>(() => (this.inChat() ? 'live' : 'builder'));
  /** The rows dress the Outfit Builder when its tab is up (or out of a chat), else the Live outfit. */
  private readonly dressesFitting = computed(() => !this.inChat() || this.rightTab() === 'builder');
  protected readonly wear = computed<WardrobeRowWear | undefined>(() => {
    if (!this.characterId()) return undefined;
    const fitting = this.dressesFitting();
    return {
      equipLabel: fitting ? 'Try on' : 'Wear',
      addAction: fitting ? 'add' : 'layer',
      equip: (item) => {
        if (this.refuse(item)) return;
        // Honours the item's `replace` flag across every slot it covers.
        const gesture = wearGesture(item.types[0], item.id, this.itemsById());
        if (fitting) this.fitting.apply(gesture);
        else this.live.apply(gesture);
      },
      addToSlot: (item: WardrobeItem, slot: WardrobeItemType) => {
        if (fitting) {
          this.fittingHandlers.addToSlot(slot, item.id);
          return;
        }
        if (!item.types.includes(slot) || this.refuse(item)) return;
        this.live.apply(addToSlotGesture(slot, item, this.itemsById()));
      },
    };
  });
  protected readonly resets = computed<MenuEntryLike[]>(() => [
    this.inChat() && { key: 'reset-worn', label: 'Reset to worn', onSelect: () => void this.fitting.resetToWorn() },
    {
      key: 'reset-defaults',
      label: 'Reset to defaults',
      disabled: !this.reachable.fetched(),
      onSelect: () => void this.fitting.resetToDefaults(),
    },
    { key: 'clear-all', label: 'Clear all', onSelect: () => void this.fitting.clearAll() },
  ]);

  // ---- what is open over it ---------------------------------------------------------------

  protected readonly importingFromImage = signal(false);
  /** The folder Import from instructions will file into; null while it is shut. */
  protected readonly instructionsFolder = signal<string | null>(null);
  protected readonly instructionsTarget = computed(() => {
    const folder = this.instructionsFolder();
    const container: WardrobeContainer | null = this.state.container();
    return folder !== null && container ? { folder, container } : null;
  });
  protected readonly optimizing = signal(false);
  // While one is up, a click inside it must not be taken for one outside the
  // dialog beneath.
  protected readonly overlayOpen = computed(
    () =>
      this.actions.overlayOpen() || this.importingFromImage() || this.instructionsFolder() !== null || this.optimizing(),
  );

  constructor() {
    // Going back to the tab refreshes the lists. Safe mid-edit: what is being
    // composed is seeded once.
    onTabActivated(() => void this.actions.refresh());
  }

  // ---- putting it on ----------------------------------------------------------------------

  /** True while a try-on or a close is sending outfits. */
  protected readonly committing = signal(false);

  /** Done, the close button, Escape and an outside click: commit what is staged, then close. */
  protected requestClose(): Promise<void> {
    return this.once(() => this.finish());
  }

  /**
   * Replace what the character wears with the composition, then close as Done
   * does, so what is staged for anyone else goes on too. Their own staging is
   * thrown away first: sent after the composition, it would undo it.
   */
  protected tryOn(): Promise<void> {
    return this.once(async () => {
      const id = this.characterId();
      if (!(await this.fitting.wear())) return;
      if (id) this.live.discard(id);
      await this.finish();
    });
  }

  private async finish(): Promise<void> {
    if (await this.live.flush()) this.closed.emit();
  }

  /** One commit at a time: a second click while one runs would send, and announce, the same outfit again. */
  private async once(commit: () => Promise<void>): Promise<void> {
    if (this.committing()) return;
    this.committing.set(true);
    try {
      await commit();
    } finally {
      this.committing.set(false);
    }
  }
}

/**
 * The window-level dialog: draws the Wardrobe only while `WardrobeDialog` is
 * open, afresh for each character and chat it is opened on. The service mounts
 * it.
 */
@Component({
  selector: 'qt-wardrobe-control-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [WardrobeControl],
  host: { class: 'contents' },
  template: `
    @if (dialog.isOpen()) {
      @for (key of [openedOn()]; track key) {
        <qt-wardrobe-control
          [initialCharacterId]="dialog.context()?.characterId ?? null"
          [chatId]="dialog.context()?.chatId ?? null"
          (closed)="dialog.close()"
        />
      }
    }
  `,
})
export class WardrobeControlDialog {
  protected readonly dialog = injectItemDialog<WardrobeDialogContext>();
  protected readonly openedOn = computed(() => {
    const context = this.dialog.context();
    return `${context?.characterId ?? 'auto'}|${context?.chatId ?? 'no-chat'}`;
  });
}

/** The Wardrobe as a workspace tab: browse, edit and compose, no chat. */
@Component({
  selector: 'qt-wardrobe-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PageTitle, WardrobeControl],
  host: { class: 'contents' },
  template: `
    <qt-page-title kind="wardrobe" visuallyHidden />
    <qt-wardrobe-control [asTab]="true" [initialCharacterId]="characterId" />
  `,
})
export class WardrobeView {
  // Read once: it opens on what the tab was opened with.
  protected readonly characterId =
    (inject(WorkspaceTabRef).tab().payload as WardrobeTabPayload | undefined)?.characterId ?? null;
}
