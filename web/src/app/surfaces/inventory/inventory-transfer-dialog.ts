import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import type { ContainerCatalogue } from '@/lib/folder-browser/container-catalogue';
import { GENERAL_INVENTORY_NAME, type InventoryContainer } from '@/lib/inventory/container';
import type { ResolvedInventoryItem } from '@/lib/schemas/inventory.types';

import { ItemTransferDialog, type ItemTransferWording } from '../item-browser/item-transfer-dialog';
import type { InventoryMutations } from './inventory-data';
import { describeInventoryRefusal } from './inventory-item-actions';

/**
 * Move or copy one Inventory object to another tier: a character's vault, a
 * group's or project's store, or Quilltap General. A move keeps the object's
 * id (so every chat that carries it, and every kit that names it, still
 * does); a copy is a new object and is offered only when the object can be
 * copied. The folder path comes along. The port of `InventoryTransferDialog`
 * (`components/inventory/InventoryTransferDialog.tsx`).
 */
@Component({
  selector: 'qt-inventory-transfer-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ItemTransferDialog],
  host: { class: 'contents' },
  template: `
    <qt-item-transfer-dialog
      [mode]="mode()"
      [from]="from()"
      [catalogue]="catalogue()"
      [wording]="wording()"
      [note]="note()"
      [transfer]="transfer"
      (closed)="closed.emit()"
    />
  `,
})
export class InventoryTransferDialog {
  readonly item = input.required<ResolvedInventoryItem>();
  readonly mode = input.required<'move' | 'copy'>();
  readonly from = input.required<InventoryContainer>();
  readonly catalogue = input.required<Pick<ContainerCatalogue, 'characters' | 'projects' | 'groups'>>();
  readonly mutations = input.required<Pick<InventoryMutations, 'transfer'>>();

  readonly closed = output<void>();

  protected readonly wording = computed<ItemTransferWording>(() => {
    const label = this.item().title || this.item().name;
    return {
      title: (verb) => `${verb} "${label}" to another inventory`,
      selectId: 'inventory-transfer-target',
      generalName: GENERAL_INVENTORY_NAME,
      placeholder: 'Choose an inventory',
      done: (mode) => (mode === 'move' ? `"${label}" has changed hands` : `A copy of "${label}" is on its way`),
      describeError: describeInventoryRefusal,
      failed: (mode) => `The object would not ${mode}`,
    };
  });
  protected readonly note = computed(() => {
    const travels =
      this.mode() === 'move'
        ? 'The object keeps its identity: chats that carry it, and kits that name it, still do. Its folder comes along.'
        : 'The copy is a new object with its own identity, filed in the same folder at the destination.';
    return this.item().parentId
      ? travels + ' An instance stays an instance of its archetype wherever it goes.'
      : travels;
  });
  protected readonly transfer = (to: InventoryContainer) =>
    this.mutations().transfer({ action: this.mode(), itemId: this.item().id, from: this.from(), to });
}
