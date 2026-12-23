import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import type { OutfitPreviewSlots } from '@/lib/chat/opening/narrator';
import { WARDROBE_SLOT_META, WARDROBE_SLOT_TYPES } from '@/lib/schemas/wardrobe.types';

/**
 * A decided outfit, slot by slot and read-only, for the Salon's Green Room:
 * the port of `OutfitSlotsPreview` (`components/wardrobe/OutfitSlotsPreview.tsx`).
 */
@Component({
  selector: 'qt-outfit-slots-preview',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'grid grid-cols-1 gap-2 sm:grid-cols-2' },
  template: `
    @for (row of rows(); track row.slot) {
      <div class="qt-card p-2">
        <div class="qt-text-secondary mb-1 text-xs uppercase tracking-wide">{{ row.label }}</div>
        @if (row.entries.length === 0) {
          <div class="qt-text-muted text-xs italic">nothing</div>
        } @else {
          <div class="flex flex-wrap gap-1">
            @for (entry of row.entries; track entry.id) {
              <span class="qt-badge text-xs" [class]="row.badge">{{ entry.title }}{{ entry.isComposite ? ' · set' : '' }}</span>
            }
          </div>
        }
      </div>
    }
  `,
})
export class OutfitSlotsPreview {
  readonly slots = input.required<OutfitPreviewSlots>();

  protected readonly rows = computed(() =>
    WARDROBE_SLOT_TYPES.map((slot) => ({
      slot,
      label: WARDROBE_SLOT_META[slot].label,
      badge: WARDROBE_SLOT_META[slot].badgeClass,
      entries: this.slots()[slot] ?? [],
    })),
  );
}
