import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';

import { inventoryOriginLabel } from '@/lib/inventory/container';
import { inventoryDisplayName, inventoryPickRule } from '@/lib/inventory/display';
import { resolveInventoryRef } from '@/lib/inventory/refs';
import { inventoryLabel } from '@/lib/inventory/resolve';
import {
  MAX_INVENTORY_EFFECT_ITEMS,
  MAX_INVENTORY_REF_LENGTH,
  type InventoryEffectAction,
} from '@/lib/pascal/custom-tool.types';
import type { DraftInventoryGesture } from '@/lib/pascal/tool-draft';
import type { ResolvedInventoryItem } from '@/lib/schemas/inventory.types';
import { INVENTORY_ACTIONS, withRefAt } from '@/lib/ui/custom-tools/effects';
import { wardrobeVantageName } from '@/lib/ui/custom-tools/vantage';

import { takenChoice } from '../../ui/taken-choice';
import type { InventoryVantageItems } from '../inventory/inventory-data';
import { InventoryPicture } from '../inventory/inventory-glyph';
import { ReferenceRows, type ReferenceChip } from './reference-rows';
import { WorkbenchDraft } from './workbench-draft';

const NO_EQUIPPED: ReadonlySet<string> = new Set();

/** An Inventory change: equip, unequip or pick up a few objects, each named by a reference. The port of `InventoryEffectFields`. */
@Component({
  selector: 'qt-inventory-effect-fields',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [InventoryPicture, NgTemplateOutlet, ReferenceRows],
  host: { class: 'block space-y-2 text-sm' },
  template: `
    <div class="flex items-center gap-2 flex-wrap">
      <label class="flex items-center gap-2">
        Action
        <select #action class="qt-select qt-select-sm" aria-label="Inventory action" (change)="setAction(action)">
          @for (one of actions; track one.value) {
            <option [value]="one.value" [selected]="one.value === gesture().action" [attr.title]="one.title">{{ one.label }}</option>
          }
        </select>
      </label>
      @if (gesture().action === 'pick_up') {
        <label class="flex items-center gap-2">
          <input #equip type="checkbox" class="qt-checkbox" [checked]="gesture().equip" (change)="changed.emit({ equip: equip.checked })" />
          equip it at once
        </label>
      }
    </div>

    <qt-reference-rows
      [refs]="gesture().items"
      [resolve]="resolve()"
      [isTemplated]="isTemplated"
      [canFlagUnresolved]="bench.vantage().kind !== 'none' && bag().fetched()"
      [unresolvedText]="'not in ' + (vantageName() ?? 'this inventory')"
      unresolvedTestId="inventory-reference-unresolved"
      [max]="most"
      [maxLength]="longest"
      [hasErrors]="hasErrors()"
      noun="Object"
      [firstPlaceholder]="gesture().action === 'pick_up' ? 'magic bow' : 'Excalibur'"
      [nextPlaceholder]="templateExample"
      removeTitle="Remove this object"
      chooseTitle="Browse the inventory and pick an object"
      addLabel="Add object"
      [atMaxTitle]="'At most ' + most + ' objects'"
      hintLead="an id, title or name"
      (changed)="changed.emit({ items: $event })"
      (choose)="choose.emit({ index: $event, highlightId: null })"
    >
      <ng-template #chip let-row>
        @let drawn = chipOf(row);
        <div class="space-y-1">
          <div class="flex items-center gap-2">
            <button
              type="button"
              class="flex flex-1 min-w-48 items-center gap-2 rounded border qt-border-default px-2 py-1 text-left hover:opacity-80"
              [attr.aria-label]="'Object ' + (row.index + 1) + ': ' + drawn.label + ' — choose another'"
              data-testid="inventory-reference-chip"
              (click)="choose.emit({ index: row.index, highlightId: row.item.id })"
            >
              <qt-inventory-picture [item]="row.item" [size]="28" />
              <span class="min-w-0 flex-1 space-y-0.5">
                <span class="block break-words text-sm qt-text">{{ drawn.name }}</span>
                <span class="flex flex-wrap items-center gap-1">
                  @if (row.item.isArchetype) {
                    <span class="qt-badge qt-badge-info">archetype</span>
                  }
                  @if (row.item.kind === 'kit') {
                    <span class="qt-badge qt-badge-outline">kit</span>
                  }
                  @if (drawn.origin) {
                    <span class="qt-badge qt-badge-secondary">{{ drawn.origin }}</span>
                  }
                  @if (row.item.archivedAt) {
                    <span class="qt-badge qt-badge-secondary">archived</span>
                  }
                </span>
              </span>
            </button>
            <button
              type="button"
              class="qt-button qt-button-ghost qt-button-sm"
              [attr.title]="drawn.byId ? 'Referenced by id — click to name it instead' : 'Referenced by name — click to use its id'"
              (click)="setRef(row.index, drawn.byId ? drawn.label : row.item.id)"
            >{{ drawn.byId ? 'by id' : 'by name' }}</button>
            <ng-container [ngTemplateOutlet]="row.trash" />
          </div>
          @if (drawn.refusal) {
            <p class="text-xs qt-text-secondary">⚠ {{ drawn.refusal }}</p>
          }
        </div>
      </ng-template>
    </qt-reference-rows>
  `,
})
export class InventoryEffectFields {
  readonly gesture = input.required<DraftInventoryGesture>();
  readonly hasErrors = input.required<boolean>();
  /** What the vantage can reach. */
  readonly bag = input.required<InventoryVantageItems>();
  readonly changed = output<Partial<DraftInventoryGesture>>();
  /** Opens the picker for a row, with the object it names lit. */
  readonly choose = output<{ index: number; highlightId: string | null }>();

  protected readonly bench = inject(WorkbenchDraft);
  protected readonly actions = INVENTORY_ACTIONS;
  protected readonly most = MAX_INVENTORY_EFFECT_ITEMS;
  protected readonly longest = MAX_INVENTORY_REF_LENGTH;
  protected readonly templateExample = '{{params.loot}}';
  protected readonly vantageName = computed(() => wardrobeVantageName(this.bench.vantage(), this.bench.destinations()));
  protected readonly isTemplated = (ref: string): boolean => ref.includes('{{');

  /** The applier's own rule, with archetypes and archived objects let in so a chip can say what it found. */
  protected readonly resolve = computed(() => {
    const pool = this.bag().pool();
    const { action } = this.gesture();
    const browsing = this.bench.vantage().kind !== 'none';
    return (ref: string): ResolvedInventoryItem | undefined => {
      if (!browsing || this.isTemplated(ref)) return undefined;
      const matches = resolveInventoryRef(ref, pool, NO_EQUIPPED, { includeArchetypes: true, includeArchived: true });
      return (matches.find((match) => inventoryPickRule(match.item, action) === null) ?? matches[0])?.item;
    };
  });

  /** What a chip says of its object. */
  protected chipOf({ item, ref }: ReferenceChip<ResolvedInventoryItem>) {
    return {
      byId: ref.trim() === item.id,
      label: inventoryLabel(item),
      name: inventoryDisplayName(item),
      origin: inventoryOriginLabel(item.origin),
      refusal: inventoryPickRule(item, this.gesture().action),
    };
  }

  protected setAction(select: HTMLSelectElement): void {
    this.changed.emit({ action: takenChoice(select, this.gesture().action) as InventoryEffectAction });
  }

  protected setRef(index: number, value: string): void {
    this.changed.emit({ items: withRefAt(this.gesture().items, index, value) });
  }
}
