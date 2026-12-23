import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';

import type { ContainerCatalogue } from '@/lib/folder-browser/container-catalogue';
import { decodeWardrobeContainer, encodeWardrobeContainer, type WardrobeContainer } from '@/lib/wardrobe/wardrobe-container';

import { Modal, ModalFooter } from '../../ui/modal';
import { ToastService } from '../../ui/toast.service';
import { ContainerSelect } from './container-select';

/**
 * The footer of a "Move / Copy to another tier" dialog: Cancel, and the
 * submit button that reads *Moving…* / *Copying…* while the transfer is out.
 * The port of `ItemTransferFooter`
 * (`components/item-browser/ItemTransferFooter.tsx`).
 */
@Component({
  selector: 'qt-item-transfer-footer',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <div class="flex justify-end gap-2">
      <button type="button" class="qt-button-secondary qt-button-sm" (click)="cancelled.emit()" [disabled]="working()">Cancel</button>
      <button
        type="button"
        class="qt-button-primary qt-button-sm"
        (click)="submitted.emit()"
        [disabled]="working() || submitDisabled()"
      >{{ label() }}</button>
    </div>
  `,
})
export class ItemTransferFooter {
  readonly mode = input.required<'move' | 'copy'>();
  readonly working = input.required<boolean>();
  /** The submit button's label at rest; defaults to `Move` / `Copy`. */
  readonly submitLabel = input<string>();
  /** Disable the submit button (nothing chosen yet). */
  readonly submitDisabled = input(false);

  readonly cancelled = output<void>();
  readonly submitted = output<void>();

  protected readonly label = computed(() => {
    const moving = this.mode() === 'move';
    if (this.working()) return moving ? 'Moving…' : 'Copying…';
    return this.submitLabel() ?? (moving ? 'Move' : 'Copy');
  });
}

/** The words of one kind's transfer dialog. */
export interface ItemTransferWording {
  /** The dialog title, given `Move` / `Copy`. */
  title: (verb: 'Move' | 'Copy') => string;
  /** The `id` of the destination select (its label points at it). */
  selectId: string;
  /** The General option's name. */
  generalName: string;
  /** The select's placeholder, e.g. `Choose an atlas`. */
  placeholder: string;
  /** The success toast. */
  done: (mode: 'move' | 'copy') => string;
  /** The failure toast, given the error. */
  describeError: (error: unknown, fallback: string) => string;
  /** The failure fallback, given the mode. */
  failed: (mode: 'move' | 'copy') => string;
}

/**
 * The "Move / Copy to another tier" dialog of the Inventory and the Atlas: a
 * note on what travels, a destination select that leaves out the item's own
 * home, and the shared footer. What the transfer sends, and the words around
 * it, stay each kind's own. The port of `ItemTransferDialog`
 * (`components/item-browser/ItemTransferDialog.tsx`).
 *
 * The wardrobe keeps its own dialog: its outfit components, default
 * destination and probed source have no place here.
 */
@Component({
  selector: 'qt-item-transfer-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ContainerSelect, ItemTransferFooter, Modal, ModalFooter],
  host: { class: 'contents' },
  template: `
    <qt-modal
      [title]="wording().title(mode() === 'move' ? 'Move' : 'Copy')"
      maxWidth="md"
      [dirty]="false"
      [closeOnClickOutside]="!working()"
      (closed)="closed.emit()"
    >
      <p class="qt-text-xs qt-text-secondary mb-2">{{ note() }}</p>
      <label class="text-sm qt-text" [attr.for]="wording().selectId">Destination</label>
      <qt-container-select
        [selectId]="wording().selectId"
        selectClass="qt-select w-full mt-1"
        [value]="target()"
        [catalogue]="catalogue()"
        [generalName]="wording().generalName"
        [placeholder]="wording().placeholder"
        [exclude]="exclude()"
        (chosen)="target.set($event)"
      />
      <ng-container qtModalFooter>
        <qt-item-transfer-footer
          [mode]="mode()"
          [working]="working()"
          [submitDisabled]="!target()"
          (cancelled)="closed.emit()"
          (submitted)="submit()"
        />
      </ng-container>
    </qt-modal>
  `,
})
export class ItemTransferDialog {
  readonly mode = input.required<'move' | 'copy'>();
  /** The item's home tier, left out of the destinations. */
  readonly from = input.required<WardrobeContainer>();
  readonly catalogue = input.required<Pick<ContainerCatalogue, 'characters' | 'projects' | 'groups'>>();
  readonly wording = input.required<ItemTransferWording>();
  /** The note above the select. */
  readonly note = input.required<string>();
  /** Send the transfer; rejects on refusal. */
  readonly transfer = input.required<(to: WardrobeContainer) => Promise<unknown>>();

  readonly closed = output<void>();

  private readonly toasts = inject(ToastService);
  protected readonly target = signal('');
  protected readonly working = signal(false);
  protected readonly exclude = computed(() => [encodeWardrobeContainer(this.from())]);

  protected async submit(): Promise<void> {
    const to = decodeWardrobeContainer(this.target());
    if (!to) return;
    const mode = this.mode();
    const wording = this.wording();
    this.working.set(true);
    try {
      await this.transfer()(to);
      this.toasts.success(wording.done(mode));
      this.closed.emit();
    } catch (error) {
      this.toasts.error(wording.describeError(error, wording.failed(mode)));
    } finally {
      this.working.set(false);
    }
  }
}
