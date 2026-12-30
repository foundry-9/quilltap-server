import { ChangeDetectionStrategy, Component, Directive, computed, contentChild, input, output, signal } from '@angular/core';

import { compareStarredFirst } from '@/lib/mount-index/item-rules';
import { inventoryOriginLabel } from '@/lib/inventory/container';
import { inventoryDisplayName, inventoryPickRule } from '@/lib/inventory/display';
import type { InventoryEffectAction } from '@/lib/pascal/custom-tool.types';
import type { WardrobeVantage } from '@/lib/pascal/wardrobe-vantage.types';
import type { ResolvedInventoryItem } from '@/lib/schemas/inventory.types';

import { Modal, ModalFooter } from '../../ui/modal';
import { injectInventoryVantageItems } from './inventory-data';
import { InventoryPicture } from './inventory-glyph';
import { StarMark } from '../item-browser/star-mark';

/** How a picked object is written down: by its label (title, else name) or its exact id. */
export type InventoryReferenceForm = 'label' | 'id';

/** Marks a control drawn at the top of the picker: the vantage select. */
@Directive({ selector: '[qtReferencePickerHeader]' })
export class ReferencePickerHeader {}

/**
 * Choose an Inventory object to NAME, not to carry, for Pascal's Workbench:
 * browse what a vantage can reach, each object with its picture, where it lives
 * and whether it is an archetype or a kit, and click one to pick it.
 *
 * `pick_up` names archetypes, so only archetypes are pickable for it; `equip`
 * and `unequip` grey archetypes out. The picker knows nothing about drafts:
 * it hands back the object and whether the author wants it referenced by its
 * label or by id. Mount it with `@if` while it is wanted.
 */
@Component({
  selector: 'qt-inventory-reference-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [InventoryPicture, Modal, ModalFooter, StarMark],
  host: { class: 'contents' },
  template: `
    <qt-modal title="Choose an object" maxWidth="2xl" [dirty]="false" [showCloseButton]="true" (closed)="closed.emit()">
      <div class="space-y-3">
        @if (header()) {
          <div><ng-content select="[qtReferencePickerHeader]" /></div>
        }
        @if (vantage().kind === 'none') {
          <p class="text-sm qt-text-secondary">Choose whose inventory to browse above.</p>
        } @else if (reach.fetched() && reach.items().length === 0) {
          <p class="text-sm qt-text-secondary">Nothing is kept here yet. Objects are added from the Inventory.</p>
        } @else {
          <div class="flex items-center gap-2 flex-wrap">
            <input
              type="search"
              [value]="query()"
              (input)="query.set($any($event.target).value)"
              placeholder="Find an object"
              class="qt-input flex-1 min-w-48 text-sm"
              aria-label="Find an object"
            />
            <label class="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                class="qt-checkbox"
                [checked]="showArchived()"
                (change)="showArchived.set($any($event.target).checked)"
              />
              Show archived
            </label>
          </div>
          <ul class="space-y-1" data-testid="inventory-reference-picker-list">
            @for (row of rows(); track row.item.id) {
              <li>
                <button
                  type="button"
                  class="flex w-full items-center gap-3 rounded border px-2 py-1 text-left"
                  [class]="row.className"
                  [disabled]="row.refusal !== null"
                  [attr.title]="row.refusal"
                  (click)="pick(row.item)"
                >
                  <qt-inventory-picture [item]="row.item" [size]="40" />
                  <qt-star-mark [starred]="row.item.starred" />
                  <span class="min-w-0 flex-1">
                    <span class="block break-words text-sm qt-text">{{ row.name }}</span>
                    <span class="flex flex-wrap items-center gap-1">
                      @if (row.item.isArchetype) {
                        <span class="qt-badge qt-badge-info">archetype</span>
                      }
                      @if (row.item.kind === 'kit') {
                        <span class="qt-badge qt-badge-outline">kit</span>
                      }
                      @if (row.origin) {
                        <span class="qt-badge qt-badge-secondary">{{ row.origin }}</span>
                      }
                      @if (row.item.archivedAt) {
                        <span class="qt-badge qt-badge-secondary">archived</span>
                      }
                    </span>
                  </span>
                </button>
              </li>
            }
          </ul>
        }
      </div>
      <ng-container qtModalFooter>
        <div class="flex items-center justify-between w-full gap-2 flex-wrap">
          <label class="flex items-center gap-2 text-sm">
            Write it down by
            <select
              class="qt-select qt-select-sm"
              aria-label="Reference form"
              (change)="referenceChanged.emit($any($event.target).value)"
            >
              <option value="label" [selected]="reference() === 'label'">title or name</option>
              <option value="id" [selected]="reference() === 'id'">id</option>
            </select>
          </label>
          <button type="button" class="qt-button qt-button-secondary qt-button-sm" (click)="closed.emit()">Done</button>
        </div>
      </ng-container>
    </qt-modal>
  `,
})
export class InventoryReferencePicker {
  readonly vantage = input.required<WardrobeVantage>();
  /** The gesture the pick is for: pick_up wants archetypes; the others want anything but. */
  readonly action = input.required<InventoryEffectAction>();
  readonly highlightId = input<string | null>(null);
  readonly reference = input.required<InventoryReferenceForm>();

  readonly closed = output<void>();
  readonly referenceChanged = output<InventoryReferenceForm>();
  readonly picked = output<{ item: ResolvedInventoryItem; reference: InventoryReferenceForm }>();

  protected readonly header = contentChild(ReferencePickerHeader);
  protected readonly reach = injectInventoryVantageItems(() => this.vantage());
  protected readonly query = signal('');
  protected readonly showArchived = signal(false);

  protected readonly rows = computed(() => {
    const term = this.query().trim().toLowerCase();
    const action = this.action();
    const wanted = (item: ResolvedInventoryItem) => Number(item.isArchetype === (action === 'pick_up'));
    return this.reach
      .items()
      .filter((item) => this.showArchived() || !item.archivedAt)
      .filter((item) => !term || inventoryDisplayName(item).toLowerCase().includes(term))
      .sort((a, b) => wanted(b) - wanted(a) || compareStarredFirst(a, b))
      .map((item) => {
        const refusal = inventoryPickRule(item, action);
        const border = item.id === this.highlightId() ? 'qt-border-primary' : 'qt-border-default';
        return {
          item,
          refusal,
          name: inventoryDisplayName(item),
          origin: inventoryOriginLabel(item.origin),
          className: `${border} ${refusal ? 'opacity-50' : 'hover:opacity-80'}`,
        };
      });
  });

  protected pick(item: ResolvedInventoryItem): void {
    this.picked.emit({ item, reference: this.reference() });
    this.closed.emit();
  }
}
