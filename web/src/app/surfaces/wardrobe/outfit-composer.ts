import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { WARDROBE_SLOT_TYPES, type EquippedSlots, type WardrobeItem } from '@/lib/schemas/wardrobe.types';
import { groupEquippedSlots } from '@/lib/wardrobe/group-equipped';
import type { ListedWardrobeItem } from '@/lib/wardrobe/wardrobe-container';

import type { ComposerHandlers } from './composer-handlers';
import { EquippedBundleCard } from './equipped-bundle-card';
import { EquippedSlotRow } from './equipped-slot-row';
import { OutfitQuickPick } from './outfit-quick-pick';

/**
 * An outfit, worn or staged, to be changed slot by slot: the outfit
 * pull-down, a card for each outfit still worn as its own id, then a row for
 * each slot. The port of `OutfitComposer`
 * (`components/wardrobe/outfit-composer.tsx`), used by the wardrobe dialog's
 * Live outfit and Outfit Builder tabs and by the outfit a chat starts in.
 *
 * It holds no outfit: the parent owns the slots, and every change goes
 * through its `composerHandlers`.
 */
@Component({
  selector: 'qt-outfit-composer',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EquippedBundleCard, EquippedSlotRow, OutfitQuickPick],
  host: { class: 'block space-y-2 mb-3' },
  template: `
    @let gestures = handlers();
    <qt-outfit-quick-pick [items]="offered()" (worn)="wear($event)" />
    @for (bundle of grouped().bundles; track bundle.compositeId) {
      <qt-equipped-bundle-card
        [bundle]="bundle"
        [itemsById]="itemsById()"
        (takenOff)="gestures.takeOffBundle(bundle)"
        (brokenApart)="gestures.breakApartBundle(bundle)"
      />
    }
    @for (slot of slotTypes; track slot) {
      <qt-equipped-slot-row
        [slot]="slot"
        [equippedIds]="grouped().slotRemainders[slot]"
        [allItems]="items()"
        [pickableItems]="offered()"
        (added)="gestures.addToSlot(slot, $event)"
        (removed)="gestures.removeFromSlot(slot, $event)"
        (cleared)="gestures.clearSlot(slot)"
      />
    }
  `,
})
export class OutfitComposer {
  /** Every item the character can reach; worn chips resolve against all of it. */
  readonly items = input.required<readonly ListedWardrobeItem[]>();
  /** What the pickers offer, when the pronoun-aware filter narrows it; defaults to `items`. */
  readonly pickableItems = input<readonly ListedWardrobeItem[]>();
  readonly slots = input.required<EquippedSlots>();
  readonly handlers = input.required<ComposerHandlers>();

  protected readonly slotTypes = WARDROBE_SLOT_TYPES;
  protected readonly offered = computed(() => this.pickableItems() ?? this.items());
  protected readonly grouped = computed(() => groupEquippedSlots(this.slots(), [...this.items()]));
  protected readonly itemsById = computed(() => new Map(this.items().map((item) => [item.id, item])));

  protected wear(outfit: WardrobeItem): void {
    this.handlers().addToSlot(outfit.types[0], outfit.id);
  }
}
