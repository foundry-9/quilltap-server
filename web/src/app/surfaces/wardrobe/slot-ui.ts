import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { WARDROBE_SLOT_META, WARDROBE_SLOT_TYPES, type WardrobeItemType } from '@/lib/schemas/wardrobe.types';

/**
 * A slot's coloured chip, labelled with the slot's display name: the port of
 * `SlotBadge` (`components/wardrobe/slot-ui.tsx`). Labels and colours come
 * from `WARDROBE_SLOT_META`, so every row, card and picker names a slot the
 * same way.
 */
@Component({
  selector: 'qt-slot-badge',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `<span class="qt-badge" [class]="meta().badgeClass">{{ meta().label }}</span>`,
})
export class SlotBadge {
  readonly slot = input.required<WardrobeItemType>();
  protected readonly meta = computed(() => WARDROBE_SLOT_META[this.slot()]);
}

/** One checkbox per slot, in canonical order: the port of `SlotCheckboxGroup`. */
@Component({
  selector: 'qt-slot-checkbox-group',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex flex-wrap gap-3', '(focusout)': 'blurred.emit()' },
  template: `
    @for (row of rows(); track row.slot) {
      <label
        class="inline-flex items-center gap-2"
        [class]="row.locked ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'"
        [attr.title]="row.locked ? lockedTitle() : null"
      >
        <input type="checkbox" class="qt-checkbox" [checked]="row.checked" [disabled]="row.locked" (change)="toggled.emit(row.slot)" />
        <span class="text-sm qt-text">{{ row.label }}</span>
      </label>
    }
  `,
})
export class SlotCheckboxGroup {
  /** Checked slots. */
  readonly value = input.required<readonly WardrobeItemType[]>();
  /** Slots shown checked and not toggleable (covered by a component). */
  readonly locked = input<readonly WardrobeItemType[]>([]);
  /** Tooltip on a locked slot. */
  readonly lockedTitle = input<string | null>(null);

  readonly toggled = output<WardrobeItemType>();
  /** Focus left a checkbox (a form's "touched"). */
  readonly blurred = output<void>();

  protected readonly rows = computed(() =>
    WARDROBE_SLOT_TYPES.map((slot) => {
      const locked = this.locked().includes(slot);
      return { slot, locked, checked: locked || this.value().includes(slot), label: WARDROBE_SLOT_META[slot].label };
    }),
  );
}
