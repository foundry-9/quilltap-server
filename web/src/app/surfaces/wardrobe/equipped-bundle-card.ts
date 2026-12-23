import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import type { WardrobeItem } from '@/lib/schemas/wardrobe.types';
import type { EquippedBundle } from '@/lib/wardrobe/group-equipped';

import { SlotBadge } from './slot-ui';

/**
 * An outfit still worn as its own id, as one card above the slot rows rather
 * than a chip in each: the port of `EquippedBundleCard`
 * (`components/wardrobe/equipped-bundle-card.tsx`).
 */
@Component({
  selector: 'qt-equipped-bundle-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SlotBadge],
  // A block, not `contents`: the composer spaces its direct children.
  host: { class: 'block qt-card py-2 px-3' },
  template: `
    <div class="flex items-start justify-between gap-2 mb-1">
      <div class="min-w-0">
        <div class="flex items-center gap-2 flex-wrap">
          <span class="text-sm font-medium qt-text break-words">{{ title() }}</span>
          <span class="qt-text-xs qt-text-secondary">· bundle</span>
          @if (!bundle().allOccupied) {
            <span class="qt-badge qt-badge-warning">partially worn</span>
          }
        </div>
        <div class="flex flex-wrap gap-1 mt-1">
          @for (slot of bundle().occupiedSlots; track slot) {
            <qt-slot-badge [slot]="slot" />
          }
        </div>
      </div>
      <div class="flex items-center gap-1 flex-shrink-0">
        <button
          type="button"
          (click)="brokenApart.emit()"
          class="qt-button-ghost qt-button-sm"
          title="Replace this bundle with its individual items"
        >Break apart</button>
        <button type="button" (click)="takenOff.emit()" class="qt-button-ghost qt-button-sm" title="Take this bundle off">Take off bundle</button>
      </div>
    </div>
  `,
})
export class EquippedBundleCard {
  readonly bundle = input.required<EquippedBundle>();
  /** Where the outfit's title is looked up. */
  readonly itemsById = input.required<ReadonlyMap<string, WardrobeItem>>();

  readonly takenOff = output<void>();
  readonly brokenApart = output<void>();

  protected readonly title = computed(() => this.itemsById().get(this.bundle().compositeId)?.title ?? 'Unknown bundle');
}
