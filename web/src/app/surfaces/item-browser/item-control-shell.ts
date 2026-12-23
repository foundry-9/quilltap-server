import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  Directive,
  computed,
  inject,
  input,
  output,
  signal,
  type Signal,
} from '@angular/core';

import { ITEM_CONTROL_COPY, itemContainerLabel } from '@/lib/folder-browser/item-control';
import type { ItemKind } from '@/lib/folder-browser/item-kind';
import type { ConfirmFn } from '@/lib/ui/confirm';
import {
  GENERAL_CONTAINER,
  GENERAL_WARDROBE_NAME,
  decodeWardrobeContainer,
  encodeWardrobeContainer,
  type WardrobeContainer,
} from '@/lib/wardrobe/wardrobe-container';

import { DialogService } from '../../ui/dialog.service';
import { Modal, ModalFooter } from '../../ui/modal';
import { injectContainerCatalogue, type ContainerCatalogue } from './container-catalogue';
import { ContainerSelect } from './container-select';

export { itemContainerLabel } from '@/lib/folder-browser/item-control';

const TAB_CLASS: Record<ItemKind, string> = {
  wardrobe: 'qt-wardrobe-tab',
  inventory: 'qt-inventory-tab',
  atlas: 'qt-atlas-tab',
  disguises: 'qt-disguises-tab',
};

export interface ItemControlState {
  readonly catalogue: Signal<ContainerCatalogue>;
  /** The browsed container; null until the character list settles. */
  readonly container: Signal<WardrobeContainer | null>;
  setContainer: (container: WardrobeContainer | null) => void;
  readonly containerLabel: Signal<string>;
  /** True while a confirmation or alert is up (the dialog must not close). */
  readonly confirming: Signal<boolean>;
  requestConfirmation: ConfirmFn;
  requestAlert: (message: string, buttons?: string[]) => Promise<string | undefined>;
}

/**
 * Which container a tiered control dialog browses, and its confirmations: the
 * port of `useItemControlState`. With nothing chosen, the opener's (`initial`,
 * read as a signal so an input can give it), else the first character, or
 * General on a characterless instance, once the character list has settled.
 *
 * Every confirmation and alert goes through `requestConfirmation` and
 * `requestAlert`, so the dialog can hold itself open while one is up. Call it
 * in an injection context.
 */
export function itemControlState(kind: ItemKind, initial: () => WardrobeContainer | null): ItemControlState {
  const dialogs = inject(DialogService);
  const catalogue = injectContainerCatalogue();
  const chosen = signal<{ container: WardrobeContainer | null } | null>(null);
  const firstCharacterId = computed(() => catalogue().characters[0]?.id ?? null);
  const charactersSettled = computed(() => catalogue().charactersSettled);
  const container = computed<WardrobeContainer | null>(() => {
    const choice = chosen();
    const named = choice ? choice.container : initial();
    if (named) return named;
    if (!charactersSettled()) return null;
    const id = firstCharacterId();
    return id ? { scope: 'character', id } : GENERAL_CONTAINER;
  });

  const confirming = signal(false);
  const holding = async <T>(ask: () => Promise<T>): Promise<T> => {
    confirming.set(true);
    try {
      return await ask();
    } finally {
      confirming.set(false);
    }
  };

  return {
    catalogue,
    container,
    setContainer: (next) => chosen.set({ container: next }),
    containerLabel: computed(() => itemContainerLabel(kind, container(), catalogue())),
    confirming: confirming.asReadonly(),
    requestConfirmation: (options) => holding(() => dialogs.confirm(options)),
    requestAlert: (message, buttons) => holding(() => dialogs.alert(message, buttons)),
  };
}

/** Marks what is shown before the container select (the Wardrobe's character avatar). */
@Directive({ selector: '[qtItemControlAdornment]' })
export class ItemControlAdornment {}

/** Marks the editors and pickers drawn beside the dialog rather than inside it. */
@Directive({ selector: '[qtItemControlOverlays]' })
export class ItemControlOverlays {}

/** The slot markers a control dialog imports together. */
export const ITEM_CONTROL_SLOTS = [ItemControlAdornment, ItemControlOverlays] as const;

/**
 * The frame the tiered control dialogs share (the Wardrobe's, the
 * Inventory's, the Atlas's, Disguises'): the container select with the
 * "shared with every character who can reach this …" note, and the
 * modal-or-tab shell, a floating modal with a Done footer or bare in a
 * scrolling workspace tab. The port of `ItemControlDialogShell`
 * (`components/item-browser/ItemControlDialogShell.tsx`).
 *
 * The body is the content; what sits before the select is marked
 * `qtItemControlAdornment`, and editors and pickers `qtItemControlOverlays`.
 *
 * @example
 * <qt-item-control-shell kind="inventory" [state]="state" [asTab]="true" [overlayOpen]="actions.overlayOpen()">
 *   <!-- the browser -->
 *   <ng-container qtItemControlOverlays><!-- the editor, the transfer dialog --></ng-container>
 * </qt-item-control-shell>
 */
@Component({
  selector: 'qt-item-control-shell',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ContainerSelect, Modal, ModalFooter, NgTemplateOutlet],
  host: { class: 'contents' },
  template: `
    <ng-template #body>
      @if (!fixedContainer()) {
        <div class="flex flex-col gap-3 mb-3">
          <div class="flex items-center gap-2">
            <label [attr.for]="selectId()" class="text-sm qt-text-secondary">{{ copy().selectLabel }}</label>
            <ng-content select="[qtItemControlAdornment]" />
            <qt-container-select
              [selectId]="selectId()"
              selectClass="qt-select flex-1 max-w-md"
              [value]="containerKey()"
              [catalogue]="state().catalogue()"
              [generalName]="generalName"
              [placeholder]="copy().placeholder"
              (chosen)="choose($event)"
            />
          </div>
          @if (sharedNote(); as note) {
            <p class="qt-text-xs qt-text-secondary px-1">{{ note }}</p>
          }
        </div>
      }
      <ng-content />
    </ng-template>

    @if (asTab()) {
      <div [class]="tabClass()"><ng-container [ngTemplateOutlet]="body" /></div>
    } @else {
      <qt-modal
        [title]="copy().title"
        maxWidth="4xl"
        [showCloseButton]="true"
        [dirty]="false"
        [closeOnClickOutside]="!locked()"
        [closeOnEscape]="!locked()"
        (closed)="closed.emit()"
      >
        <ng-container [ngTemplateOutlet]="body" />
        <ng-container qtModalFooter>
          <div class="flex items-center justify-end gap-2 w-full">
            <button type="button" class="qt-button-secondary qt-button-sm" (click)="closed.emit()">Done</button>
          </div>
        </ng-container>
      </qt-modal>
    }
    <ng-content select="[qtItemControlOverlays]" />
  `,
})
export class ItemControlShell {
  readonly kind = input.required<ItemKind>();
  readonly state = input.required<ItemControlState>();
  /** Drawn bare for a workspace tab instead of inside the floating modal. */
  readonly asTab = input(false);
  /** Hide the container select (a card pinned to one tier). */
  readonly fixedContainer = input(false);
  /** An editor or picker is up: the dialog must not close under it. */
  readonly overlayOpen = input(false);

  /** Done, the close button, Escape and an outside click. */
  readonly closed = output<void>();

  protected readonly generalName = GENERAL_WARDROBE_NAME;
  protected readonly copy = computed(() => ITEM_CONTROL_COPY[this.kind()]);
  protected readonly selectId = computed(() => `${this.kind()}-container-select`);
  protected readonly locked = computed(() => this.overlayOpen() || this.state().confirming());
  protected readonly tabClass = computed(() =>
    this.fixedContainer()
      ? 'flex flex-col min-h-0'
      : `${TAB_CLASS[this.kind()]} flex flex-col h-full min-h-0 overflow-y-auto p-4`,
  );
  protected readonly containerKey = computed(() => {
    const container = this.state().container();
    return container ? encodeWardrobeContainer(container) : '';
  });
  protected readonly sharedNote = computed(() => {
    const container = this.state().container();
    if (!container || container.scope === 'character') return null;
    return this.copy().sharedNote(container.scope === 'general' ? 'library' : container.scope);
  });

  protected choose(key: string): void {
    this.state().setContainer(decodeWardrobeContainer(key));
  }
}
