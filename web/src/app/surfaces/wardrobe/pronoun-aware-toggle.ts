import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import type { PronounGuidanceFilter } from './wardrobe-data';

/**
 * The "Pronoun-aware" checkbox the Wardrobe lists and the outfit composers
 * share: the port of `PronounAwareToggle`
 * (`components/wardrobe/PronounAwareToggle.tsx`). Draws nothing when the
 * character has no standard pronouns (nothing could be hidden), and says how
 * many items are held back while it is on.
 */
@Component({
  selector: 'qt-pronoun-aware-toggle',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    @if (filter().applies()) {
      <label
        class="flex items-center gap-2 qt-text-xs qt-text-secondary"
        title="Offer only pieces whose pronoun guidance suits this character (pieces without guidance are always offered)"
      >
        <input
          type="checkbox"
          [checked]="filter().aware()"
          (change)="filter().setAware($any($event.target).checked)"
          class="qt-checkbox"
        />
        Pronoun-aware
        @if (filter().aware() && heldBack() > 0) {
          <span>({{ heldBack() }} hidden)</span>
        }
      </label>
    }
  `,
})
export class PronounAwareToggle {
  readonly filter = input.required<PronounGuidanceFilter>();
  /** The pool the count is taken over. */
  readonly items = input.required<readonly { pronounGuidance?: readonly string[] | null }[]>();

  protected readonly heldBack = computed(() => this.filter().countHeldBack(this.items()));
}
