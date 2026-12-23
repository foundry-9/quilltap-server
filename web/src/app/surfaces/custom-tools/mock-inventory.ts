import { ChangeDetectionStrategy, Component, computed, model } from '@angular/core';

import type { InventoryState } from '@/lib/inventory/refs';
import { INVENTORY_STATE_VALUES } from '@/lib/pascal/inventory-subjects';
import { mockInventoryProblem, parseMockMetadata, type MockInventoryDraftRow } from '@/lib/ui/custom-tools/bench';

import { Icon } from '../../ui/icon';
import { ShownValue } from '../../ui/shown-value';
import { takenChoice } from '../../ui/taken-choice';

/** What the rolling character carries, as the bench pretends it: the rows of the Mock inventory card of `ProvingBench`. */
@Component({
  selector: 'qt-mock-inventory',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, ShownValue],
  host: { class: 'block space-y-2' },
  template: `
    @for (row of rows(); track row.id) {
      <div class="space-y-1">
        <div class="flex items-center gap-1 flex-wrap">
          <input
            #ref
            type="text"
            class="qt-input flex-1 min-w-24 text-xs"
            [value]="row.ref"
            placeholder="Excalibur"
            aria-label="Mock object reference"
            (input)="patch(row.id, { ref: ref.value })"
          />
          <select #state class="qt-select qt-select-sm w-28" aria-label="Mock object state" (change)="setState(row, state)">
            @for (one of states; track one) {
              <option [value]="one" [selected]="one === row.state">{{ one }}</option>
            }
          </select>
          <input
            #count
            type="number"
            min="0"
            step="1"
            class="qt-input w-16 text-xs"
            [qtShownValue]="row.count"
            [placeholder]="row.state === 'equipped' ? '1' : '0'"
            aria-label="Mock equipped count"
            title="How many of its kind are equipped (default: 1 when equipped, else 0)"
            (input)="patch(row.id, { count: count.value })"
          />
          <button type="button" class="qt-button qt-button-ghost qt-button-sm" aria-label="Remove this mock object" (click)="remove(row.id)">
            <qt-icon name="close" class="w-3 h-3" />
          </button>
        </div>
        <input
          #metadata
          type="text"
          class="qt-input w-full font-mono text-xs"
          [class.qt-input-error]="!reads(row.metadata)"
          [value]="row.metadata"
          [placeholder]="example"
          aria-label="Mock object metadata (JSON object)"
          title="What inventoryAggregate reads off this object. Blank is {}. An equipped row with a count stands for that many copies."
          spellcheck="false"
          (input)="patch(row.id, { metadata: metadata.value })"
        />
      </div>
    }
    @if (problem(); as message) {
      <p class="text-xs qt-text-destructive">{{ message }}</p>
    }
    <button type="button" class="qt-button qt-button-ghost qt-button-sm" (click)="add()"><qt-icon name="plus" class="w-3 h-3" /> add object</button>
  `,
})
export class MockInventory {
  readonly rows = model.required<readonly MockInventoryDraftRow[]>();

  protected readonly states = INVENTORY_STATE_VALUES;
  protected readonly example = 'metadata, e.g. {"toolVersion": 3, "toolAbilities": ["suppress"]}';
  protected readonly problem = computed(() => mockInventoryProblem(this.rows()));

  protected reads(metadata: string): boolean {
    return parseMockMetadata(metadata).ok;
  }

  protected patch(id: number, partial: Partial<MockInventoryDraftRow>): void {
    this.rows.update((rows) => rows.map((row) => (row.id === id ? { ...row, ...partial } : row)));
  }

  protected setState(row: MockInventoryDraftRow, select: HTMLSelectElement): void {
    this.patch(row.id, { state: takenChoice(select, row.state) as InventoryState });
  }

  protected add(): void {
    this.rows.update((rows) => [...rows, { id: (rows[rows.length - 1]?.id ?? 0) + 1, ref: '', state: 'equipped', count: '', metadata: '' }]);
  }

  protected remove(id: number): void {
    this.rows.update((rows) => rows.filter((row) => row.id !== id));
  }
}
